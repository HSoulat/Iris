import * as Linking from 'expo-linking';
import { Link } from 'expo-router';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Platform, View } from 'react-native';
import { ApiError, createProfileClient } from '@iris/api-client';

import { apiBaseUrl } from '../../../../src/config/api-base-url';
import { studentAuth } from '../../../../src/features/auth/session';
import { usePublicPageLoading } from '../../../../src/features/public-catalog/page-loading';
import { Button } from '../../../../src/ui/button';
import { PageHeader } from '../../../../src/ui/page-header';
import { Text } from '../../../../src/ui/text';

type Outcome = 'working' | 'done' | 'expired' | 'unavailable' | 'failed' | 'missing';

/**
 * Email change confirmation (feature 011, US2). The single-use token arrives in the link's
 * fragment (`#token=...`) so it never reaches server logs; it is read once, removed from the
 * address bar, and posted once. 204 means the address changed; 410 means an expired or used
 * link; 409 means the address is no longer free; anything else (429, 503) asks to retry later.
 */
export default function ConfirmEmailChangeScreen() {
  usePublicPageLoading(false);
  const { t } = useTranslation();
  const url = Linking.useURL();
  const [outcome, setOutcome] = useState<Outcome>('working');
  const token = useRef<string | null>(null);
  const started = useRef(false);

  const confirm = useCallback(async () => {
    if (!token.current) return setOutcome('missing');
    setOutcome('working');
    try {
      const base = apiBaseUrl();
      if (!base) throw new Error('missing API base URL');
      await createProfileClient(base, studentAuth()).confirmEmailChange(token.current);
      token.current = null;
      setOutcome('done');
    } catch (error) {
      if (error instanceof ApiError && error.status === 410) {
        token.current = null;
        setOutcome('expired');
      } else if (error instanceof ApiError && error.status === 409) {
        token.current = null;
        setOutcome('unavailable');
      } else {
        setOutcome('failed');
      }
    }
  }, []);

  useEffect(() => {
    if (started.current) return;
    const found = tokenFrom(Platform.OS === 'web' ? window.location.hash : url);
    if (Platform.OS === 'web' && window.location.hash) {
      window.history.replaceState(null, '', window.location.pathname);
    }
    if (!found && Platform.OS !== 'web' && !url) return; // native: wait for the initial URL
    started.current = true;
    token.current = found;
    void confirm();
  }, [url, confirm]);

  const k = 'emailChange.confirm';
  return (
    <View className="mx-auto w-full max-w-xl gap-6">
      <PageHeader title={t(`${k}.title`)} />
      <View className="bg-card border-divider gap-4 rounded-card border p-4 md:p-6">
        <Text role={outcome === 'working' || outcome === 'done' ? 'status' : 'alert'}>
          {t(MESSAGES[outcome])}
        </Text>
        {outcome === 'done' ? (
          <Link asChild href="/sign-in">
            <Button>
              <Text>{t(`${k}.signIn`)}</Text>
            </Button>
          </Link>
        ) : null}
        {outcome === 'failed' ? (
          <Button variant="outline" onPress={() => void confirm()}>
            <Text>{t(`${k}.retry`)}</Text>
          </Button>
        ) : null}
        {outcome === 'expired' || outcome === 'unavailable' || outcome === 'missing' ? (
          <Link asChild href="/account">
            <Button variant="outline">
              <Text>{t(`${k}.toProfile`)}</Text>
            </Button>
          </Link>
        ) : null}
      </View>
    </View>
  );
}

const MESSAGES: Record<Outcome, string> = {
  working: 'emailChange.confirm.working',
  done: 'emailChange.confirm.success',
  expired: 'emailChange.confirm.expired',
  unavailable: 'emailChange.confirm.unavailable',
  failed: 'emailChange.confirm.failed',
  missing: 'emailChange.confirm.missing',
};

function tokenFrom(source: string | null): string | null {
  const fragment = source?.split('#')[1];
  if (!fragment) return null;
  const value = new URLSearchParams(fragment).get('token');
  return value && value.length >= 16 && value.length <= 256 ? value : null;
}
