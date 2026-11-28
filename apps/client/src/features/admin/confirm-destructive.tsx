/**
 * Confirmation for a destructive admin action (feature 002, T110; FR-027): an alert dialog that
 * names what the action does and to whom, so the owner never confirms blind. The consequences
 * are passed in already translated, one line each.
 */
import { useTranslation } from 'react-i18next';
import { View } from 'react-native';

import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '../../ui/alert-dialog';
import { Button } from '../../ui/button';
import { Text } from '../../ui/text';

export function ConfirmDestructive({
  open,
  onOpenChange,
  title,
  consequences,
  confirmLabel,
  cancelLabel,
  onConfirm,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  /** What will happen, one sentence per entry. */
  consequences: string[];
  confirmLabel: string;
  /** Defaults to "Cancel". */
  cancelLabel?: string;
  onConfirm: () => void | Promise<void>;
}) {
  const { t } = useTranslation();
  return (
    <AlertDialog open={open} onOpenChange={onOpenChange}>
      <AlertDialogContent testID="confirm-destructive">
        <AlertDialogHeader>
          <AlertDialogTitle>{title}</AlertDialogTitle>
          <AlertDialogDescription>{t('admin.confirm.description')}</AlertDialogDescription>
        </AlertDialogHeader>
        <View className="gap-1" testID="confirm-consequences" role="list">
          {consequences.map((line) => (
            <Text key={line} role="listitem">
              {line}
            </Text>
          ))}
        </View>
        <AlertDialogFooter>
          <AlertDialogCancel>
            <Text>{cancelLabel ?? t('admin.confirm.cancel')}</Text>
          </AlertDialogCancel>
          <AlertDialogAction asChild>
            {/* On web Radix injects `onClick` into this button (to close the dialog), and Button
                then ignores `onPress`; so the action is also passed as `onClick` (never both). */}
            <Button
              variant="destructive"
              onPress={() => void onConfirm()}
              onClick={() => void onConfirm()}
            >
              <Text>{confirmLabel}</Text>
            </Button>
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
