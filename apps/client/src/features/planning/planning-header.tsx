/**
 * The Planning header (feature 004, US2; contracts/ui-contract.md "Planning header"): title,
 * week navigation with the range and the studio time zone, the owner's All/My classes switch
 * and teacher filter, the level filter, "show archived", the Week/List choice from 1024 px,
 * and the always-visible **Programmer un cours** button.
 */
import { shiftDate } from '@iris/api-client';
import { Link } from 'expo-router';
import ChevronLeft from 'lucide-react-native/icons/chevron-left';
import ChevronRight from 'lucide-react-native/icons/chevron-right';
import { useTranslation } from 'react-i18next';
import { View } from 'react-native';

import { formatTimeZoneName, formatWeekRange } from '../../i18n/format';
import { useLanguage } from '../../preferences/language';
import { Button } from '../../ui/button';
import { Icon } from '../../ui/icon';
import { Label } from '../../ui/label';
import { PageHeader } from '../../ui/page-header';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../../ui/select';
import { Switch } from '../../ui/switch';
import { Text } from '../../ui/text';
import { ToggleGroup, ToggleGroupItem } from '../../ui/toggle-group';
import { SearchBox } from '../admin/paged-list';
import { mondayOf, studioToday } from './date-time';
import { PLANNING_STATUSES, type PlanningFilters } from './use-planning';
import type { PlanningLayout } from './view-preference';

export interface FilterOption {
  value: string;
  label: string;
}

const ALL = '';

function FilterSelect({
  id,
  label,
  value,
  options,
  onChange,
}: {
  id: string;
  label: string;
  value: string | null;
  options: FilterOption[];
  onChange: (value: string | null) => void;
}) {
  const { t } = useTranslation();
  const all = { value: ALL, label: t('planning.filters.all') };
  const choices = [all, ...options];
  return (
    <View className="gap-1">
      <Label nativeID={id}>{label}</Label>
      <Select
        value={choices.find((option) => option.value === (value ?? ALL)) ?? all}
        onValueChange={(option) => onChange(option && option.value !== ALL ? option.value : null)}
      >
        <SelectTrigger aria-labelledby={id} className="min-w-40">
          <SelectValue placeholder={all.label} />
        </SelectTrigger>
        <SelectContent>
          {choices.map((option) => (
            <SelectItem key={option.value || 'all'} value={option.value} label={option.label} />
          ))}
        </SelectContent>
      </Select>
    </View>
  );
}

