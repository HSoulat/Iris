/**
 * Start-time picker for the scheduling form (feature 004, research §1): a select of 5-minute
 * steps from 00:00 to 23:55, shown in the interface format ("18 h 30" / "6:30 pm"), and a
 * typed field accepting "18:30", "1830" or "18h30". Values are studio wall-clock "HH:MM".
 */
import { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { View, type TextInput } from 'react-native';

import { formatTime, type Language } from '../../i18n/format';
import { useLanguage } from '../../preferences/language';
import { Input } from '../../ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../../ui/select';
import { Text } from '../../ui/text';
import { parseTypedTime, timeOptions } from './date-time';

/** "18:30" in the interface format, independent of any time zone. */
export function wallTimeLabel(time: string, language: Language): string {
  return formatTime(`2026-01-01T${time}:00Z`, language, 'UTC');
}

export function TimePicker({
  value,
  onChange,
  onBlur,
  labelId,
  describedBy,
  invalid,
  inputRef,
}: {
  value: string | null;
  onChange: (time: string | null) => void;
  onBlur?: () => void;
  labelId: string;
  describedBy?: string;
  invalid?: boolean;
  /** Receives the typed field, so the form can focus it. */
  inputRef?: (input: TextInput | null) => void;
}) {
  const { t } = useTranslation();
  const language = useLanguage();
  const options = useMemo(() => timeOptions().map((time) => ({ value: time, label: wallTimeLabel(time, language) })), [language]);
  const [text, setText] = useState(value ?? '');
  const [unreadable, setUnreadable] = useState(false);

  useEffect(() => {
    setText(value ?? '');
    setUnreadable(false);
  }, [value]);

  const commit = () => {
    if (!text.trim()) {
      onChange(null);
    } else {
      const parsed = parseTypedTime(text);
      setUnreadable(parsed === null);
      if (parsed) onChange(parsed);
    }
    onBlur?.();
  };
  const selected = options.find((option) => option.value === value);

  return (
    <View className="gap-1">
      <View className="flex-row gap-2">
        <Input
          ref={inputRef}
          aria-labelledby={labelId}
          aria-describedby={describedBy}
          aria-invalid={invalid || unreadable}
          accessibilityHint={t('planning.picker.typedTime')}
          placeholder={t('planning.picker.typedTime')}
          value={text}
          onChangeText={setText}
          onBlur={commit}
          onSubmitEditing={commit}
          className="w-28"
        />
        <Select
          value={selected}
          onValueChange={(option) => {
            if (option) onChange(option.value);
            onBlur?.();
          }}
        >
          <SelectTrigger className="flex-1" accessibilityLabel={t('planning.picker.chooseTime')}>
            <SelectValue placeholder={t('planning.picker.chooseTime')} />
          </SelectTrigger>
          <SelectContent>
            {options.map((option) => (
              <SelectItem key={option.value} value={option.value} label={option.label} />
            ))}
          </SelectContent>
        </Select>
      </View>
      {unreadable ? (
        <Text className="text-danger text-sm" role="alert">
          {t('planning.picker.invalidTime')}
        </Text>
      ) : null}
    </View>
  );
}
