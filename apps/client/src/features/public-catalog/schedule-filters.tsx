/**
 * Schedule filters (feature 010 US4, research R5, T089): a "Filters" button showing how many of the
 * three filters are set, with one muted summary line ("Morning · Beginner · Ada") and a clear-all
 * action beside it when any is. The button opens the controls: the time-of-day single-select
 * toggle group, then level and teacher selects sharing one row (FR-015). From 768 px they sit in
 * a popover anchored to the button, below it in the phone-sheet dialog. Changes apply at once; the
 * close button and Escape give the focus back to the button. The filters live in the URL
 * (`?time=&level=&teacher=`): the component reads them from the route parameters and writes
 * changes back with `router.setParams`, so a view can be shared or reloaded. Clearing removes only
 * those three and keeps `week`, `day` and the booking parameters. They are removed with `undefined`: an
 * empty string would leave `time=` in the address.
 */
import { router, useLocalSearchParams } from 'expo-router';
import { useTranslation } from 'react-i18next';
import SlidersHorizontal from 'lucide-react-native/icons/sliders-horizontal';
import { useRef, useState } from 'react';
import { View } from 'react-native';
import type { LocalizedText as LocalizedValue, TimeOfDay } from '@iris/api-client';

import { Button } from '../../ui/button';
import { Icon } from '../../ui/icon';
import { Dialog, DialogContent, DialogFooter, DialogTitle, DialogTrigger } from '../../ui/dialog';
import { Label } from '../../ui/label';
import { Popover, PopoverClose, PopoverContent, PopoverTrigger } from '../../ui/popover';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../../ui/select';
import { useIsWide } from '../../ui/page-header';
import { Text } from '../../ui/text';
import { ToggleGroup, ToggleGroupItem } from '../../ui/toggle-group';

const TIMES: TimeOfDay[] = ['morning', 'afternoon', 'evening'];
const ALL = 'all';
const NONE = '';
/** `router.setParams` drops a parameter given `undefined`; an empty string would stay as `time=`. */
const UNSET = undefined;

type FilterParams = { time?: string; level?: string; teacher?: string };

export type ScheduleFilterLevel = { id: string; name: LocalizedValue };

export interface ScheduleFiltersProps {
  /** Class levels offered in the level select. */
  levels: ScheduleFilterLevel[];
  /** Teachers as `[teacherId, displayName]`, already sorted. */
  teachers: [string, string][];
}

function FilterSelect({
  id,
  label,
  allLabel,
  value,
  options,
  onChange,
}: {
  id: string;
  label: string;
  allLabel: string;
  value: string | undefined;
  options: { value: string; label: string }[];
  onChange: (value: string) => void;
}) {
  const choices = [{ value: NONE, label: allLabel }, ...options];
  const selected = choices.find((option) => option.value === (value ?? NONE)) ?? choices[0];
  return (
    <View className="min-w-0 flex-1 gap-1">
      <Label nativeID={`${id}-label`}>{label}</Label>
      <Select
        value={selected}
        onValueChange={(option) => onChange(option && option.value !== NONE ? option.value : NONE)}
      >
        <SelectTrigger testID={id} aria-labelledby={`${id}-label`} className="min-h-11 w-full">
          <SelectValue placeholder={allLabel} />
        </SelectTrigger>
        <SelectContent>
          {choices.map((option) => (
            <SelectItem key={option.value || ALL} value={option.value} label={option.label} />
          ))}
        </SelectContent>
      </Select>
    </View>
  );
}

