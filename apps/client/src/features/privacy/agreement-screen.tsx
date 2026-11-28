/**
 * Acceptance gate (FR-063): while the student owes the current agreement, every student route
 * leads here. Offers reading the terms and privacy notice, accepting, and signing out.
 */
import { router } from 'expo-router';
import { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { View } from 'react-native';
import { ApiError, type AgreementVersion } from '@iris/api-client';

import { Button } from '../../ui/button';
import { LoadingSkeleton } from '../../ui/states';
import { PageHeader } from '../../ui/page-header';
import { Text } from '../../ui/text';
import { clearSession, refreshSession } from '../auth/current-user';
import { signOut } from '../auth/session';
import { PageHead } from '../public-catalog/page-head';
import { usePublicPageLoading } from '../public-catalog/page-loading';
import { privacyClient } from './api';
import { privacyProblemMessage } from './problem-messages';

export function AgreementScreen() {
  const { t } = useTranslation();
  const [agreement, setAgreement] = useState<AgreementVersion | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  usePublicPageLoading(loading);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      setAgreement(await privacyClient().getCurrentAgreement());
      setError(null);
    } catch (caught: unknown) {
      setError(privacyProblemMessage(caught, t));
    } finally {
      setLoading(false);
    }
  }, [t]);
  useEffect(() => {
    void load();
  }, [load]);

  const accept = async () => {
    if (!agreement) return;
    setBusy(true);
    setError(null);
    try {
      await privacyClient().acceptAgreement(agreement.version);
      await refreshSession();
      router.replace('/bookings');
    } catch (caught: unknown) {
      setError(privacyProblemMessage(caught, t));
      // A newer version was published meanwhile: show it instead.
      if (caught instanceof ApiError && caught.code === 'agreement.not_latest') await load();
    } finally {
      setBusy(false);
    }
  };

  return (
    <View className="mx-auto w-full max-w-2xl gap-6">
      <PageHead title={t('privacy.agreement.title')} />
      <PageHeader title={t('privacy.agreement.title')} description={t('privacy.agreement.intro')} />
      {loading ? <LoadingSkeleton count={2} shape="line" /> : null}
      {agreement ? (
        <Text variant="muted">{t('legal.version', { version: agreement.version })}</Text>
      ) : null}
      <View className="flex-row flex-wrap gap-3">
        <Button variant="link" onPress={() => router.push('/legal/terms')}>
          <Text>{t('legal.termsTitle')}</Text>
        </Button>
        <Button variant="link" onPress={() => router.push('/legal/privacy')}>
          <Text>{t('legal.privacyTitle')}</Text>
        </Button>
      </View>
      {error ? (
        <Text role="alert" className="text-danger">
          {error}
        </Text>
      ) : null}
      <View className="flex-row flex-wrap gap-3">
        <Button disabled={!agreement || busy} onPress={() => void accept()}>
          <Text>{t('privacy.agreement.accept')}</Text>
        </Button>
        <Button
          variant="outline"
          onPress={async () => {
            await signOut();
            router.replace('/');
            clearSession();
          }}
        >
          <Text>{t('menu.signOut')}</Text>
        </Button>
      </View>
    </View>
  );
}
