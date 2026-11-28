import { useEffect, useRef } from 'react';
import { createStudentClient } from '@iris/api-client';
import { studentAuth } from '../auth/session';
import { apiBaseUrl } from '../../config/api-base-url';

export interface LiveEvent {
  eventId: string;
  eventType: string;
  aggregateType: string;
  aggregateId: string;
  aggregateVersion: number;
  occurredAt: string;
  data: Record<string, unknown>;
}

const MAX_BACKOFF_MS = 30_000;

/**
 * Subscribe to change hints. Events are hints only: `onChange` should refetch from REST.
 * `onChange(null)` is called after every (re)connect so callers reconcile missed events.
 */
export function useLiveUpdates(
  onChange: (event: LiveEvent | null) => void,
  options: { authenticated: boolean },
) {
  const callback = useRef(onChange);
  callback.current = onChange;

  useEffect(() => {
    const baseUrl = apiBaseUrl();
    if (!baseUrl) {
      return;
    }
    let socket: WebSocket | null = null;
    let stopped = false;
    let attempt = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const seen = new Set<string>();
    const versions = new Map<string, number>();

    const connect = async () => {
      try {
        const ticket = options.authenticated
          ? await createStudentClient(baseUrl, studentAuth()).createRealtimeTicket()
          : await anonymousTicket(baseUrl);
        if (stopped) {
          return;
        }
        const url = new URL('/api/v1/events', baseUrl);
        url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
        socket = new WebSocket(url.toString());
        socket.onopen = () =>
          socket?.send(JSON.stringify({ type: 'authenticate', ticket: ticket.ticket }));
        socket.onmessage = (message) => {
          const frame = JSON.parse(String(message.data)) as { type: string } & LiveEvent;
          if (frame.type === 'ready') {
            attempt = 0;
            callback.current(null);
          } else if (frame.type === 'ping') {
            socket?.send(JSON.stringify({ type: 'pong' }));
          } else if (frame.type === 'event' && !seen.has(frame.eventId)) {
            seen.add(frame.eventId);
            const key = `${frame.aggregateType}:${frame.aggregateId}`;
            const last = versions.get(key) ?? 0;
            versions.set(key, Math.max(last, frame.aggregateVersion));
            // A version gap means missed events: refetch everything instead of one item.
            callback.current(frame.aggregateVersion > last + 1 && last > 0 ? null : frame);
          }
        };
        socket.onclose = () => schedule();
      } catch {
        schedule();
      }
    };

    const schedule = () => {
      if (stopped) {
        return;
      }
      const delay = Math.min(1000 * 2 ** attempt, MAX_BACKOFF_MS);
      attempt += 1;
      timer = setTimeout(() => void connect(), delay);
    };

    void connect();
    return () => {
      stopped = true;
      if (timer) {
        clearTimeout(timer);
      }
      socket?.close();
    };
  }, [options.authenticated]);
}

async function anonymousTicket(baseUrl: string): Promise<{ ticket: string }> {
  const response = await fetch(new URL('/api/v1/realtime-tickets', baseUrl), { method: 'POST' });
  if (!response.ok) {
    throw new Error('Could not open the live update connection.');
  }
  return (await response.json()) as { ticket: string };
}
