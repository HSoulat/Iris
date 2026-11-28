/**
 * FormSection, FormField, and FormActions (feature 007, ui-contract § Shared patterns): a
 * titled group of fields with labels above the fields and help and error text below them, and
 * Save and Cancel in one fixed position at the bottom of every form, sticky on phones.
 * Spacing: gap between fields 4, label to field and field to help or error text 1.
 */
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { View } from 'react-native';

import { Button } from './button';
import { Text } from './text';
import { useIsWide } from './page-header';
import { cn } from './utils';

export function FormSection({
  title,
  description,
  children,
  className,
}: {
  title: string;
  description?: string;
  children: ReactNode;
  className?: string;
}) {
  return (
    <View
      role="group"
      accessibilityLabel={title}
      className={cn('bg-card border-divider gap-4 rounded-card border p-4 md:p-6', className)}
    >
      <View className="gap-1">
        <Text variant="h3">{title}</Text>
        {description ? <Text variant="muted">{description}</Text> : null}
      </View>
      {children}
    </View>
  );
}

/** One field: label above, the control, then help text and error text below. */
export function FormField({
  label,
  help,
  error,
  testID,
  children,
}: {
  label: string;
  help?: string;
  error?: string;
  testID?: string;
  children: ReactNode;
}) {
  return (
    <View testID={testID} className="gap-1">
      <Text className="font-sans-semibold text-sm">{label}</Text>
      {children}
      {help ? <Text variant="muted">{help}</Text> : null}
      {error ? (
        <Text role="alert" className="text-danger text-sm">
          {error}
        </Text>
      ) : null}
    </View>
  );
}

/** Cancel then Save, always in the same order; sticky at the bottom on phones. */
export function FormActions({
  onSave,
  onCancel,
  saving = false,
  saveLabel,
  cancelLabel,
  className,
}: {
  onSave: () => void;
  onCancel: () => void;
  saving?: boolean;
  saveLabel?: string;
  cancelLabel?: string;
  className?: string;
}) {
  const { t } = useTranslation();
  const wide = useIsWide();
  const save = saveLabel ?? t('ui.form.save');
  const cancel = cancelLabel ?? t('ui.form.cancel');
  return (
    <View
      testID="form-actions"
      className={cn(
        'flex-row items-center justify-end gap-2',
        wide ? '' : 'bg-surface border-divider sticky bottom-0 border-t px-4 py-3',
        className,
      )}
    >
      <Button variant="outline" onPress={onCancel} accessibilityLabel={cancel}>
        <Text>{cancel}</Text>
      </Button>
      <Button onPress={onSave} disabled={saving} accessibilityLabel={save}>
        <Text>{save}</Text>
      </Button>
    </View>
  );
}
