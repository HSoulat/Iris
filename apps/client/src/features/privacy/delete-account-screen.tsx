/**
 * Delete my account (FR-060 to FR-062): the consequences, then the confirmation phrase in the
 * interface language (SUPPRIMER / DELETE), then the student is signed out. Owners and
 * professors get a plain explanation instead (the server answers 409 for them too).
 */
import { router } from 'expo-router';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { View } from 'react-native';

import { useLanguage } from '../../preferences/language';
import { Button } from '../../ui/button';
import { Input } from '../../ui/input';
import { Text } from '../../ui/text';
import { clearSession, useSession } from '../auth/current-user';
import { signOut } from '../auth/session';
import { StudentPage } from '../account/student-page';
import { usePublicPageLoading } from '../public-catalog/page-loading';
import { privacyClient } from './api';
import { deletionPhrase, privacyProblemMessage } from './problem-messages';

const CONSEQUENCES = ['bookings', 'waitlist', 'passes', 'payments', 'anonymised'] as const;

export function DeleteAccountScreen({
  remove = (phrase: string) => privacyClient().deleteMyAccount(phrase),
}: {
  remove?: (phrase: string) => Promise<void>;
}) {
  const { t } = useTranslation();
  usePublicPageLoading(false);
  const language = useLanguage();
  const session = useSession();
  const [typed, setTyped] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (session.status !== 'signed-in') return null;
  const phrase = deletionPhrase(language);
  const isStaff = session.user.roles.includes('owner') || session.user.roles.includes('professor');
  const confirm = async () => {
    setBusy(true);
    setError(null);
    try {
      await remove(typed.trim());
      await signOut();
      router.replace('/');
      clearSession();
    } catch (caught: unknown) {
      setError(privacyProblemMessage(caught, t));
      setBusy(false);
    }
  };
  return (
    <StudentPage title={t('privacy.delete.title')}>
      {isStaff ? (
        <Text role="status">{t('privacy.delete.staff')}</Text>
      ) : (
        <View className="bg-card border-divider gap-4 rounded-card border p-4 md:p-6">
          <Text className="max-w-prose">{t('privacy.delete.intro')}</Text>
          <View className="max-w-prose gap-2" testID="delete-consequences">
            {CONSEQUENCES.map((key) => (
              <Text key={key}>{`• ${t(`privacy.delete.consequence.${key}`)}`}</Text>
            ))}
          </View>
          <View className="max-w-prose gap-2">
            <Text>{t('privacy.delete.phrasePrompt', { phrase })}</Text>
            <Input
              accessibilityLabel={t('privacy.delete.phraseLabel')}
              autoCapitalize="characters"
              autoCorrect={false}
              value={typed}
              onChangeText={setTyped}
            />
          </View>
          {error ? (
            <Text role="alert" className="text-danger">
              {error}
            </Text>
          ) : null}
          <View className="flex-row flex-wrap gap-3">
            <Button
              variant="destructive"
              disabled={busy || typed.trim() !== phrase}
              onPress={() => void confirm()}
            >
              <Text>{t('privacy.delete.confirm')}</Text>
            </Button>
            <Button variant="outline" onPress={() => router.back()}>
              <Text>{t('privacy.delete.cancel')}</Text>
            </Button>
          </View>
        </View>
      )}
    </StudentPage>
  );
}
