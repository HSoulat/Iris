/**
 * The guided scheduling form (feature 004, US1; contracts/ui-contract.md "Scheduling form"
 * items 1, 2, 4, 5 and 6). Dates and times are picked, never typed as raw strings: date,
 * start in 5-minute steps, duration presets with the computed end, then teacher, level,
 * location, capacity and price. Validation runs on blur and on submit, each message sits
 * under its field, and focus moves to the first invalid one. Conflicts are checked 400 ms
 * after the schedule changes and shown as a warning; they never block (FR-017).
 *
 * US4 (item 3): when creating, "Répéter chaque semaine" turns the class into a weekly series
 * of 2–52 classes. The server previews the dates (debounced) with per-date problems and
 * conflicts, and the series is created with one idempotency key per open form. With
 * `duplicate`, a retired level or inactive location copied from another class is replaced
 * once the option lists load, with a note (FR-019).
 */
import {
  ApiError,
  newIdempotencyKey,
  type AdminClass,
  type ClassInput,
  type ClassLevel,
  type ClassSeriesPreview,
  type Conflict,
  type Location,
  type TeacherAccount,
} from '@iris/api-client';
import TriangleAlert from 'lucide-react-native/icons/triangle-alert';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { View, type TextInput } from 'react-native';

import { useContentLanguages } from '../../i18n/content-languages';
import { formatShortDate, formatTime, formatTimeZoneName } from '../../i18n/format';
import { useLanguage } from '../../preferences/language';
import { useUnsavedChangesGuard } from '../admin/form';
import { publicCatalogClient } from '../public-catalog/use-catalog-resource';
import { teacherClient } from '../teacher/api';
import { Button } from '../../ui/button';
import { Icon } from '../../ui/icon';
import { Input } from '../../ui/input';
import { Label } from '../../ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../../ui/select';
import { Switch } from '../../ui/switch';
import { Text } from '../../ui/text';
import { Textarea } from '../../ui/textarea';
import { ToggleGroup, ToggleGroupItem } from '../../ui/toggle-group';
import { cn } from '../../ui/utils';
import {
  duplicateFallbacks,
  durationMinutes,
  firstInvalid,
  initialValues,
  toClassInput,
  toSeriesInput,
  validate,
  type ClassFormValues,
  type FormErrors,
  type FormField,
} from './class-form-model';
import { DatePicker } from './date-picker';
import { addMinutes, classInstants, DURATION_PRESETS, studioToday } from './date-time';
import { problemKey, problemMessage } from './problem-messages';
import { TimePicker, wallTimeLabel } from './time-picker';

export const CONFLICT_DEBOUNCE_MS = 400;

export interface FormUser {
  id: string;
  displayName: string;
  role: 'owner' | 'professor';
}

interface Options {
  levels: ClassLevel[];
  locations: Location[];
  teachers: Array<{ id: string; name: string }>;
}

async function loadOptions(user: FormUser, signal: AbortSignal): Promise<Options> {
  const client = teacherClient();
  const catalog = publicCatalogClient();
  const [levels, locations, teachers] = await Promise.all([
    catalog ? catalog.listClassLevels(signal) : Promise.resolve({ items: [] as ClassLevel[] }),
    client.listLocations(signal),
    user.role === 'owner'
      ? client.listTeacherAccounts(signal)
      : Promise.resolve({ items: [] as TeacherAccount[] }),
  ]);
  const active = teachers.items
    .filter((teacher) => teacher.status === 'active')
    .map((teacher) => ({ id: teacher.id, name: teacher.displayName }));
  return {
    levels: levels.items.filter((level) => level.status === 'active'),
    locations: locations.items.filter((location) => location.status === 'active'),
    teachers: active.some((teacher) => teacher.id === user.id)
      ? active
      : [{ id: user.id, name: user.displayName }, ...active],
  };
}