export function PlanningHeader({
  filters,
  onChange,
  isOwner,
  timeZone,
  teachers,
  levels,
  layout,
  onLayout,
  wide,
  now,
}: {
  filters: PlanningFilters;
  onChange: (changes: Partial<PlanningFilters>) => void;
  isOwner: boolean;
  timeZone: string;
  teachers: FilterOption[];
  levels: FilterOption[];
  layout: PlanningLayout;
  onLayout: (layout: PlanningLayout) => void;
  /** From 1024 px: the Week/List choice is offered. */
  wide: boolean;
  now?: Date;
}) {
  const { t } = useTranslation();
  const language = useLanguage();
  const sunday = shiftDate(filters.week, 6);
  const range = formatWeekRange(filters.week, sunday, language);
  const zone = formatTimeZoneName(`${filters.week}T12:00:00Z`, language, timeZone);
  const currentWeek = mondayOf(studioToday(timeZone, now));

  return (
    <View className="gap-4" role="banner" aria-label={t('planning.title')}>
      <PageHeader
        title={isOwner ? t('planning.title') : t('planning.mine')}
        actions={
          <>
            {isOwner ? (
              <Link href="/admin/schedule/levels" asChild>
                <Button variant="outline" accessibilityRole="link">
                  <Text>{t('planning.levelsLink')}</Text>
                </Button>
              </Link>
            ) : null}
            <Link href="/admin/schedule/new" asChild>
              <Button accessibilityRole="link">
                <Text>{t('planning.schedule')}</Text>
              </Button>
            </Link>
          </>
        }
      />

      <View className="flex-row flex-wrap items-center gap-2">
        <Button
          variant="outline"
          size="icon"
          accessibilityLabel={t('planning.header.previous')}
          onPress={() => onChange({ week: shiftDate(filters.week, -7) })}
        >
          <Icon as={ChevronLeft} className="size-4" />
        </Button>
        <Button
          variant="outline"
          disabled={filters.week === currentWeek}
          onPress={() => onChange({ week: currentWeek })}
        >
          <Text>{t('planning.header.today')}</Text>
        </Button>
        <Button
          variant="outline"
          size="icon"
          accessibilityLabel={t('planning.header.next')}
          onPress={() => onChange({ week: shiftDate(filters.week, 7) })}
        >
          <Icon as={ChevronRight} className="size-4" />
        </Button>
        <Text
          className="font-sans-semibold"
          testID="week-range"
          accessibilityLabel={t('planning.header.range', { range })}
          accessibilityLiveRegion="polite"
        >
          {range}
        </Text>
        <Text className="text-muted text-sm">{t('planning.header.timeZone', { name: zone })}</Text>
      </View>

      <View className="flex-row flex-wrap items-end gap-4">
        {isOwner ? (
          <View className="gap-1">
            <Label nativeID="planning-scope">{t('planning.scope.label')}</Label>
            <ToggleGroup
              type="single"
              variant="outline"
              aria-labelledby="planning-scope"
              value={filters.scope}
              onValueChange={(scope) =>
                scope && onChange({ scope: scope as PlanningFilters['scope'] })
              }
            >
              <ToggleGroupItem value="all" isFirst aria-label={t('planning.scope.all')}>
                <Text>{t('planning.scope.all')}</Text>
              </ToggleGroupItem>
              <ToggleGroupItem value="mine" isLast aria-label={t('planning.scope.mine')}>
                <Text>{t('planning.scope.mine')}</Text>
              </ToggleGroupItem>
            </ToggleGroup>
          </View>
        ) : null}
        {isOwner && filters.scope === 'all' ? (
          <FilterSelect
            id="planning-teacher"
            label={t('planning.filters.teacher')}
            value={filters.teacher}
            options={teachers}
            onChange={(teacher) => onChange({ teacher })}
          />
        ) : null}
        <FilterSelect
          id="planning-level"
          label={t('planning.filters.level')}
          value={filters.level}
          options={levels}
          onChange={(level) => onChange({ level })}
        />
        <FilterSelect
          id="planning-status"
          label={t('admin.list.status.label')}
          value={filters.status}
          options={PLANNING_STATUSES.map((status) => ({
            value: status,
            label: t(`admin.list.status.${status}`),
          }))}
          onChange={(status) => onChange({ status: status as PlanningFilters['status'] })}
        />
        <SearchBox
          id="planning-search"
          label={t('planning.filters.search')}
          initialValue={filters.q ?? ''}
          onSearch={(q) => onChange({ q: q ?? null })}
        />
        <View className="flex-row items-center gap-2 pb-2">
          <Switch
            nativeID="planning-archived"
            aria-labelledby="planning-archived-label"
            checked={filters.archived}
            onCheckedChange={(archived) => onChange({ archived })}
          />
          <Label
            nativeID="planning-archived-label"
            onPress={() => onChange({ archived: !filters.archived })}
          >
            {t('planning.filters.archived')}
          </Label>
        </View>
        {wide ? (
          <View className="gap-1">
            <Label nativeID="planning-layout">{t('planning.layout.label')}</Label>
            <ToggleGroup
              type="single"
              variant="outline"
              aria-labelledby="planning-layout"
              value={layout}
              onValueChange={(value) => value && onLayout(value as PlanningLayout)}
            >
              <ToggleGroupItem value="week" isFirst aria-label={t('planning.layout.week')}>
                <Text>{t('planning.layout.week')}</Text>
              </ToggleGroupItem>
              <ToggleGroupItem value="list" isLast aria-label={t('planning.layout.list')}>
                <Text>{t('planning.layout.list')}</Text>
              </ToggleGroupItem>
            </ToggleGroup>
          </View>
        ) : null}
      </View>
    </View>
  );
}
