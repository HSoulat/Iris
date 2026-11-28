/**
 * toast: written for Iris on `@rn-primitives/toast` (React Native Reusables publishes no toast
 * component). One toast at a time in a fixed overlay (no layout shift), announced politely
 * (`aria-live="polite"` on web, `AccessibilityInfo.announceForAccessibility` on Android), with a
 * close button that has an accessible name (FR-070a). A success or info toast hides after
 * `duration` ms (5 s), the timer paused while it is hovered or holds focus. An error toast and a
 * toast that offers an action (such as "Undo") stay until closed, until the action is used, or
 * until the caller calls `dismiss()` because the action no longer applies. Iris tokens only.
 */
import * as ToastPrimitive from '@rn-primitives/toast';
import Check from 'lucide-react-native/icons/check';
import CircleAlert from 'lucide-react-native/icons/circle-alert';
import Info from 'lucide-react-native/icons/info';
import X from 'lucide-react-native/icons/x';
import * as React from 'react';
import { useTranslation } from 'react-i18next';
import { AccessibilityInfo, Platform, View } from 'react-native';

import { Button } from './button';

import { Icon } from './icon';
import { Text } from './text';
import { cn } from './utils';

type ToastTone = 'info' | 'success' | 'danger';

type ToastOptions = {
  title: string;
  description?: string;
  tone?: ToastTone;
  /** Auto-hide delay in ms; ignored for error toasts and toasts with an action. */
  duration?: number;
  /** An action such as "Undo". The toast stays until it is closed or the action is used. */
  action?: { label: string; onPress: () => void };
};

type ToastContextValue = {
  show: (options: ToastOptions) => void;
  dismiss: () => void;
};

const ToastContext = React.createContext<ToastContextValue | null>(null);

// Every tone is a dark (primary) toast; the tone shows in the leading icon. Success: cypress check
// on an ochre circle; danger and info: a card-coloured circle with a danger or primary glyph.
const TONE_ICON: Record<ToastTone, { icon: typeof Check; circle: string; glyph: string }> = {
  success: { icon: Check, circle: 'bg-secondary', glyph: 'text-on-secondary' },
  danger: { icon: CircleAlert, circle: 'bg-card', glyph: 'text-danger' },
  info: { icon: Info, circle: 'bg-card', glyph: 'text-primary' },
};

const DEFAULT_DURATION = 5000;

function isSticky(toast: ToastOptions): boolean {
  return toast.tone === 'danger' || toast.action !== undefined;
}

function ToneIcon({ tone }: { tone: ToastTone }) {
  const { icon, circle, glyph } = TONE_ICON[tone];
  return (
    <View
      testID="toast-icon-circle"
      className={cn('size-6 items-center justify-center rounded-full', circle)}
    >
      <Icon as={icon} testID={`toast-icon-${tone}`} className={cn('size-4', glyph)} />
    </View>
  );
}

function ToastProvider({
  children,
  closeLabel,
}: {
  children: React.ReactNode;
  /** Overrides the translated "Close". */
  closeLabel?: string;
}) {
  const { t } = useTranslation();
  const [toast, setToast] = React.useState<(ToastOptions & { id: number }) | null>(null);
  const [paused, setPaused] = React.useState(false);
  const hovered = React.useRef(false);
  const focused = React.useRef(false);
  const remaining = React.useRef(0);
  const counter = React.useRef(0);

  const dismiss = React.useCallback(() => {
    hovered.current = false;
    focused.current = false;
    setPaused(false);
    setToast(null);
  }, []);

  const show = React.useCallback((options: ToastOptions) => {
    counter.current += 1;
    remaining.current = options.duration ?? DEFAULT_DURATION;
    hovered.current = false;
    focused.current = false;
    setPaused(false);
    setToast({ ...options, id: counter.current });
  }, []);

  // Announce on Android; on web the live region below does it.
  React.useEffect(() => {
    if (!toast || Platform.OS !== 'android') return;
    const message = toast.description ? `${toast.title}. ${toast.description}` : toast.title;
    AccessibilityInfo.announceForAccessibility(message);
  }, [toast]);

  // The auto-hide timer runs only while nothing hovers or focuses the toast.
  React.useEffect(() => {
    if (!toast || isSticky(toast) || paused) return;
    const startedAt = Date.now();
    const timer = setTimeout(dismiss, remaining.current);
    return () => {
      clearTimeout(timer);
      remaining.current = Math.max(0, remaining.current - (Date.now() - startedAt));
    };
  }, [toast, paused, dismiss]);

  const updatePaused = () => setPaused(hovered.current || focused.current);
  const value = React.useMemo(() => ({ show, dismiss }), [show, dismiss]);

  return (
    <ToastContext.Provider value={value}>
      {children}
      <View
        testID="toast-overlay"
        pointerEvents="box-none"
        className={cn(
          Platform.OS === 'web' ? 'fixed' : 'absolute',
          'bottom-0 left-0 right-0 z-50 items-center p-4',
        )}
        accessibilityLiveRegion="polite"
        aria-live="polite"
      >
        {toast ? (
          <View
            testID="toast-body"
            className="w-full max-w-md"
            onPointerEnter={() => {
              hovered.current = true;
              updatePaused();
            }}
            onPointerLeave={() => {
              hovered.current = false;
              updatePaused();
            }}
            onFocus={() => {
              focused.current = true;
              updatePaused();
            }}
            onBlur={() => {
              focused.current = false;
              updatePaused();
            }}
          >
            <ToastPrimitive.Root
              open
              onOpenChange={(open) => !open && dismiss()}
              role="status"
              className={cn(
                'bg-primary w-full flex-row items-start gap-3 rounded-card p-4 shadow-md',
              )}
            >
              <ToneIcon tone={toast.tone ?? 'info'} />
              <View className="flex-1 gap-1">
                <ToastPrimitive.Title className="font-sans-semibold text-on-primary text-base">
                  {toast.title}
                </ToastPrimitive.Title>
                {toast.description ? (
                  <ToastPrimitive.Description className="font-sans text-on-primary text-sm">
                    {toast.description}
                  </ToastPrimitive.Description>
                ) : null}
                {toast.action ? (
                  <Button
                    variant="ghost"
                    size="sm"
                    className="min-h-6 min-w-6 self-start"
                    accessibilityLabel={toast.action.label}
                    onPress={() => {
                      toast.action?.onPress();
                      dismiss();
                    }}
                  >
                    <Text>{toast.action.label}</Text>
                  </Button>
                ) : null}
              </View>
              <ToastPrimitive.Close
                aria-label={closeLabel ?? t('ui.toast.close')}
                hitSlop={8}
                className="min-h-6 min-w-6 items-center justify-center rounded-md p-1 outline-ring focus-visible:outline-2"
              >
                <Icon as={X} className="text-on-primary size-4" />
              </ToastPrimitive.Close>
            </ToastPrimitive.Root>
          </View>
        ) : null}
      </View>
    </ToastContext.Provider>
  );
}

function useToast(): ToastContextValue {
  const context = React.useContext(ToastContext);
  if (!context) throw new Error('useToast must be used inside <ToastProvider>');
  return context;
}

export { ToastProvider, useToast };
export type { ToastOptions, ToastTone };