const ids = {
  title: 'class-form-title',
  titleEn: 'class-form-title-en',
  description: 'class-form-description',
  descriptionEn: 'class-form-description-en',
  date: 'class-form-date',
  startsAt: 'class-form-start',
  duration: 'class-form-duration',
  repeat: 'class-form-repeat',
  count: 'class-form-count',
  teacherId: 'class-form-teacher',
  levelId: 'class-form-level',
  locationId: 'class-form-location',
  capacity: 'class-form-capacity',
  priceMinor: 'class-form-price',
};
const errorId = (field: FormField) => `${ids[field]}-error`;

function FieldError({ field, message }: { field: FormField; message?: string }) {
  if (!message) return null;
  return (
    <Text nativeID={errorId(field)} className="text-danger text-sm">
      {message}
    </Text>
  );
}

export function ClassForm({
  user,
  timeZone,
  currency,
  prefill,
  initial,
  onCreated,
  onSeriesCreated,
  duplicate,
  onSubmit,
  submitLabel,
  excludeClassId,
  onCancel,
  now,
}: {
  user: FormUser;
  timeZone: string;
  currency: string;
  prefill?: { date?: string; time?: string };
  /** Values to start from (editing or duplicating); otherwise empty with `prefill`. */
  initial?: ClassFormValues;
  onCreated?: (created: AdminClass) => void;
  /** After a weekly series was created, with its classes in order. */
  onSeriesCreated?: (classes: AdminClass[]) => void;
  /** `initial` was copied from another class: replace a retired level or inactive location. */
  duplicate?: boolean;
  /** Replaces `createClass`, for editing; a thrown problem is shown like a create error. */
  onSubmit?: (input: ClassInput) => Promise<void>;
  submitLabel?: string;
  /** The class being edited, so it does not conflict with itself. */
  excludeClassId?: string;
  onCancel?: () => void;
  /** For tests: the current instant. */
  now?: Date;
}) {
  const { t } = useTranslation();
  // Feature 007 (FR-056): French fields only while English is off; stored English stays in the values.
  const showEnglish = useContentLanguages().includes('en');
  const language = useLanguage();
  const [values, setValues] = useState<ClassFormValues>(
    () => initial ?? initialValues(user.id, prefill),
  );
  const [errors, setErrors] = useState<FormErrors>({});
  const [touched, setTouched] = useState<Partial<Record<FormField, boolean>>>({});
  const [options, setOptions] = useState<Options | null>(null);
  const [optionsFailed, setOptionsFailed] = useState(false);
  const [optionsGeneration, setOptionsGeneration] = useState(0);
  const [conflicts, setConflicts] = useState<Conflict[]>([]);
  const [banner, setBanner] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [preview, setPreview] = useState<ClassSeriesPreview | null>(null);
  const [notes, setNotes] = useState<string[]>([]);
  // One key per open form, so a retried series submission never creates it twice.
  const [seriesKey] = useState(newIdempotencyKey);
  const canRepeat = !onSubmit;
  // Leaving with edits warns first (FR-027); a save lifts the warning for its own navigation.
  const baseline = useRef(JSON.stringify(values));
  const { release } = useUnsavedChangesGuard(JSON.stringify(values) !== baseline.current);
  const refs = useRef<Partial<Record<FormField, TextInput | null>>>({});
  const today = studioToday(timeZone, now);
  const context = useMemo(
    () => ({
      timeZone,
      currency,
      now,
      keepStart: onSubmit && initial ? { date: initial.date, time: initial.time } : undefined,
    }),
    [timeZone, currency, now, onSubmit, initial],
  );

  useEffect(() => {
    const controller = new AbortController();
    setOptionsFailed(false);
    loadOptions(user, controller.signal).then(
      (loaded) => {
        if (controller.signal.aborted) return;
        setOptions(loaded);
        if (duplicate) {
          setValues((current) => {
            const fallback = duplicateFallbacks(current, {
              levelIds: loaded.levels.map((level) => level.id),
              locationIds: loaded.locations.map((location) => location.id),
            });
            setNotes(fallback.notes);
            return fallback.values;
          });
        }
      },
      (error: unknown) => {
        if (controller.signal.aborted) return;
        console.warn('[iris] planning form options', error);
        setOptionsFailed(true);
      },
    );
    return () => controller.abort();
  }, [user, optionsGeneration, duplicate]);

  const update = (changes: Partial<ClassFormValues>) =>
    setValues((current) => ({ ...current, ...changes }));

  // Re-validate touched fields so a fixed value clears its message at once.
  const blur = (field: FormField) => {
    setTouched((current) => ({ ...current, [field]: true }));
  };
  useEffect(() => {
    const all = validate(values, context);
    setErrors((current) => {
      const next: FormErrors = {};
      for (const field of Object.keys(touched) as FormField[]) {
        if (all[field]) next[field] = all[field];
      }
      // Keep server messages for fields the user has not touched since.
      for (const [field, message] of Object.entries(current) as Array<[FormField, string]>) {
        if (!touched[field] && message && !message.startsWith('planning.validation'))
          next[field] = message;
      }
      return next;
    });
  }, [values, touched, context]);

  // Conflict warnings, debounced (FR-017): never blocking, never an error.
  const minutes = durationMinutes(values);
  const repeating = canRepeat && values.repeat;
  useEffect(() => {
    if (repeating || !values.date || !values.time || !minutes) {
      setConflicts([]);
      return;
    }
    const instants = classInstants(values.date, values.time, minutes, timeZone);
    if (!instants) {
      setConflicts([]);
      return;
    }
    const controller = new AbortController();
    const timer = setTimeout(() => {
      teacherClient()
        .checkConflicts(
          {
            intervals: [
              { startsAt: instants.startsAt.toISOString(), endsAt: instants.endsAt.toISOString() },
            ],
            teacherId: values.teacherId,
            locationId: values.locationId,
            ...(excludeClassId ? { excludeClassIds: [excludeClassId] } : {}),
          },
          controller.signal,
        )
        .then(
          (result) => !controller.signal.aborted && setConflicts(result.items[0]?.conflicts ?? []),
          () => !controller.signal.aborted && setConflicts([]),
        );
    }, CONFLICT_DEBOUNCE_MS);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [
    repeating,
    values.date,
    values.time,
    minutes,
    values.teacherId,
    values.locationId,
    timeZone,
    excludeClassId,
  ]);

  // Series dates, problems and conflicts from the server, debounced like the conflict check.
  const seriesInput = repeating ? toSeriesInput(values, { currency }) : null;
  const seriesQuery = seriesInput ? JSON.stringify(seriesInput) : null;
  useEffect(() => {
    if (!seriesQuery) {
      setPreview(null);
      return;
    }
    const controller = new AbortController();
    const timer = setTimeout(() => {
      teacherClient()
        .previewSeries(JSON.parse(seriesQuery), controller.signal)
        .then(
          (result) => !controller.signal.aborted && setPreview(result),
          () => !controller.signal.aborted && setPreview(null),
        );
    }, CONFLICT_DEBOUNCE_MS);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [seriesQuery]);

  const message = (field: FormField) => (errors[field] ? t(errors[field]) : undefined);
  const describedBy = (field: FormField) => (errors[field] ? errorId(field) : undefined);

  const submit = async () => {
    setBanner(null);
    const found = validate(values, context);
    setErrors(found);
    setTouched(Object.fromEntries(Object.keys(found).map((field) => [field, true])));
    const first = firstInvalid(found);
    if (first) {
      refs.current[first]?.focus();
      return;
    }
    setSaving(true);
    try {
      const input = toClassInput(values, context);
      release();
      const series = repeating ? toSeriesInput(values, context) : null;
      if (onSubmit) {
        await onSubmit(input);
      } else if (series) {
        onSeriesCreated?.((await teacherClient().createSeries(series, seriesKey)).classes);
      } else {
        onCreated?.((await teacherClient().createClass(input)) as AdminClass);
      }
    } catch (error: unknown) {
      const problem = problemMessage(error, t);
      const field = problem.field === 'endsAt' ? 'duration' : (problem.field as FormField | null);
      if (field && field in ids) {
        setTouched((current) => ({ ...current, [field]: false }));
        setErrors((current) => ({
          ...current,
          [field]: problemKey(error instanceof ApiError ? error.code : undefined),
        }));
        refs.current[field]?.focus();
      } else {
        console.warn('[iris] schedule class', error);
        setBanner(problem.field ? problem.message : t('planning.form.failed'));
      }
    } finally {
      setSaving(false);
    }
  };

  const end = values.time && minutes ? addMinutes(values.time, minutes) : null;
  const zoneName = formatTimeZoneName(
    values.date ? `${values.date}T12:00:00Z` : new Date(),
    language,
    timeZone,
  );
  const levelOptions = (options?.levels ?? []).map((level) => ({
    value: level.id,
    label: language === 'en' && level.name.en ? level.name.en : level.name.fr,
  }));
  const locationOptions = [
    { value: '', label: t('planning.form.noLocation') },
    ...(options?.locations ?? []).map((location) => ({ value: location.id, label: location.name })),
  ];
  const teacherOptions = (options?.teachers ?? []).map((teacher) => ({
    value: teacher.id,
    label: teacher.name,
  }));
  const selectedTeacher = teacherOptions.find((option) => option.value === values.teacherId);
  const selectedLevel = levelOptions.find((option) => option.value === values.levelId);
  const selectedLocation = locationOptions.find(
    (option) => option.value === (values.locationId ?? ''),
  );
  const presets: string[] = [...DURATION_PRESETS.map(String), 'other'];
  const fmt = (instant: string) => formatTime(instant, language, timeZone);
  const conflictText = (conflict: Conflict) =>
    conflict.classId && conflict.title
      ? t('planning.conflicts.own', {
          title: language === 'en' && conflict.title.en ? conflict.title.en : conflict.title.fr,
          teacher: conflict.teacherName ?? '',
          start: fmt(conflict.startsAt),
          end: fmt(conflict.endsAt),
          place: conflict.locationName ? `, ${conflict.locationName}` : '',
        })
      : t('planning.conflicts.hidden', {
          location: conflict.locationName ?? '',
          start: fmt(conflict.startsAt),
          end: fmt(conflict.endsAt),
        });
  const seriesConflicts = (preview?.items ?? []).flatMap((item) =>
    item.conflicts.map((conflict) => ({
      date: formatShortDate(item.startsAt, language, timeZone),
      conflict,
    })),
  );

  return (
    <View className="gap-5" role="form" aria-label={t('planning.form.heading')}>
      {optionsFailed ? (
        <View
          className="bg-card border-danger flex-row items-center gap-3 rounded-card border-l-4 p-4"
          role="alert"
        >
          <Text className="flex-1">{t('planning.form.loadFailed')}</Text>
          <Button
            variant="outline"
            size="sm"
            onPress={() => setOptionsGeneration((value) => value + 1)}
          >
            <Text>{t('common.retry')}</Text>
          </Button>
        </View>
      ) : null}

      {notes.length > 0 ? (
        <View
          testID="duplicate-notes"
          className="bg-card border-primary gap-1 rounded-card border-l-4 p-4"
          role="status"
        >
          {notes.map((note) => (
            <Text key={note}>{t(note)}</Text>
          ))}
        </View>
      ) : null}

      <View className="gap-2 md:flex-row md:gap-4">
        <View className="gap-2 md:flex-1">
          <Label nativeID={ids.title}>
            {t('planning.form.title')} <Text className="text-danger">*</Text>
          </Label>
          <Input
            ref={(input) => {
              refs.current.title = input;
            }}
            aria-labelledby={ids.title}
            aria-describedby={describedBy('title')}
            aria-invalid={Boolean(errors.title)}
            aria-required
            maxLength={200}
            value={values.title}
            onChangeText={(title) => update({ title })}
            onBlur={() => blur('title')}
          />
          <FieldError field="title" message={message('title')} />
        </View>
        {showEnglish ? (
          <View className="gap-2 md:flex-1">
            <Label nativeID={ids.titleEn}>{t('planning.form.titleEn')}</Label>
            <Input
              aria-labelledby={ids.titleEn}
              maxLength={200}
              value={values.titleEn}
              onChangeText={(titleEn) => update({ titleEn })}
            />
          </View>
        ) : null}
      </View>
      <View className="gap-2 md:flex-row md:gap-4">
        <View className="gap-2 md:flex-1">
          <Label nativeID={ids.description}>{t('planning.form.description')}</Label>
          <Textarea
            aria-labelledby={ids.description}
            maxLength={5000}
            value={values.description}
            onChangeText={(description) => update({ description })}
          />
        </View>
        {showEnglish ? (
          <View className="gap-2 md:flex-1">
            <Label nativeID={ids.descriptionEn}>{t('planning.form.descriptionEn')}</Label>
            <Textarea
              aria-labelledby={ids.descriptionEn}
              maxLength={5000}
              value={values.descriptionEn}
              onChangeText={(descriptionEn) => update({ descriptionEn })}
            />
          </View>
        ) : null}
      </View>

      <View className="gap-4 md:flex-row">
        <View className="gap-2 md:flex-1">
          <Label nativeID={ids.date}>
            {t('planning.form.date')} <Text className="text-danger">*</Text>
          </Label>
          <DatePicker
            value={values.date}
            onChange={(date) => update({ date })}
            onBlur={() => blur('date')}
            today={today}
            minDate={today}
            labelId={ids.date}
            describedBy={describedBy('date')}
            invalid={Boolean(errors.date)}
            inputRef={(input) => {
              refs.current.date = input;
            }}
          />
          <FieldError field="date" message={message('date')} />
        </View>
        <View className="gap-2 md:flex-1">
          <Label nativeID={ids.startsAt}>
            {t('planning.form.start')} <Text className="text-danger">*</Text>
          </Label>
          <TimePicker
            value={values.time}
            onChange={(time) => update({ time })}
            onBlur={() => blur('startsAt')}
            labelId={ids.startsAt}
            describedBy={describedBy('startsAt')}
            invalid={Boolean(errors.startsAt)}
            inputRef={(input) => {
              refs.current.startsAt = input;
            }}
          />
          <FieldError field="startsAt" message={message('startsAt')} />
        </View>
      </View>

      <View className="gap-2">
        <Label nativeID={ids.duration}>{t('planning.form.duration')}</Label>
        <ToggleGroup
          type="single"
          variant="outline"
          aria-labelledby={ids.duration}
          className="flex-wrap"
          value={String(values.duration)}
          onValueChange={(choice) => {
            if (!choice) return;
            update({ duration: choice === 'other' ? 'other' : Number(choice) });
            blur('duration');
          }}
        >
          {presets.map((preset, index) => (
            <ToggleGroupItem
              key={preset}
              value={preset}
              isFirst={index === 0}
              isLast={index === presets.length - 1}
              aria-label={
                preset === 'other'
                  ? t('planning.form.other')
                  : t('planning.form.minutes', { count: Number(preset) })
              }
            >
              <Text>
                {preset === 'other'
                  ? t('planning.form.other')
                  : t('planning.form.minutes', { count: Number(preset) })}
              </Text>
            </ToggleGroupItem>
          ))}
        </ToggleGroup>
        {values.duration === 'other' ? (
          <Input
            ref={(input) => {
              refs.current.duration = input;
            }}
            accessibilityLabel={t('planning.form.otherMinutes')}
            aria-describedby={describedBy('duration')}
            aria-invalid={Boolean(errors.duration)}
            inputMode="numeric"
            className="w-40"
            value={values.otherMinutes}
            onChangeText={(otherMinutes) => update({ otherMinutes })}
            onBlur={() => blur('duration')}
          />
        ) : null}
        <FieldError field="duration" message={message('duration')} />
        {end ? (
          <Text className="text-ink" accessibilityLiveRegion="polite">
            {t(end.dayOffset > 0 ? 'planning.form.endNextDay' : 'planning.form.end', {
              time: wallTimeLabel(end.time, language),
            })}
          </Text>
        ) : null}
        <Text className="text-muted text-sm">
          {t('planning.form.timeZone', { name: zoneName, zone: timeZone })}
        </Text>
      </View>

      {canRepeat ? (
        <View className="gap-3">
          <View className="flex-row items-center gap-2">
            <Switch
              nativeID={`${ids.repeat}-switch`}
              aria-labelledby={ids.repeat}
              checked={values.repeat}
              onCheckedChange={(repeat) => update({ repeat })}
            />
            <Label nativeID={ids.repeat} onPress={() => update({ repeat: !values.repeat })}>
              {t('planning.form.repeat')}
            </Label>
          </View>
          {values.repeat ? (
            <>
              <View className="gap-2">
                <Label nativeID={ids.count}>{t('planning.form.count')}</Label>
                <Input
                  ref={(input) => {
                    refs.current.count = input;
                  }}
                  aria-labelledby={ids.count}
                  aria-describedby={describedBy('count')}
                  aria-invalid={Boolean(errors.count)}
                  inputMode="numeric"
                  className="w-32"
                  value={values.count}
                  onChangeText={(count) => update({ count })}
                  onBlur={() => blur('count')}
                />
                <FieldError field="count" message={message('count')} />
              </View>
              {preview ? (
                <View className="gap-1" testID="series-dates" accessibilityLiveRegion="polite">
                  <Text className="font-sans-semibold">
                    {t('planning.form.seriesDates', { count: preview.items.length })}
                  </Text>
                  <View role="list" className="gap-1">
                    {preview.items.map((item) => (
                      <View
                        role="listitem"
                        key={item.position}
                        className="flex-row flex-wrap gap-x-2"
                      >
                        <Text>
                          {t('planning.form.seriesDate', {
                            position: item.position,
                            date: formatShortDate(item.startsAt, language, timeZone),
                            time: fmt(item.startsAt),
                          })}
                        </Text>
                        {item.problems.map((code) => (
                          <Text key={code} className="text-danger">
                            {t(problemKey(code))}
                          </Text>
                        ))}
                        {item.conflicts.length > 0 ? (
                          <Text className="text-warning">
                            {t('planning.form.seriesConflict', { count: item.conflicts.length })}
                          </Text>
                        ) : null}
                      </View>
                    ))}
                  </View>
                </View>
              ) : null}
            </>
          ) : null}
        </View>
      ) : null}

      <View className="gap-2">
        <Label nativeID={ids.teacherId}>{t('planning.form.teacher')}</Label>
        {user.role === 'owner' ? (
          <Select
            value={selectedTeacher}
            onValueChange={(option) => option && update({ teacherId: option.value })}
          >
            <SelectTrigger
              aria-labelledby={ids.teacherId}
              className="w-full"
              testID="teacher-select"
            >
              <SelectValue placeholder={user.displayName} />
            </SelectTrigger>
            <SelectContent>
              {teacherOptions.map((option) => (
                <SelectItem key={option.value} value={option.value} label={option.label} />
              ))}
            </SelectContent>
          </Select>
        ) : (
          <Text aria-labelledby={ids.teacherId} testID="teacher-readonly">
            {user.displayName}
          </Text>
        )}
        <FieldError field="teacherId" message={message('teacherId')} />
      </View>

      <View className="gap-4 md:flex-row">
        <View className="gap-2 md:flex-1">
          <Label nativeID={ids.levelId}>{t('planning.form.level')}</Label>
          <Select
            value={selectedLevel}
            onValueChange={(option) => option && update({ levelId: option.value })}
          >
            <SelectTrigger aria-labelledby={ids.levelId} className="w-full">
              <SelectValue placeholder={t('planning.form.level')} />
            </SelectTrigger>
            <SelectContent>
              {levelOptions.map((option) => (
                <SelectItem key={option.value} value={option.value} label={option.label} />
              ))}
            </SelectContent>
          </Select>
          <FieldError field="levelId" message={message('levelId')} />
        </View>
        <View className="gap-2 md:flex-1">
          <Label nativeID={ids.locationId}>{t('planning.form.location')}</Label>
          <Select
            value={selectedLocation}
            onValueChange={(option) => option && update({ locationId: option.value || null })}
          >
            <SelectTrigger aria-labelledby={ids.locationId} className="w-full">
              <SelectValue placeholder={t('planning.form.noLocation')} />
            </SelectTrigger>
            <SelectContent>
              {locationOptions.map((option) => (
                <SelectItem
                  key={option.value || 'none'}
                  value={option.value}
                  label={option.label}
                />
              ))}
            </SelectContent>
          </Select>
          <FieldError field="locationId" message={message('locationId')} />
        </View>
      </View>

      <View className="gap-4 md:flex-row">
        <View className="gap-2 md:flex-1">
          <Label nativeID={ids.capacity}>
            {t('planning.form.capacity')} <Text className="text-danger">*</Text>
          </Label>
          <Input
            ref={(input) => {
              refs.current.capacity = input;
            }}
            aria-labelledby={ids.capacity}
            aria-describedby={describedBy('capacity')}
            aria-invalid={Boolean(errors.capacity)}
            aria-required
            inputMode="numeric"
            value={values.capacity}
            onChangeText={(capacity) => update({ capacity })}
            onBlur={() => blur('capacity')}
          />
          <FieldError field="capacity" message={message('capacity')} />
        </View>
        <View className="gap-2 md:flex-1">
          <Label nativeID={ids.priceMinor}>{t('planning.form.price', { currency })}</Label>
          <Input
            ref={(input) => {
              refs.current.priceMinor = input;
            }}
            aria-labelledby={ids.priceMinor}
            aria-describedby={describedBy('priceMinor')}
            aria-invalid={Boolean(errors.priceMinor)}
            inputMode="decimal"
            value={values.price}
            onChangeText={(price) => update({ price })}
            onBlur={() => blur('priceMinor')}
          />
          {!errors.priceMinor && /^0*([.,]0*)?$/.test(values.price.trim()) ? (
            <Text className="text-muted text-sm">{t('planning.form.free')}</Text>
          ) : null}
          <FieldError field="priceMinor" message={message('priceMinor')} />
        </View>
      </View>

      {(repeating ? seriesConflicts.length : conflicts.length) > 0 ? (
        <View
          testID="conflict-callout"
          className="bg-card border-warning gap-2 rounded-card border-l-4 p-4"
          role="status"
          accessibilityLiveRegion="polite"
        >
          <View className="flex-row items-center gap-2">
            <Icon as={TriangleAlert} className="text-warning size-4" />
            <Text className="font-sans-semibold">{t('planning.conflicts.title')}</Text>
          </View>
          {repeating
            ? seriesConflicts.map(({ date, conflict }) => (
                <Text key={`${date}-${conflict.classId ?? 'hidden'}-${conflict.startsAt}`}>
                  {t('planning.conflicts.onDate', { date, text: conflictText(conflict) })}
                </Text>
              ))
            : conflicts.map((conflict) => (
                <Text key={`${conflict.classId ?? 'hidden'}-${conflict.startsAt}`}>
                  {conflictText(conflict)}
                </Text>
              ))}
          <Text className="text-muted text-sm">{t('planning.conflicts.note')}</Text>
        </View>
      ) : null}

      {banner ? (
        <View
          className="bg-card border-danger flex-row items-center gap-3 rounded-card border-l-4 p-4"
          role="alert"
        >
          <Text className="flex-1">{banner}</Text>
          <Button variant="outline" size="sm" onPress={submit} disabled={saving}>
            <Text>{t('common.retry')}</Text>
          </Button>
        </View>
      ) : null}

      <View className="flex-row flex-wrap justify-end gap-3">
        {onCancel ? (
          <Button variant="outline" onPress={onCancel}>
            <Text>{t('planning.form.cancel')}</Text>
          </Button>
        ) : null}
        <Button onPress={submit} disabled={saving} className={cn(saving && 'opacity-70')}>
          <Text>
            {saving ? t('planning.form.saving') : (submitLabel ?? t('planning.form.submit'))}
          </Text>
        </Button>
      </View>
    </View>
  );
}
