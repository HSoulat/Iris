/**
 * Studio Settings → Locations (feature 004, FR-029; contracts/ui-contract.md "Locations"): the
 * owner adds, renames, reorders, deactivates, reactivates and deletes the rooms offered in the
 * scheduling form. Deletion (feature 007, US8, FR-060 to FR-063) asks for confirmation; a
 * location used by any class or series is refused with 409 `location_in_use`, and the refusal
 * dialog gives the counts and offers to deactivate instead. A 403 means the multi-factor
 * sign-in is older than 15 minutes, so the owner is asked to sign in again.
 */
import { ApiError, type Location } from '@iris/api-client';
import ArrowDown from 'lucide-react-native/icons/arrow-down';
import ArrowUp from 'lucide-react-native/icons/arrow-up';
import { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { View } from 'react-native';

import { ConfirmDestructive } from '../admin/confirm-destructive';
import { teacherClient } from '../teacher/api';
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
import { Badge } from '../../ui/badge';
import { Button } from '../../ui/button';
import { Icon } from '../../ui/icon';
import { Input } from '../../ui/input';
import { Label } from '../../ui/label';
import { EmptyState, ErrorState, LoadingSkeleton } from '../../ui/states';
import { Text } from '../../ui/text';
import { problemMessage } from './problem-messages';

type InUse = { location: Location; classCount: number; seriesCount: number };
type Editing = { id: string | 'new'; name: string; error: string | null } | null;

export function LocationsSection() {
  const { t } = useTranslation();
  const [locations, setLocations] = useState<Location[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [editing, setEditing] = useState<Editing>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [confirming, setConfirming] = useState<Location | null>(null);
  const [inUse, setInUse] = useState<InUse | null>(null);

  const load = useCallback(async () => {
    setFailed(false);
    try {
      setLocations((await teacherClient().listAdminLocations()).items);
    } catch (error: unknown) {
      if (error instanceof ApiError && error.status === 403) {
        setNotice(t('settings.locations.stepUp'));
        setLocations([]);
      } else {
        console.warn('[iris] locations', error);
        setFailed(true);
      }
    }
  }, [t]);

  useEffect(() => {
    void load();
  }, [load]);

  /** Run a change; field problems go under the name field, a 403 asks for a fresh sign-in. */
  const run = async (change: () => Promise<unknown>) => {
    setBusy(true);
    setNotice(null);
    try {
      await change();
      setEditing(null);
      await load();
      return true;
    } catch (error: unknown) {
      if (error instanceof ApiError && error.status === 403) {
        setNotice(t('settings.locations.stepUp'));
      } else {
        const problem = problemMessage(error, t);
        if (problem.field === 'name' && editing) setEditing({ ...editing, error: problem.message });
        else setNotice(problem.message);
      }
      return false;
    } finally {
      setBusy(false);
    }
  };

  const save = () => {
    if (!editing) return;
    const name = editing.name;
    void run(() =>
      editing.id === 'new'
        ? teacherClient().createLocation(name)
        : teacherClient().updateLocation(editing.id, { name }),
    );
  };

  /** Delete after confirmation; a 409 opens the refusal dialog instead of a message. */
  const remove = async (location: Location) => {
    setConfirming(null);
    setBusy(true);
    setNotice(null);
    try {
      await teacherClient().deleteLocation(location.id);
      await load();
    } catch (error: unknown) {
      if (error instanceof ApiError && error.status === 403) {
        setNotice(t('settings.locations.stepUp'));
      } else if (error instanceof ApiError && error.code === 'location_in_use') {
        setInUse({
          location,
          classCount: error.classCount ?? 0,
          seriesCount: error.seriesCount ?? 0,
        });
      } else {
        setNotice(problemMessage(error, t).message);
      }
    } finally {
      setBusy(false);
    }
  };

  const deactivateInstead = async () => {
    const target = inUse?.location;
    if (!target) return;
    if (await run(() => teacherClient().updateLocation(target.id, { status: 'inactive' }))) {
      setInUse(null);
    }
  };

  const move = (index: number, delta: number) => {
    if (!locations) return;
    const order = locations.map((location) => location.id);
    const [moved] = order.splice(index, 1);
    order.splice(index + delta, 0, moved);
    void run(() => teacherClient().reorderLocations(order));
  };

  const nameField = (labelId: string) =>
    editing ? (
      <View className="gap-2">
        <Label nativeID={labelId}>{t('settings.locations.name')}</Label>
        <View className="flex-row flex-wrap gap-2">
          <Input
            aria-labelledby={labelId}
            aria-describedby={editing.error ? `${labelId}-error` : undefined}
            aria-invalid={Boolean(editing.error)}
            autoFocus
            maxLength={80}
            value={editing.name}
            onChangeText={(name) => setEditing({ ...editing, name, error: null })}
            onSubmitEditing={save}
            className="min-w-48 flex-1"
          />
          <Button onPress={save} disabled={busy}>
            <Text>{t('settings.locations.save')}</Text>
          </Button>
          <Button variant="outline" onPress={() => setEditing(null)}>
            <Text>{t('settings.locations.cancel')}</Text>
          </Button>
        </View>
        {editing.error ? (
          <Text nativeID={`${labelId}-error`} className="text-danger text-sm">
            {editing.error}
          </Text>
        ) : null}
      </View>
    ) : null;

  const addControl =
    editing?.id === 'new' ? (
      nameField('location-name-new')
    ) : (
      <Button
        variant="outline"
        className="self-start"
        onPress={() => setEditing({ id: 'new', name: '', error: null })}
      >
        <Text>{t('settings.locations.add')}</Text>
      </Button>
    );

  return (
    <View
      className="bg-card border-divider gap-4 rounded-card border p-4"
      role="region"
      aria-labelledby="locations-title"
    >
      <Text variant="h3" nativeID="locations-title">
        {t('settings.locations.title')}
      </Text>
      <Text className="text-muted">{t('settings.locations.description')}</Text>
      {notice ? (
        <Text role="alert" className="text-danger">
          {notice}
        </Text>
      ) : null}
      {failed ? (
        <ErrorState messageKey="settings.locations.loadFailed" onRetry={() => void load()} />
      ) : locations === null ? (
        <LoadingSkeleton count={2} shape="row" />
      ) : locations.length === 0 ? (
        <EmptyState title={t('settings.locations.empty')} />
      ) : (
        <View className="gap-2" role="list">
          {locations.map((location, index) => (
            <View key={location.id} role="listitem" className="border-divider gap-2 border-b pb-2">
              {editing?.id === location.id ? (
                nameField(`location-name-${location.id}`)
              ) : (
                <View className="flex-row flex-wrap items-center gap-2">
                  <Text className="min-w-32 flex-1">{location.name}</Text>
                  <Badge variant={location.status === 'active' ? 'default' : 'outline'}>
                    <Text>
                      {t(
                        location.status === 'active'
                          ? 'settings.locations.active'
                          : 'settings.locations.inactive',
                      )}
                    </Text>
                  </Badge>
                  <Button
                    variant="ghost"
                    size="icon"
                    disabled={busy || index === 0}
                    onPress={() => move(index, -1)}
                    accessibilityLabel={t('settings.locations.moveUp', { name: location.name })}
                  >
                    <Icon as={ArrowUp} className="size-4" />
                  </Button>
                  <Button
                    variant="ghost"
                    size="icon"
                    disabled={busy || index === locations.length - 1}
                    onPress={() => move(index, 1)}
                    accessibilityLabel={t('settings.locations.moveDown', { name: location.name })}
                  >
                    <Icon as={ArrowDown} className="size-4" />
                  </Button>
                  <Button
                    variant="outline"
                    size="sm"
                    onPress={() =>
                      setEditing({ id: location.id, name: location.name, error: null })
                    }
                    accessibilityLabel={t('settings.locations.rename', { name: location.name })}
                  >
                    <Text>{t('settings.locations.renameAction')}</Text>
                  </Button>
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={busy}
                    onPress={() =>
                      void run(() =>
                        teacherClient().updateLocation(location.id, {
                          status: location.status === 'active' ? 'inactive' : 'active',
                        }),
                      )
                    }
                    accessibilityLabel={t(
                      location.status === 'active'
                        ? 'settings.locations.deactivate'
                        : 'settings.locations.reactivate',
                      { name: location.name },
                    )}
                  >
                    <Text>
                      {t(
                        location.status === 'active'
                          ? 'settings.locations.deactivateAction'
                          : 'settings.locations.reactivateAction',
                      )}
                    </Text>
                  </Button>
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={busy}
                    onPress={() => setConfirming(location)}
                    accessibilityLabel={t('settings.locationDelete.actionLabel', {
                      name: location.name,
                    })}
                  >
                    <Text>{t('settings.locationDelete.action')}</Text>
                  </Button>
                </View>
              )}
            </View>
          ))}
        </View>
      )}
      {!failed && locations !== null ? addControl : null}
      <ConfirmDestructive
        open={confirming !== null}
        onOpenChange={(open) => {
          if (!open) setConfirming(null);
        }}
        title={t('settings.locationDelete.confirm.title', { name: confirming?.name ?? '' })}
        consequences={[
          t('settings.locationDelete.confirm.body'),
          t('settings.locationDelete.confirm.order'),
        ]}
        confirmLabel={t('settings.locationDelete.confirm.confirm')}
        cancelLabel={t('settings.locationDelete.confirm.cancel')}
        onConfirm={() => (confirming ? remove(confirming) : undefined)}
      />
      <AlertDialog
        open={inUse !== null}
        onOpenChange={(open) => {
          if (!open) setInUse(null);
        }}
      >
        <AlertDialogContent testID="location-in-use">
          <AlertDialogHeader>
            <AlertDialogTitle>{t('settings.locationDelete.inUse.title')}</AlertDialogTitle>
            <AlertDialogDescription>
              {t('settings.locationDelete.inUse.hint')}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <Text>
            {t('settings.locationDelete.inUse.used', {
              classes: t('settings.locationDelete.inUse.classes', {
                count: inUse?.classCount ?? 0,
              }),
              series: t('settings.locationDelete.inUse.series', { count: inUse?.seriesCount ?? 0 }),
            })}
          </Text>
          <AlertDialogFooter>
            <AlertDialogCancel>
              <Text>{t('settings.locationDelete.inUse.close')}</Text>
            </AlertDialogCancel>
            <AlertDialogAction asChild>
              {/* `onClick` as well: on web Radix injects one and Button then ignores `onPress`. */}
              <Button
                disabled={busy}
                onPress={() => void deactivateInstead()}
                onClick={() => void deactivateInstead()}
              >
                <Text>{t('settings.locationDelete.inUse.deactivate')}</Text>
              </Button>
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </View>
  );
}
