/**
 * "Confirm it's you" (feature 014): sensitive actions need a recent sign-in. Continue leaves
 * for the identity provider and comes back to the current page; Cancel closes the dialog.
 * Unsaved input does not survive the round trip, and the dialog says so.
 */
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { webSignInUrl } from '@iris/api-client';

import { apiBaseUrl } from '../../config/api-base-url';
import { Button } from '../../ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '../../ui/dialog';
import { Text } from '../../ui/text';
import { currentPath, navigateToStart } from './navigate';
import { setReverificationHandler } from './reverify-gate';

export function ReverifyDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { t } = useTranslation();
  const proceed = () => {
    const baseUrl = apiBaseUrl();
    if (baseUrl) navigateToStart(webSignInUrl(baseUrl, 'reauthenticate', currentPath()));
  };
  return (
    <Dialog open={open} onOpenChange={(next) => (next ? undefined : onClose())}>
      <DialogContent testID="reverify-dialog">
        <DialogHeader>
          <DialogTitle>{t('reverify.title')}</DialogTitle>
          <DialogDescription>{t('reverify.body')}</DialogDescription>
        </DialogHeader>
        <Text className="text-muted">{t('reverify.unsaved')}</Text>
        <DialogFooter>
          <Button variant="outline" size="touch" onPress={onClose}>
            <Text>{t('reverify.cancel')}</Text>
          </Button>
          <Button size="touch" onPress={proceed}>
            <Text>{t('reverify.continue')}</Text>
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** Mounted once in the root layout: opens the dialog whenever the gate fires. */
export function ReverifyDialogHost() {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    setReverificationHandler(() => setOpen(true));
    return () => setReverificationHandler(null);
  }, []);
  return <ReverifyDialog open={open} onClose={() => setOpen(false)} />;
}
