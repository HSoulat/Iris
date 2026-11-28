/**
 * Layout pieces shared by the admin sections (feature 002, T112): a page with its heading, a
 * card, and a labelled text field with its error. They use design tokens only, so both themes
 * and the section styling stay consistent.
 */
import type { ReactNode } from 'react';
import { View } from 'react-native';

import { Input } from '../../ui/input';
import { Label } from '../../ui/label';
import { PageHeader } from '../../ui/page-header';
import { Textarea } from '../../ui/textarea';
import { Text } from '../../ui/text';
import { cn } from '../../ui/utils';
import { FieldError } from './form';

/** One admin screen: the shared page header (the screen's only h1), then the content. */
export function AdminPage({
  title,
  description,
  actions,
  nested = false,
  children,
}: {
  title: string;
  description?: string;
  actions?: ReactNode;
  /** Inside a screen that already has its own header (the roster tabs): a level-2 heading. */
  nested?: boolean;
  children: ReactNode;
}) {
  return (
    <View className="gap-6">
      {nested ? (
        <Text variant="h2">{title}</Text>
      ) : (
        <PageHeader title={title} description={description} actions={actions} />
      )}
      {children}
    </View>
  );
}

export function AdminCard({
  title,
  children,
  className,
}: {
  title?: string;
  children: ReactNode;
  className?: string;
}) {
  return (
    <View className={cn('bg-card border-divider gap-3 rounded-card border p-4', className)}>
      {title ? <Text variant="h3">{title}</Text> : null}
      {children}
    </View>
  );
}

/** A problem shown above a section; read out as an alert. */
export function AdminAlert({ message }: { message: string | null }) {
  if (!message) return null;
  return (
    <Text role="alert" className="text-danger">
      {message}
    </Text>
  );
}

type InputProps = React.ComponentProps<typeof Input>;

/** A visible label, the input, and the field's error under it. */
export function TextField({
  id,
  label,
  error,
  className,
  ...input
}: { id: string; label: string; error?: string } & Omit<InputProps, 'id'>) {
  return (
    <View className={cn('gap-1', className)}>
      <Label nativeID={id}>{label}</Label>
      {input.multiline ? (
        <Textarea aria-labelledby={id} accessibilityLabel={label} {...input} />
      ) : (
        <Input aria-labelledby={id} accessibilityLabel={label} {...input} />
      )}
      <FieldError message={error} />
    </View>
  );
}
