import type { ReactNode } from 'react';
import { View } from 'react-native';

import { Button } from '../../ui/button';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '../../ui/dialog';
import { useIsWide } from '../../ui/page-header';
import { Text } from '../../ui/text';

/**
 * A tab's "New ..." button above its list, aligned to the start, so it needs no scrolling
 * (feature 010, T147; this departs from 007 FR-020's "list first, then button"). The form opens in a
 * dialog on phones and in a panel beside the list from 768 px wide, so the list stays in view.
 */
export function ListWithForm({
  list,
  newLabel,
  newTestID,
  formTitle,
  form,
  open,
  onOpenChange,
}: {
  list: ReactNode;
  /** The button text; omit it (with `form`) for a read-only list. */
  newLabel?: string;
  newTestID?: string;
  formTitle?: string;
  /** The form, rendered only while `open`. */
  form?: ReactNode;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const wide = useIsWide();
  const button = newLabel ? (
    <Button
      variant="outline"
      className="self-start"
      testID={newTestID}
      aria-expanded={open}
      onPress={() => onOpenChange(true)}
    >
      <Text>{newLabel}</Text>
    </Button>
  ) : null;

  if (wide) {
    return (
      <View className="flex-row items-start gap-6">
        <View className="min-w-0 flex-1 gap-4">
          {button}
          {list}
        </View>
        {open && form ? (
          <View testID="side-panel" className="w-96 max-w-full">
            {form}
          </View>
        ) : null}
      </View>
    );
  }
  return (
    <View className="gap-4">
      {button}
      {list}
      {form ? (
        <Dialog open={open} onOpenChange={onOpenChange}>
          <DialogContent>
            <DialogHeader>
              <DialogTitle>{formTitle ?? ''}</DialogTitle>
            </DialogHeader>
            {open ? form : null}
          </DialogContent>
        </Dialog>
      ) : null}
    </View>
  );
}
