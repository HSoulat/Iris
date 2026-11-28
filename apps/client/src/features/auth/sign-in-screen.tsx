/**
 * Sign-in and registration (FR-015). Registration is handled by the identity provider. After
 * signing in, the visitor returns to `returnTo` (same-origin paths only), so "Sign in to book"
 * lands back on the class.
 */
import { router, useLocalSearchParams } from 'expo-router';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Platform, View } from 'react-native';

import { PageHead } from '../public-catalog/page-head';
import { usePublicPageLoading } from '../public-catalog/page-loading';
import { Button } from '../../ui/button';
import { Checkbox } from '../../ui/checkbox';
import { PageHeader } from '../../ui/page-header';
import { Text } from '../../ui/text';
import { webSignInUrl } from '@iris/api-client';

import { apiBaseUrl } from '../../config/api-base-url';
import { privacyClient } from '../privacy/api';
import { privacyProblemMessage } from '../privacy/problem-messages';
import { refreshSession, useSession } from './current-user';
import { navigateToStart } from './navigate';
import { storePendingAcceptance } from './pending-acceptance';
import { safeReturnTo } from './return-to';
import { signInConfigured, useNativeSignIn } from './session';

/**
 * Agreement acceptance at sign-up (FR-063): the checkbox links to the terms and the privacy
 * notice, and registration cannot start until it is ticked.
 */
export function AgreementCheckbox({
  checked,
  onChange,
}: {
  checked: boolean;
  onChange: (checked: boolean) => void;
}) {
  const { t } = useTranslation();
  return (
    <View className="gap-1">
      <View className="flex-row items-start gap-2">
        <Checkbox
          checked={checked}
          onCheckedChange={onChange}
          accessibilityLabel={t('auth.acceptAgreement')}
        />
        <Text className="flex-1" onPress={() => onChange(!checked)}>
          {t('auth.acceptAgreement')}
        </Text>
      </View>
      <View className="flex-row flex-wrap">
        <Button variant="link" onPress={() => router.push('/legal/terms')}>
          <Text>{t('legal.termsTitle')}</Text>
        </Button>
        <Button variant="link" onPress={() => router.push('/legal/privacy')}>
          <Text>{t('legal.privacyTitle')}</Text>
        </Button>
      </View>
    </View>
  );
}

const ERROR_CODES = [
  'auth.sign_in_cancelled',
  'auth.sign_in_expired',
  'auth.sign_in_unavailable',
  'auth.account_disabled',
  'auth.sign_in_failed',
] as const;

/** The message key for a `?error=` code; an unknown code reads as a failed sign-in. */
function errorKeyFor(code: unknown): string {
  const known = ERROR_CODES.find((item) => item === code);
  return `auth.errors.${(known ?? 'auth.sign_in_failed').slice('auth.'.length)}`;
}

export function SignInScreen({ mode }: { mode: 'sign-in' | 'register' }) {
  const { t } = useTranslation();
  const params = useLocalSearchParams<{ returnTo?: string; error?: string }>();
  const returnTo = safeReturnTo(params.returnTo);
  const title = mode === 'register' ? t('auth.registerTitle') : t('auth.signInTitle');
  const [accepted, setAccepted] = useState(false);
  usePublicPageLoading(false);

  if (Platform.OS === 'web') {
    return (
      <WebSignIn
        mode={mode}
        title={title}
        returnTo={returnTo}
        error={params.error}
        accepted={accepted}
        onAccept={setAccepted}
      />
    );
  }
  if (!signInConfigured()) {
    return (
      <View className="mx-auto w-full max-w-lg gap-6">
        <PageHead title={title} />
        <PageHeader title={title} />
        <View className="bg-card border-divider gap-4 rounded-card border p-4 md:p-6">
          <Text className="text-muted">{t('auth.notConfigured')}</Text>
          {mode === 'register' ? (
            <AgreementCheckbox checked={accepted} onChange={setAccepted} />
          ) : null}
          <Button variant="outline" onPress={() => router.replace(returnTo as never)}>
            <Text>{t('auth.back')}</Text>
          </Button>
        </View>
      </View>
    );
  }
  return (
    <NativeSignIn
      mode={mode}
      title={title}
      returnTo={returnTo}
      accepted={accepted}
      onAccept={setAccepted}
    />
  );
}

