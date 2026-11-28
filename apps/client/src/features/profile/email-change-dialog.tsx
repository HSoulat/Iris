/**
 * The "Change my email" dialog (feature 011, US2). It asks for the new address and has the
 * server send a confirmation link to it; nothing changes until that link is opened. The server
 * refuses with `401 auth.reauthentication_required` when the last sign-in is older than 15
 * minutes: on Android the dialog restarts the native PKCE sign-in with `prompt=login` and
 * returns here; on web, where there is no OIDC sign-in yet, it only asks the person to sign
 * in again (no redirect).
 */
import { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Platform, View } from 'react-native';
import { ApiError } from '@iris/api-client';

import { Button } from '../../ui/button';
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '../../ui/dialog';
import { FormField } from '../../ui/form-section';
import { Input } from '../../ui/input';
import { Text } from '../../ui/text';
import { refreshSession } from '../auth/current-user';
import { notifyReverificationRequired } from '../auth/reverify-gate';
import { signInConfigured, useNativeSignIn } from '../auth/session';
import { profileClient } from './api';

/** The suffix of `emailChange.errors.<code>` for a failure. */
export function emailChangeErrorKey(error: unknown): string {
  if (error instanceof ApiError) {
    if (error.status === 429) return 'rate_limited';
    const code = error.code ?? '';
    for (const prefix of ['profile.', 'auth.']) {
      if (code.startsWith(prefix)) return code.slice(prefix.length).replace(/\./g, '_');
    }
  }
  return 'email_change_unavailable';
}

/** Android only: the fresh native sign-in; its hook never runs on web or without a provider. */
function ReauthenticateButton({ onSignedIn }: { onSignedIn: () => void }) {
  const { t } = useTranslation();
  const signIn = useNativeSignIn('reauthenticate');
  useEffect(() => {
    if (signIn.signedIn) onSignedIn();
  }, [signIn.signedIn, onSignedIn]);
  return (
    <>
      <Button
        variant="outline"
        size="touch"
        className="self-start"
        disabled={!signIn.ready}
        onPress={signIn.start}
      >
        <Text>{t('emailChange.reauthAction')}</Text>
      </Button>
      {signIn.error ? (
        <Text role="alert" className="text-danger">
          {t('emailChange.errors.reauthentication_required')}
        </Text>
      ) : null}
    </>
  );
}

export function EmailChangeDialog({
  open,
  onClose,
  onRequested,
  initialEmail = '',
}: {
  open: boolean;
  onClose: () => void;
  /** Called after the server accepted the request, so the screen can reload the pending line. */
  onRequested: () => void;
  initialEmail?: string;
}) {
  const { t } = useTranslation();
  const [email, setEmail] = useState(initialEmail);
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState(false);
  const [errorKey, setErrorKey] = useState<string | null>(null);

  useEffect(() => {
    if (open) {
      setEmail(initialEmail);
      setSent(false);
      setErrorKey(null);
    }
  }, [open, initialEmail]);

  // Back from the fresh sign-in: refresh the session and let the person send again.
  const onSignedIn = useCallback(() => {
    void refreshSession();
    setErrorKey(null);
  }, []);

  const submit = async () => {
    const value = email.trim();
    if (busy) return;
    if (!value.includes('@')) {
      setErrorKey('email_invalid');
      return;
    }
    setBusy(true);
    setErrorKey(null);
    try {
      await profileClient().requestEmailChange(value);
      setSent(true);
      onRequested();
    } catch (error) {
      const key = emailChangeErrorKey(error);
      if (Platform.OS === 'web' && key === 'reauthentication_required') {
        // Web: the shared "Confirm it's you" dialog replaces this one (feature 014).
        onClose();
        notifyReverificationRequired();
      } else {
        setErrorKey(key);
      }
    } finally {
      setBusy(false);
    }
  };

  const reauth = errorKey === 'reauthentication_required';
  const canSignInAgain = Platform.OS !== 'web' && signInConfigured();

  return (
    <Dialog open={open} onOpenChange={(next) => (next ? undefined : onClose())}>
      <DialogContent testID="email-change-dialog">
        <DialogHeader>
          <DialogTitle>{t('emailChange.title')}</DialogTitle>
        </DialogHeader>
        {sent ? (
          <Text testID="email-change-sent">{t('emailChange.sent')}</Text>
        ) : (
          <View className="gap-3">
            <FormField label={t('emailChange.newEmail')}>
              <Input
                value={email}
                onChangeText={setEmail}
                keyboardType="email-address"
                autoCapitalize="none"
                autoComplete="email"
                accessibilityLabel={t('emailChange.newEmail')}
                aria-invalid={errorKey !== null && !reauth}
                className="h-11"
              />
            </FormField>
            {reauth ? (
              <View className="gap-2">
                <Text role="alert" testID="email-change-reauth">
                  {t('emailChange.reauth')}
                </Text>
                {canSignInAgain ? <ReauthenticateButton onSignedIn={onSignedIn} /> : null}
              </View>
            ) : errorKey ? (
              <Text role="alert" className="text-danger" testID="email-change-error">
                {t(`emailChange.errors.${errorKey}`)}
              </Text>
            ) : null}
          </View>
        )}
        {sent ? null : (
          <DialogFooter>
            <Button disabled={busy || email.trim() === ''} onPress={() => void submit()}>
              <Text>{t('emailChange.send')}</Text>
            </Button>
          </DialogFooter>
        )}
      </DialogContent>
    </Dialog>
  );
}
