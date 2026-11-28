/**
 * The 412 dialog of My profile (feature 011): the profile changed elsewhere. It lists the
 * fields whose stored value now differs from the person's input and offers to take the stored
 * values or to keep editing (the next save then goes through under the new version).
 */
import { useTranslation } from 'react-i18next';
import { View } from 'react-native';

import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '../../ui/alert-dialog';
import { Button } from '../../ui/button';
import { Text } from '../../ui/text';
import type { ProfileField } from './validation';

export function ConflictDialog({
  open,
  fields,
  onUseCurrent,
  onKeepEditing,
}: {
  open: boolean;
  fields: ProfileField[];
  onUseCurrent: () => void;
  onKeepEditing: () => void;
}) {
  const { t } = useTranslation();
  return (
    <AlertDialog open={open} onOpenChange={(next) => (next ? undefined : onKeepEditing())}>
      <AlertDialogContent testID="profile-conflict">
        <AlertDialogHeader>
          <AlertDialogTitle>{t('profile.conflict.title')}</AlertDialogTitle>
          <AlertDialogDescription>{t('profile.conflict.body')}</AlertDialogDescription>
        </AlertDialogHeader>
        <View className="gap-1" role="list">
          {fields.map((field) => (
            <Text key={field} role="listitem">
              {t(`profile.conflict.fields.${field}`)}
            </Text>
          ))}
        </View>
        <AlertDialogFooter>
          <AlertDialogCancel>
            <Text>{t('profile.conflict.keepEditing')}</Text>
          </AlertDialogCancel>
          <Button onPress={onUseCurrent}>
            <Text>{t('profile.conflict.useCurrent')}</Text>
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
