/**
 * Admin form behaviour (feature 002, T110; FR-027): validation on blur and on submit with the
 * error next to its field, a warning before navigating away from unsaved changes, and a draft
 * kept in session storage under the route, so a privileged re-verification (a sign-in round trip
 * that reloads the page) does not lose what the owner typed.
 *
 * Drafts hold only what the form holds: admin forms carry no credentials. Storage is
 * best-effort: it can be missing (native), full, or blocked, and every access is guarded; the
 * form then works without drafts.
 */
import { useNavigation } from 'expo-router';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Alert, Platform } from 'react-native';

import { Text } from '../../ui/text';

const DRAFT_PREFIX = 'iris.admin-draft:';
/** Where session storage does not exist (native, tests): the draft lives for the process. */
const memoryDrafts = new Map<string, string>();

function sessionStore(): Storage | null {
  try {
    return typeof sessionStorage === 'undefined' ? null : sessionStorage;
  } catch {
    return null; // access itself can throw when storage is blocked
  }
}

/** Draft storage keyed by route; every call is safe to make when storage is unavailable. */
export const adminDrafts = {
  read(route: string): unknown {
    try {
      const store = sessionStore();
      const raw = store ? store.getItem(DRAFT_PREFIX + route) : memoryDrafts.get(route);
      return raw ? JSON.parse(raw) : null;
    } catch {
      return null;
    }
  },
  write(route: string, values: unknown): void {
    try {
      const raw = JSON.stringify(values);
      const store = sessionStore();
      if (store) store.setItem(DRAFT_PREFIX + route, raw);
      else memoryDrafts.set(route, raw);
    } catch {
      /* a draft is a convenience: ignore a full or blocked store */
    }
  },
  clear(route: string): void {
    try {
      const store = sessionStore();
      if (store) store.removeItem(DRAFT_PREFIX + route);
      else memoryDrafts.delete(route);
    } catch {
      /* nothing to clear */
    }
  },
};

type Values = Record<string, string | number | boolean>;
type FieldErrors<V extends Values> = Partial<Record<keyof V, string>>;

/** The stored draft when it has exactly the form's fields with the same value types. */
function restoreDraft<V extends Values>(route: string, initial: V): V | null {
  const stored = adminDrafts.read(route);
  if (!stored || typeof stored !== 'object' || Array.isArray(stored)) return null;
  const draft = stored as Record<string, unknown>;
  const keys = Object.keys(initial);
  if (Object.keys(draft).length !== keys.length) return null;
  for (const key of keys) {
    if (typeof draft[key] !== typeof initial[key]) return null;
  }
  return draft as V;
}

function sameValues(a: Values, b: Values): boolean {
  return Object.keys(a).every((key) => a[key] === b[key]);
}

/** Ask whether to leave: the browser dialog on the web, an alert on native. */
export function confirmLeave(message: string, leave: string, stay: string): Promise<boolean> {
  if (Platform.OS === 'web') {
    return Promise.resolve(typeof window === 'undefined' ? true : window.confirm(message));
  }
  return new Promise((resolve) => {
    Alert.alert(message, undefined, [
      { text: stay, style: 'cancel', onPress: () => resolve(false) },
      { text: leave, style: 'destructive', onPress: () => resolve(true) },
    ]);
  });
}

/** `useNavigation` throws outside a navigator (and is absent from some test doubles). */
function useOptionalNavigation() {
  try {
    return useNavigation?.() ?? null;
  } catch {
    return null;
  }
}

/**
 * Warn before leaving while `dirty`: the browser's own prompt on tab close or reload (web), and a
 * confirmation when the navigator removes the screen (back, replace, a link away). `release()`
 * lifts the warning for a navigation the form causes itself, such as after a successful save; it
 * re-arms the next time `dirty` turns true.
 */
