/**
 * Which classes of a series an edit, reschedule, or cancellation applies to (feature 004, US4;
 * contracts/ui-contract.md "Class detail with series"): "Ce cours uniquement" (the default)
 * or "Ce cours et les suivants (N cours)". The dialog traps focus while open and gives it back
 * to the control that opened it.
 */
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { View } from 'react-native';

import { Button } from '../../ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '../../ui/dialog';
import { Label } from '../../ui/label';
import { RadioGroup, RadioGroupItem } from '../../ui/radio-group';
import { Text } from '../../ui/text';

export type SeriesScope = 'only' | 'following';

export function SeriesScopeDialog({
  open,
  followingCount,
  onChoose,
  onClose,
}: {
  open: boolean;
  /** Classes from this one to the end of the series, this one included. */
  followingCount: number;
  onChoose: (scope: SeriesScope) => void;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const [scope, setScope] = useState<SeriesScope>('only');
  useEffect(() => {
    if (open) setScope('only');
  }, [open]);

  return (
    <Dialog open={open} onOpenChange={(next) => !next && onClose()}>
      <DialogContent testID="series-scope-dialog">
        <DialogHeader>
          <DialogTitle>{t('planning.seriesScope.title')}</DialogTitle>
          <DialogDescription>{t('planning.seriesScope.description')}</DialogDescription>
        </DialogHeader>
        <RadioGroup
          value={scope}
          onValueChange={(value) => setScope(value as SeriesScope)}
          aria-label={t('planning.seriesScope.title')}
        >
          <View className="flex-row items-center gap-3">
            <RadioGroupItem value="only" aria-labelledby="series-scope-only" />
            <Label nativeID="series-scope-only" onPress={() => setScope('only')}>
              {t('planning.seriesScope.only')}
            </Label>
          </View>
          <View className="flex-row items-center gap-3">
            <RadioGroupItem value="following" aria-labelledby="series-scope-following" />
            <Label nativeID="series-scope-following" onPress={() => setScope('following')}>
              {t('planning.seriesScope.following', { count: followingCount })}
            </Label>
          </View>
        </RadioGroup>
        <DialogFooter>
          <Button variant="outline" onPress={onClose}>
            <Text>{t('planning.form.cancel')}</Text>
          </Button>
          <Button onPress={() => onChoose(scope)}>
            <Text>{t('planning.seriesScope.continue')}</Text>
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
