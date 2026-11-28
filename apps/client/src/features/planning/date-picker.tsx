/**
 * Date picker for the scheduling form (feature 004, research §1, FR-015): a typed field
 * (dd/mm/yyyy) next to a calendar button opening a Monday-first month grid. Dates are studio
 * calendar dates; days before `minDate` are disabled. Every control has a translated name.
 */
import CalendarDays from 'lucide-react-native/icons/calendar-days';
import ChevronLeft from 'lucide-react-native/icons/chevron-left';
import ChevronRight from 'lucide-react-native/icons/chevron-right';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Pressable, View, type TextInput } from 'react-native';

import { formatDate, type Language } from '../../i18n/format';
import { useLanguage } from '../../preferences/language';
import { Button } from '../../ui/button';
import { Icon } from '../../ui/icon';
import { Input } from '../../ui/input';
import { Popover, PopoverContent, PopoverTrigger } from '../../ui/popover';
import { Text } from '../../ui/text';
import { cn } from '../../ui/utils';
import { formatTypedDate, monthGrid, parseTypedDate } from './date-time';

const LOCALES: Record<Language, string> = { fr: 'fr-FR', en: 'en-GB' };
// A known Monday; its week gives the weekday headers in the interface language.
const A_MONDAY = Date.UTC(2026, 9, 12);

function weekdayNames(language: Language): string[] {
  const format = new Intl.DateTimeFormat(LOCALES[language], { weekday: 'short', timeZone: 'UTC' });
  return Array.from({ length: 7 }, (_, day) => format.format(new Date(A_MONDAY + day * 86_400_000)));
}

function monthTitle(year: number, month: number, language: Language): string {
  return new Intl.DateTimeFormat(LOCALES[language], { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(
    new Date(Date.UTC(year, month - 1, 15)),
  );
}

/** The month grid alone; the picker shows it in a popover. */
export function MonthGrid({
  value,
  today,
  minDate,
  onSelect,
}: {
  value: string | null;
  today: string;
  minDate?: string;
  onSelect: (date: string) => void;
}) {
  const { t } = useTranslation();
  const language = useLanguage();
  const start = value ?? today;
  const [shown, setShown] = useState({ year: Number(start.slice(0, 4)), month: Number(start.slice(5, 7)) });
  const move = (delta: number) => {
    const index = shown.year * 12 + (shown.month - 1) + delta;
    setShown({ year: Math.floor(index / 12), month: (index % 12) + 1 });
  };
  const days = monthGrid(shown.year, shown.month);
  const weeks = Array.from({ length: days.length / 7 }, (_, week) => days.slice(week * 7, week * 7 + 7));
  const names = weekdayNames(language);

  return (
    <View className="gap-2">
      <View className="flex-row items-center justify-between">
        <Button variant="ghost" size="icon" onPress={() => move(-1)} accessibilityLabel={t('planning.picker.previousMonth')}>
          <Icon as={ChevronLeft} className="size-4" />
        </Button>
        <Text className="font-sans-semibold capitalize" accessibilityLiveRegion="polite">
          {monthTitle(shown.year, shown.month, language)}
        </Text>
        <Button variant="ghost" size="icon" onPress={() => move(1)} accessibilityLabel={t('planning.picker.nextMonth')}>
          <Icon as={ChevronRight} className="size-4" />
        </Button>
      </View>
      <View className="flex-row" importantForAccessibility="no-hide-descendants" aria-hidden>
        {names.map((name) => (
          <Text key={name} className="text-muted flex-1 text-center text-xs">
            {name}
          </Text>
        ))}
      </View>
      {weeks.map((week) => (
        <View key={week[0].date} className="flex-row">
          {week.map((day) => {
            const disabled = minDate !== undefined && day.date < minDate;
            const selected = day.date === value;
            return (
              <Pressable
                key={day.date}
                testID={`day-${day.date}`}
                accessibilityRole="button"
                accessibilityLabel={formatDate(`${day.date}T12:00:00Z`, language, 'UTC')}
                accessibilityState={{ disabled, selected }}
                disabled={disabled}
                onPress={() => onSelect(day.date)}
                className={cn(
                  'h-9 flex-1 items-center justify-center rounded-md',
                  selected && 'bg-primary',
                  !selected && day.date === today && 'border-primary border',
                  disabled && 'opacity-40',
                )}
              >
                <Text className={cn(selected ? 'text-on-primary' : day.inMonth ? 'text-ink' : 'text-muted')}>
                  {Number(day.date.slice(8))}
                </Text>
              </Pressable>
            );
          })}
        </View>
      ))}
      <Button variant="outline" size="sm" onPress={() => onSelect(today)} disabled={minDate !== undefined && today < minDate}>
        <Text>{t('planning.picker.today')}</Text>
      </Button>
    </View>
  );
}

/**
 * A date field: typing "14/10/2026" or choosing in the calendar both give "2026-10-14".
 * `labelId` is the `nativeID` of the visible label; `describedBy` links the error message.
 */
export function DatePicker({
  value,
  onChange,
  onBlur,
  today,
  minDate,
  labelId,
  describedBy,
  invalid,
  inputRef,
}: {
  value: string | null;
  onChange: (date: string | null) => void;
  onBlur?: () => void;
  today: string;
  minDate?: string;
  labelId: string;
  describedBy?: string;
  invalid?: boolean;
  /** Receives the typed field, so the form can focus it. */
  inputRef?: (input: TextInput | null) => void;
}) {
  const { t } = useTranslation();
  const [text, setText] = useState(value ? formatTypedDate(value) : '');
  const [unreadable, setUnreadable] = useState(false);
  const [open, setOpen] = useState(false);

  useEffect(() => {
    setText(value ? formatTypedDate(value) : '');
    setUnreadable(false);
  }, [value]);

  const commit = () => {
    if (!text.trim()) {
      onChange(null);
    } else {
      const parsed = parseTypedDate(text);
      setUnreadable(parsed === null);
      if (parsed) onChange(parsed);
    }
    onBlur?.();
  };

  return (
    <View className="gap-1">
      <View className="flex-row gap-2">
        <Input
          ref={inputRef}
          aria-labelledby={labelId}
          aria-describedby={describedBy}
          aria-invalid={invalid || unreadable}
          accessibilityHint={t('planning.picker.typedDate')}
          placeholder={t('planning.picker.typedDate')}
          inputMode="numeric"
          value={text}
          onChangeText={setText}
          onBlur={commit}
          onSubmitEditing={commit}
          className="flex-1"
        />
        <Popover onOpenChange={setOpen}>
          <PopoverTrigger asChild>
            <Button variant="outline" size="icon" accessibilityLabel={t('planning.picker.openCalendar')} aria-expanded={open}>
              <Icon as={CalendarDays} className="size-4" />
            </Button>
          </PopoverTrigger>
          <PopoverContent className="w-80">
            <MonthGrid
              value={value}
              today={today}
              minDate={minDate}
              onSelect={(date) => {
                onChange(date);
                onBlur?.();
              }}
            />
          </PopoverContent>
        </Popover>
      </View>
      {unreadable ? (
        <Text className="text-danger text-sm" role="alert">
          {t('planning.picker.invalidDate')}
        </Text>
      ) : null}
    </View>
  );
}
