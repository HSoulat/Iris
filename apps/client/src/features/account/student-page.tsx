/**
 * Student page frame (account, passes, bookings, waiting list) (feature 010, T112): the page header and the content sit in
 * `Band`s at the page width (`max-w-6xl`), like the news page (T104), instead of a narrow
 * column. `StudentGrid` lays cards out in two columns from 768 px and stacks them on a phone
 * (`StudentStack` keeps one column, for the account and notification pages);
 * descriptive text inside the cards uses `max-w-prose`.
 */
import type { ComponentProps, ReactNode } from 'react';
import { View } from 'react-native';

import { Band } from '../../ui/band';
import { PageHeader } from '../../ui/page-header';
import { PageHead } from '../public-catalog/page-head';

export function StudentPage({
  title,
  description,
  header,
  children,
}: {
  title: string;
  description?: string;
  /** Extra `PageHeader` props (focusable title, language tag, actions). */
  header?: Partial<ComponentProps<typeof PageHeader>>;
  children: ReactNode;
}) {
  return (
    <>
      <PageHead title={title} />
      <Band tone="header" className="pt-8 pb-6 md:pt-8 md:pb-6">
        <PageHeader variant="public" title={title} description={description} {...header} />
      </Band>
      <Band tone="surface" className="py-6 md:py-8" testID="student-content">
        <View className="gap-6">{children}</View>
      </Band>
    </>
  );
}

/** Cards side by side from 768 px, stacked below. */
export function StudentGrid({ children }: { children: ReactNode }) {
  return (
    <View testID="student-grid" className="gap-6 md:flex-row md:flex-wrap">
      {children}
    </View>
  );
}

/** Cards in one column at every width (my account, notification preferences). */
export function StudentStack({ children }: { children: ReactNode }) {
  return (
    <View testID="student-stack" className="gap-6">
      {children}
    </View>
  );
}

/** Class for a card inside `StudentGrid`: full width on a phone, half the row from 768 px. */
export const STUDENT_CARD = 'w-full md:w-[48.5%]';
