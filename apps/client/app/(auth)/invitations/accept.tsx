import * as Linking from 'expo-linking';
import { Link, useRouter } from 'expo-router';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Platform, View } from 'react-native';

import { homeFor, refreshSession, useSession } from '../../../src/features/auth/current-user';
import { runTeacherCommand } from '../../../src/features/teacher/api';
import { Button } from '../../../src/ui/button';
import { PageHeader } from '../../../src/ui/page-header';
import { EmptyState, LoadingSkeleton } from '../../../src/ui/states';
import { Text } from '../../../src/ui/text';
import { usePublicPageLoading } from '../../../src/features/public-catalog/page-loading';

const STORAGE_KEY = 'iris.invitationToken';
const RETURN_TO = '/invitations/accept';

/**
 * Professor invitation acceptance (FR-009, US3/AC2–3). The single-use token arrives in the
 * link's fragment so it never reaches server logs; it is kept in session storage across
 * sign-in and removed from the address bar. The server checks expiry, reuse, and that the
 * signed-in email matches the invitation; multi-factor setup is required before admin use.
 */
export default function AcceptInvitationScreen() {
  usePublicPageLoading(false);
  const { t } = useTranslation();
  const session = useSession();
  const router = useRouter();
  const url = Linking.useURL();
  const [token, setToken] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [accepted, setAccepted] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const found = tokenFrom(Platform.OS === 'web' ? window.location.hash : url) ?? readStored();
    if (found) {
      store(found);
      setToken(found);
    }
    if (Platform.OS === 'web' && window.location.hash) {
      window.history.replaceState(null, '', window.location.pathname);
    }
  }, [url]);

  const accept = async () => {
    if (!token) return;
    setBusy(true);
    setError(null);
    const invitation = await runTeacherCommand(
      (client) => client.acceptInvitation(token),
      (message) => setError(message),
    );
    setBusy(false);
    if (invitation) {
      clearStored();
      setAccepted(true);
      await refreshSession();
    }
  };

  const k = 'rework.student.invitation';
  return (
    <View className="mx-auto w-full max-w-xl gap-6">
      <PageHeader title={t(`${k}.title`)} />
      {!token ? (
        <EmptyState title={t(`${k}.missingTitle`)} description={t(`${k}.missingBody`)} />
      ) : accepted ? (
        <View className="bg-card border-divider gap-4 rounded-card border p-4 md:p-6">
          <Text>{t(`${k}.welcome`)}</Text>
          {session.status === 'signed-in' ? (
            <Button onPress={() => router.replace(homeFor(session.user) as never)}>
              <Text>{t(`${k}.goAdmin`)}</Text>
            </Button>
          ) : null}
        </View>
      ) : session.status === 'signed-in' ? (
        <View className="bg-card border-divider gap-4 rounded-card border p-4 md:p-6">
          <Text>{t(`${k}.acceptAs`, { email: session.user.email })}</Text>
          <Button disabled={busy} onPress={accept}>
            <Text>{busy ? t(`${k}.accepting`) : t(`${k}.accept`)}</Text>
          </Button>
          {error ? (
            <Text accessibilityRole="alert">
              {error} {t(`${k}.errorHint`)}
            </Text>
          ) : null}
        </View>
      ) : session.status === 'signed-out' ? (
        <View className="bg-card border-divider gap-4 rounded-card border p-4 md:p-6">
          <Text>{t(`${k}.signInPrompt`)}</Text>
          <Link asChild href={{ pathname: '/sign-in', params: { returnTo: RETURN_TO } }}>
            <Button>
              <Text>{t(`${k}.signIn`)}</Text>
            </Button>
          </Link>
          <Link asChild href={{ pathname: '/register', params: { returnTo: RETURN_TO } }}>
            <Button variant="outline">
              <Text>{t(`${k}.register`)}</Text>
            </Button>
          </Link>
        </View>
      ) : (
        <LoadingSkeleton shape="card" />
      )}
    </View>
  );
}

function tokenFrom(source: string | null): string | null {
  const fragment = source?.split('#')[1];
  if (!fragment) return null;
  const value = new URLSearchParams(fragment).get('token');
  return value && value.length >= 16 && value.length <= 256 ? value : null;
}

function readStored(): string | null {
  try {
    return Platform.OS === 'web' ? window.sessionStorage.getItem(STORAGE_KEY) : memoryToken;
  } catch {
    return memoryToken;
  }
}

let memoryToken: string | null = null;

function store(value: string) {
  memoryToken = value;
  try {
    if (Platform.OS === 'web') window.sessionStorage.setItem(STORAGE_KEY, value);
  } catch {
    // Private mode: the in-memory copy survives client-side navigation to sign-in.
  }
}

function clearStored() {
  memoryToken = null;
  try {
    if (Platform.OS === 'web') window.sessionStorage.removeItem(STORAGE_KEY);
  } catch {
    // Nothing stored.
  }
}
