import { describe, expect, it, jest } from '@jest/globals';

import { createRequester } from '../src/student';

// Feature 007 (T083): a second tab rotates the session's CSRF token, so this tab's next write
// gets 401. The requester fetches a new token and retries that write once.
function setup(statuses: number[], fresh: string | null = 'csrf-2') {
  const seen: Array<string | undefined> = [];
  const fetcher = (async (_url: unknown, init?: RequestInit) => {
    seen.push((init?.headers as Record<string, string>)['X-CSRF-Token']);
    const status = statuses.shift() ?? 200;
    return new Response(status === 200 ? '{}' : '{"detail":"no"}', { status });
  }) as unknown as typeof fetch;
  const refreshCsrfToken = jest.fn(async () => fresh);
  const auth = { kind: 'cookie', getCsrfToken: async () => 'csrf-1', refreshCsrfToken } as const;
  return { seen, refreshCsrfToken, send: createRequester('https://iris.test', auth, fetcher).send };
}

describe('CSRF retry after 401', () => {
  it('refreshes the token once and retries the write', async () => {
    const { seen, refreshCsrfToken, send } = setup([401, 200]);
    const response = await send('PATCH', '/x', { body: { a: 1 } });
    expect(response.status).toBe(200);
    expect(refreshCsrfToken).toHaveBeenCalledTimes(1);
    expect(seen).toEqual(['csrf-1', 'csrf-2']);
  });

  it('does not retry twice when the retry also gets 401', async () => {
    const { seen, refreshCsrfToken, send } = setup([401, 401, 200]);
    await expect(send('POST', '/x', { body: {} })).rejects.toMatchObject({ status: 401 });
    expect(seen).toEqual(['csrf-1', 'csrf-2']);
    expect(refreshCsrfToken).toHaveBeenCalledTimes(1);
  });

  it('does not retry when the token cannot be refreshed', async () => {
    const { seen, send } = setup([401, 200], null);
    await expect(send('POST', '/x', { body: {} })).rejects.toMatchObject({ status: 401 });
    expect(seen).toEqual(['csrf-1']);
  });

  it('does not retry a GET', async () => {
    const { seen, refreshCsrfToken, send } = setup([401, 200]);
    await expect(send('GET', '/x')).rejects.toMatchObject({ status: 401 });
    expect(refreshCsrfToken).not.toHaveBeenCalled();
    expect(seen).toEqual([undefined]);
  });
});