/** Web: the identity provider signs the person in; the app only starts and reports back. */
function WebSignIn({
  mode,
  title,
  returnTo,
  error,
  accepted,
  onAccept,
}: {
  mode: 'sign-in' | 'register';
  title: string;
  returnTo: string;
  error?: string;
  accepted: boolean;
  onAccept: (accepted: boolean) => void;
}) {
  const { t } = useTranslation();
  const session = useSession();
  const signedIn = session.status === 'signed-in';

  useEffect(() => {
    if (signedIn) router.replace(returnTo as never);
  }, [signedIn, returnTo]);

  const [failure, setFailure] = useState<string | null>(null);

  const start = async () => {
    const baseUrl = apiBaseUrl();
    if (!baseUrl) return;
    if (mode === 'register') {
      // The accepted version is posted after the return, once the person is signed in.
      try {
        storePendingAcceptance((await privacyClient().getCurrentAgreement()).version);
      } catch (caught: unknown) {
        setFailure(privacyProblemMessage(caught, t));
        return;
      }
      setFailure(null);
    }
    navigateToStart(webSignInUrl(baseUrl, mode, returnTo));
  };

  return (
    <View className="mx-auto w-full max-w-lg gap-6">
      <PageHead title={title} />
      <PageHeader title={title} />
      <View className="bg-card border-divider gap-4 rounded-card border p-4 md:p-6">
        <Text className="text-muted">{t('auth.signInIntro')}</Text>
        {error ? (
          <Text role="alert" className="text-danger">
            {t(errorKeyFor(error))}
          </Text>
        ) : null}
        {mode === 'register' ? <AgreementCheckbox checked={accepted} onChange={onAccept} /> : null}
        {failure ? (
          <Text role="alert" className="text-danger">
            {failure}
          </Text>
        ) : null}
        <Button
          size="touch"
          disabled={mode === 'register' && !accepted}
          onPress={() => void start()}
        >
          <Text>{mode === 'register' ? t('auth.registerTitle') : t('auth.signInAction')}</Text>
        </Button>
        {mode === 'sign-in' ? (
          <Button variant="link" size="touch" onPress={() => router.push('/register')}>
            <Text>{t('auth.createAccountLink')}</Text>
          </Button>
        ) : null}
      </View>
    </View>
  );
}

function NativeSignIn({
  mode,
  title,
  returnTo,
  accepted,
  onAccept,
}: {
  mode: 'sign-in' | 'register';
  title: string;
  returnTo: string;
  accepted: boolean;
  onAccept: (accepted: boolean) => void;
}) {
  const { t } = useTranslation();
  const { ready, start, error, signedIn } = useNativeSignIn(mode);

  useEffect(() => {
    if (signedIn) {
      void refreshSession().then(() => router.replace(returnTo as never));
    }
  }, [signedIn, returnTo]);

  return (
    <View className="mx-auto w-full max-w-lg gap-6">
      <PageHead title={title} />
      <PageHeader title={title} />
      <View className="bg-card border-divider gap-4 rounded-card border p-4 md:p-6">
        <Text className="text-muted">{t('auth.continueWithProvider')}</Text>
        {mode === 'register' ? <AgreementCheckbox checked={accepted} onChange={onAccept} /> : null}
        <Button disabled={!ready || (mode === 'register' && !accepted)} onPress={start}>
          <Text>{title}</Text>
        </Button>
        {error ? (
          <Text role="alert" className="text-danger">
            {t('auth.failed')}
          </Text>
        ) : null}
      </View>
    </View>
  );
}