export function useUnsavedChangesGuard(dirty: boolean): { release: () => void } {
  const { t } = useTranslation();
  const navigation = useOptionalNavigation();
  const armed = useRef(false);
  const released = useRef(false);
  const lastDirty = useRef(dirty);
  // A release holds until `dirty` changes, so a re-render after it (a busy flag, say) does not
  // re-arm the warning before the navigation it was meant for.
  if (lastDirty.current !== dirty) {
    lastDirty.current = dirty;
    released.current = false;
  }
  armed.current = dirty && !released.current;

  useEffect(() => {
    if (Platform.OS !== 'web' || typeof window === 'undefined') return;
    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      if (!armed.current) return;
      event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, []);

  useEffect(() => {
    if (!navigation) return;
    return navigation.addListener('beforeRemove', (event) => {
      if (!armed.current) return;
      event.preventDefault();
      void confirmLeave(
        t('admin.form.unsavedChanges'),
        t('admin.form.leave'),
        t('admin.form.stay'),
      ).then((leave) => {
        if (leave) {
          armed.current = false;
          navigation.dispatch(event.data.action);
        }
      });
    });
  }, [navigation, t]);

  const release = useCallback(() => {
    released.current = true;
    armed.current = false;
  }, []);
  return { release };
}

export interface AdminFormOptions<V extends Values> {
  /** The route the draft is saved under, for example `/admin/settings`. */
  draftKey: string;
  /** The saved values; a draft is restored over them when it has the same fields. */
  initial: V;
  /** Messages (already translated) for the invalid fields; no entry means valid. */
  validate: (values: V) => FieldErrors<V>;
  /** Saves the values; a throw is shown as `submitError`. */
  onSubmit: (values: V) => Promise<void>;
}

/**
 * State of one admin form. `errors` holds only what to show now: a field's problem appears once
 * the field was left (blur) or a submit was attempted, and disappears as soon as it is fixed.
 */
export function useAdminForm<V extends Values>({
  draftKey,
  initial,
  validate,
  onSubmit,
}: AdminFormOptions<V>) {
  const { t } = useTranslation();
  // Read once, when the form opens.
  const [restored] = useState(() => restoreDraft(draftKey, initial));
  const [saved, setSaved] = useState<V>(initial);
  const [values, setValues] = useState<V>(restored ?? initial);
  const [draftRestored, setDraftRestored] = useState(
    () => restored !== null && !sameValues(restored, initial),
  );
  const [touched, setTouched] = useState<Partial<Record<keyof V, boolean>>>({});
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);

  const dirty = !sameValues(values, saved);
  const { release } = useUnsavedChangesGuard(dirty);

  // The draft follows the values while they differ from what is saved.
  useEffect(() => {
    if (dirty) adminDrafts.write(draftKey, values);
    else adminDrafts.clear(draftKey);
  }, [dirty, values, draftKey]);

  const allErrors = useMemo(() => validate(values), [validate, values]);
  const errors = useMemo(() => {
    const shown: FieldErrors<V> = {};
    for (const key of Object.keys(allErrors) as Array<keyof V>) {
      if (touched[key]) shown[key] = allErrors[key];
    }
    return shown;
  }, [allErrors, touched]);

  const setValue = useCallback(<K extends keyof V>(field: K, value: V[K]) => {
    setValues((current) => ({ ...current, [field]: value }));
    setSubmitError(null);
  }, []);

  const blur = useCallback((field: keyof V) => {
    setTouched((current) => (current[field] ? current : { ...current, [field]: true }));
  }, []);

  const submit = useCallback(async (): Promise<boolean> => {
    setTouched(Object.fromEntries(Object.keys(values).map((key) => [key, true])) as never);
    if (Object.keys(allErrors).length > 0) return false;
    setSubmitting(true);
    setSubmitError(null);
    try {
      await onSubmit(values);
      release();
      setSaved(values);
      setDraftRestored(false);
      adminDrafts.clear(draftKey);
      return true;
    } catch (error: unknown) {
      setSubmitError(error instanceof Error ? error.message : t('admin.form.saveFailed'));
      return false;
    } finally {
      setSubmitting(false);
    }
  }, [values, allErrors, onSubmit, release, draftKey, t]);

  /** Drop the changes (and the draft) and go back to the saved values. */
  const reset = useCallback(
    (next?: V) => {
      const base = next ?? saved;
      setSaved(base);
      setValues(base);
      setTouched({});
      setSubmitError(null);
      setDraftRestored(false);
      adminDrafts.clear(draftKey);
    },
    [saved, draftKey],
  );

  return {
    values,
    errors,
    dirty,
    submitting,
    submitError,
    draftRestored,
    setValue,
    blur,
    submit,
    reset,
  };
}

/** The message under a field; it names the field's problem and is read out as an alert. */
export function FieldError({ message, testID }: { message?: string; testID?: string }) {
  if (!message) return null;
  return (
    <Text role="alert" className="text-danger text-sm" testID={testID}>
      {message}
    </Text>
  );
}
