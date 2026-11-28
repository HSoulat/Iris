/**
 * "My class" (feature 012 US2, FR-006..FR-008): a header button for signed-in professors that
 * opens the attendance of their current class. The server picks the class when the button is
 * pressed (FR-007); no class, or a refusal, opens the class list. A network or server failure
 * shows a toast with a way to the class list. Visibility is a convenience only: the studio
 * service enforces who may open a list (FR-006).
 */
import { router, type Href } from 'expo-router';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ApiError } from '@iris/api-client';

import { Button } from '../../ui/button';
import { Icon } from '../../ui/icon';
import { NAV_ICONS } from '../../ui/nav-icons';
import { useIsWide } from '../../ui/page-header';
import { Text } from '../../ui/text';
import { useToast } from '../../ui/toast';
import { useSession } from '../auth/current-user';
import { teacherClient } from './api';

const CLASS_LIST = '/admin/rosters' as Href;

/**
 * Renders nothing unless the session holds the professor role. `onPress` runs on press, so the
 * phone header can close its menu. The toast hook lives in `MyClassAction`, which only mounts
 * for professors: public pages render the header without a toast provider in unit tests.
 */
export function MyClassButton({ onPress }: { onPress?: () => void }) {
  const session = useSession();
  if (session.status !== 'signed-in' || !session.user.roles.includes('professor')) return null;
  return <MyClassAction onPress={onPress} />;
}

function MyClassAction({ onPress }: { onPress?: () => void }) {
  const { t } = useTranslation();
  const wide = useIsWide();
  const toast = useToast();
  const [busy, setBusy] = useState(false);

  const open = async () => {
    onPress?.();
    if (busy) return;
    setBusy(true);
    try {
      const current = await teacherClient().getMyCurrentClass();
      router.push(current.class ? (`/admin/rosters/${current.class.id}` as Href) : CLASS_LIST);
    } catch (error) {
      const status = error instanceof ApiError ? error.status : null;
      if (status === 401 || status === 403) {
        router.push(CLASS_LIST);
      } else {
        toast.show({
          title: t('myClass.lookupFailed'),
          tone: 'danger',
          action: { label: t('myClass.openList'), onPress: () => router.push(CLASS_LIST) },
        });
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <Button
      size={wide ? 'touch' : 'touchIcon'}
      className={wide ? undefined : 'h-[44px] w-[44px]'}
      testID="my-class-button"
      accessibilityLabel={t('myClass.a11yLabel')}
      accessibilityState={{ busy }}
      onPress={() => void open()}
    >
      <Icon as={NAV_ICONS.rosters} className="size-4" />
      {wide ? <Text>{t('myClass.button')}</Text> : null}
    </Button>
  );
}