export function ScheduleFilters({ levels, teachers }: ScheduleFiltersProps) {
  const { t, i18n } = useTranslation();
  const params = useLocalSearchParams<FilterParams>();
  const time = TIMES.includes(params.time as TimeOfDay) ? (params.time as TimeOfDay) : undefined;
  const level = params.level || undefined;
  const teacher = params.teacher || undefined;
  const count = (time ? 1 : 0) + (level ? 1 : 0) + (teacher ? 1 : 0);
  const wide = useIsWide();
  const [open, setOpen] = useState(false);
  const trigger = useRef<unknown>(null);
  const changeOpen = (next: boolean) => {
    setOpen(next);
    // Radix returns the focus on the web; this also covers the platforms that do not.
    if (!next) (trigger.current as { focus?: () => void } | null)?.focus?.();
  };
  const clear = () => router.setParams({ time: UNSET, level: UNSET, teacher: UNSET });
  // Level names are content in both languages; English falls back to French when missing.
  const levelLabel = (name: LocalizedValue) =>
    i18n.language === 'en' && name.en?.trim() ? name.en : name.fr;

  const timeControl = (
    <View className="gap-1">
      <Label nativeID="filter-time-label">{t('schedule.time')}</Label>
      <ToggleGroup
        type="single"
        variant="outline"
        size="lg"
        aria-labelledby="filter-time-label"
        className="w-full"
        value={time ?? ALL}
        onValueChange={(value) => {
          // A single-select group reports '' when the selected item is pressed again.
          if (!value) return;
          router.setParams({ time: value === ALL ? UNSET : value });
        }}
      >
        <ToggleGroupItem
          value={ALL}
          isFirst
          testID="filter-time-all"
          aria-label={t('schedule.all')}
        >
          <Text>{t('schedule.all')}</Text>
        </ToggleGroupItem>
        {TIMES.map((value, index) => (
          <ToggleGroupItem
            key={value}
            value={value}
            isLast={index === TIMES.length - 1}
            testID={`filter-time-${value}`}
            aria-label={t(`schedule.times.${value}`)}
          >
            <Text>{t(`schedule.times.${value}`)}</Text>
          </ToggleGroupItem>
        ))}
      </ToggleGroup>
    </View>
  );

  const selects = (
    <View className="flex-row gap-3">
      <FilterSelect
        id="filter-level"
        label={t('schedule.level')}
        allLabel={t('schedule.allLevels')}
        value={level}
        options={levels.map((option) => ({ value: option.id, label: levelLabel(option.name) }))}
        onChange={(value) => router.setParams({ level: value || UNSET })}
      />
      <FilterSelect
        id="filter-teacher"
        label={t('schedule.teacher')}
        allLabel={t('schedule.allTeachers')}
        value={teacher}
        options={teachers.map(([value, label]) => ({ value, label }))}
        onChange={(value) => router.setParams({ teacher: value || UNSET })}
      />
    </View>
  );

  const summary = [
    time ? t(`schedule.times.${time}`) : null,
    level
      ? levelLabel(levels.find((option) => option.id === level)?.name ?? { fr: level, en: null })
      : null,
    teacher ? (teachers.find(([id]) => id === teacher)?.[1] ?? teacher) : null,
  ]
    .filter(Boolean)
    .join(' · ');

  const button = (
    <Button
      ref={trigger as never}
      variant="outline"
      className="min-h-11"
      testID="schedule-filters-button"
      aria-expanded={open}
      accessibilityLabel={
        count > 0 ? t('schedule.filtersButtonCount', { count }) : t('schedule.filtersButton')
      }
    >
      <Icon as={SlidersHorizontal} className="size-4" />
      <Text numeric>
        {count > 0 ? t('schedule.filtersButtonShown', { count }) : t('schedule.filtersButton')}
      </Text>
    </Button>
  );
  const body = (
    <View className="gap-4">
      {timeControl}
      {selects}
    </View>
  );
  const closeButton = (onPress?: () => void) => (
    <Button
      variant="outline"
      className="min-h-11"
      testID="schedule-filters-close"
      onPress={onPress}
    >
      <Text>{t('schedule.filtersClose')}</Text>
    </Button>
  );

  return (
    <View
      testID="schedule-filters"
      className="flex-row flex-wrap items-center gap-x-3 gap-y-2"
      role="group"
      aria-label={t('schedule.filters')}
    >
      {wide ? (
        <Popover onOpenChange={changeOpen}>
          <PopoverTrigger asChild>{button}</PopoverTrigger>
          <PopoverContent
            testID="schedule-filters-panel"
            align="start"
            className="w-[28rem] max-w-[90vw] gap-4"
          >
            {open ? (
              <>
                {body}
                <View className="flex-row justify-end">
                  <PopoverClose asChild>{closeButton()}</PopoverClose>
                </View>
              </>
            ) : null}
          </PopoverContent>
        </Popover>
      ) : (
        <Dialog open={open} onOpenChange={changeOpen}>
          <DialogTrigger asChild>{button}</DialogTrigger>
          <DialogContent sheetOnPhone testID="schedule-filters-panel">
            <DialogTitle>{t('schedule.filters')}</DialogTitle>
            {body}
            <DialogFooter>{closeButton(() => changeOpen(false))}</DialogFooter>
          </DialogContent>
        </Dialog>
      )}
      {count > 0 ? (
        <>
          <Text testID="schedule-filters-summary" className="text-muted min-w-0 shrink text-sm">
            {summary}
          </Text>
          <Button variant="ghost" className="min-h-11" testID="filter-clear" onPress={clear}>
            <Text>{t('schedule.clear')}</Text>
          </Button>
        </>
      ) : null}
    </View>
  );
}
