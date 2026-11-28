/**
 * Class levels editor (feature 002, T109; FR-064, FR-065): the owner adds a level (French name
 * required, English optional), renames it, reorders by dragging or with the Move up / Move down
 * buttons, and retires it. Levels are never deleted; a retired row is greyed and tagged
 * "Retired", and can be reactivated. A 403 means the multi-factor sign-in is older than
 * 15 minutes, so the owner is asked to sign in again.
 */
import { ApiError, type ClassLevel } from '@iris/api-client';
import { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { View } from 'react-native';

import { ReorderList } from '../appearance/reorder-list';
import { teacherClient } from '../teacher/api';
import { Badge } from '../../ui/badge';
import { Button } from '../../ui/button';
import { Input } from '../../ui/input';
import { Label } from '../../ui/label';
import { FormActions } from '../../ui/form-section';
import { PageHeader } from '../../ui/page-header';
import { EmptyState, ErrorState, LoadingSkeleton } from '../../ui/states';
import { Text } from '../../ui/text';

/** Problem codes the level routes return (422), mapped to their translated messages. */
const PROBLEM_KEYS: Record<string, string> = {
  'class_level.name_required': 'levels.problems.nameRequired',
  'class_level.name_too_long': 'levels.problems.nameTooLong',
  'class_level.name_taken': 'levels.problems.nameTaken',
  'class_level.no_change': 'levels.problems.noChange',
  'class_level.reorder_mismatch': 'levels.problems.reorderMismatch',
  'class.level_inactive': 'levels.problems.levelInactive',
};

type Editing = { id: string | 'new'; nameFr: string; nameEn: string; error: string | null } | null;
type Row = { key: string; visible: boolean; level: ClassLevel };

export function LevelsEditor() {
  const { t, i18n } = useTranslation();
  const [levels, setLevels] = useState<ClassLevel[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [editing, setEditing] = useState<Editing>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const nameOf = (level: ClassLevel) =>
    i18n.language === 'en' && level.name.en?.trim() ? level.name.en : level.name.fr;

  const load = useCallback(async () => {
    setFailed(false);
    try {
      setLevels((await teacherClient().listAdminClassLevels()).items);
    } catch (error: unknown) {
      console.warn('[iris] class levels', error);
      setFailed(true);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  /** Run a change, then reload; 403 asks for a fresh sign-in, other problems show a banner. */
  const run = async (change: () => Promise<unknown>): Promise<boolean> => {
    setBusy(true);
    setNotice(null);
    try {
      await change();
      setEditing(null);
      await load();
      return true;
    } catch (error: unknown) {
      if (error instanceof ApiError && error.status === 403) {
        setNotice(t('levels.stepUp'));
      } else if (error instanceof ApiError && error.status === 422) {
        const key = error.code ? PROBLEM_KEYS[error.code] : undefined;
        const message = t(key ?? 'levels.invalid');
        if (editing) setEditing({ ...editing, error: message });
        else setNotice(message);
      } else {
        console.warn('[iris] class levels change', error);
        setNotice(t('levels.failed'));
      }
      await load();
      return false;
    } finally {
      setBusy(false);
    }
  };

  const save = () => {
    if (!editing) return;
    const nameFr = editing.nameFr.trim();
    if (!nameFr) {
      setEditing({ ...editing, error: t('levels.frenchRequired') });
      return;
    }
    const nameEn = editing.nameEn.trim();
    void run(() =>
      editing.id === 'new'
        ? teacherClient().createClassLevel({ nameFr, nameEn: nameEn || null })
        : teacherClient().updateClassLevel(editing.id, { nameFr, nameEn: nameEn || null }),
    );
  };

  const reorder = (rows: Row[]) => {
    const ids = rows.map((row) => row.level.id);
    setLevels(rows.map((row) => row.level));
    void run(() => teacherClient().reorderClassLevels(ids));
  };

  const form = editing ? (
    <View className="bg-card border-divider gap-3 rounded-card border p-4">
      <Text variant="h4">
        {t(editing.id === 'new' ? 'levels.addHeading' : 'levels.renameHeading')}
      </Text>
      <Label nativeID="level-name-fr">{t('levels.nameFr')}</Label>
      <Input
        aria-labelledby="level-name-fr"
        aria-invalid={Boolean(editing.error)}
        aria-describedby={editing.error ? 'level-error' : undefined}
        autoFocus
        maxLength={60}
        value={editing.nameFr}
        onChangeText={(nameFr) => setEditing({ ...editing, nameFr, error: null })}
        onSubmitEditing={save}
      />
      <Label nativeID="level-name-en">{t('levels.nameEn')}</Label>
      <Input
        aria-labelledby="level-name-en"
        maxLength={60}
        value={editing.nameEn}
        onChangeText={(nameEn) => setEditing({ ...editing, nameEn })}
        onSubmitEditing={save}
      />
      {editing.error ? (
        <Text nativeID="level-error" role="alert" className="text-danger text-sm">
          {editing.error}
        </Text>
      ) : null}
      <FormActions
        onSave={save}
        onCancel={() => setEditing(null)}
        saving={busy}
        saveLabel={t('levels.save')}
        cancelLabel={t('levels.cancel')}
      />
    </View>
  ) : null;

  return (
    <View className="gap-4" role="region" aria-label={t('levels.title')}>
      <PageHeader title={t('levels.title')} description={t('levels.description')} />
      {notice ? (
        <Text role="alert" className="text-danger">
          {notice}
        </Text>
      ) : null}
      {failed ? (
        <ErrorState messageKey="levels.loadFailed" onRetry={() => void load()} />
      ) : levels === null ? (
        <LoadingSkeleton count={3} shape="row" />
      ) : (
        <>
          {levels.length === 0 && !form ? (
            <EmptyState
              title={t('levels.empty')}
              actionLabel={t('levels.add')}
              onAction={() => setEditing({ id: 'new', nameFr: '', nameEn: '', error: null })}
            />
          ) : null}
          {levels.length > 0 ? (
            <ReorderList<Row>
              listLabel={t('levels.listLabel')}
              items={levels.map((level) => ({
                key: level.id,
                visible: level.status === 'active',
                level,
              }))}
              label={(row) => nameOf(row.level)}
              hideSwitch={() => true}
              onChange={reorder}
              renderActions={({ level }) => (
                <View className="flex-row flex-wrap items-center gap-2">
                  {level.status === 'retired' ? (
                    <Badge variant="outline">
                      <Text>{t('levels.retired')}</Text>
                    </Badge>
                  ) : null}
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={busy}
                    accessibilityLabel={t('levels.renameLabel', { name: nameOf(level) })}
                    onPress={() =>
                      setEditing({
                        id: level.id,
                        nameFr: level.name.fr,
                        nameEn: level.name.en ?? '',
                        error: null,
                      })
                    }
                  >
                    <Text>{t('levels.rename')}</Text>
                  </Button>
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={busy}
                    accessibilityLabel={t(
                      level.status === 'active' ? 'levels.retireLabel' : 'levels.reactivateLabel',
                      {
                        name: nameOf(level),
                      },
                    )}
                    onPress={() =>
                      void run(() =>
                        teacherClient().updateClassLevel(level.id, {
                          status: level.status === 'active' ? 'retired' : 'active',
                        }),
                      )
                    }
                  >
                    <Text>
                      {t(level.status === 'active' ? 'levels.retire' : 'levels.reactivate')}
                    </Text>
                  </Button>
                </View>
              )}
            />
          ) : null}
          {form ??
            (levels.length === 0 ? null : (
              <Button
                variant="outline"
                className="self-start"
                onPress={() => setEditing({ id: 'new', nameFr: '', nameEn: '', error: null })}
              >
                <Text>{t('levels.add')}</Text>
              </Button>
            ))}
        </>
      )}
    </View>
  );
}
