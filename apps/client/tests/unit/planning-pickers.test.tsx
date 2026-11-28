import { beforeEach, describe, expect, it, jest } from '@jest/globals';
import { fireEvent, render, screen } from '@testing-library/react-native';

import { initI18n } from '../../src/i18n';
import { DatePicker, MonthGrid } from '../../src/features/planning/date-picker';
import { monthGrid, parseTypedDate, parseTypedTime, timeOptions } from '../../src/features/planning/date-time';
import { TimePicker } from '../../src/features/planning/time-picker';
import { setLanguage } from '../../src/preferences/language';
import type { KeyValueStorage } from '../../src/preferences/storage';

// Feature 004 (US1, T025): the date and time pickers of the scheduling form (research §1).
const noStorage: KeyValueStorage = { getItem: () => null, setItem: () => undefined };

beforeEach(async () => {
  await initI18n('fr');
  await setLanguage('fr', noStorage);
});

describe('DatePicker', () => {
  it('lays the month out Monday first', () => {
    const october = monthGrid(2026, 10);
    // 1 October 2026 is a Thursday: the grid starts on Monday 28 September.
    expect(october[0]).toEqual({ date: '2026-09-28', inMonth: false });
    expect(october.length % 7).toBe(0);
    expect(october.at(-1)).toEqual({ date: '2026-11-01', inMonth: false });
  });

  it('selects a day and offers Today, with past days disabled', async () => {
    const onSelect = jest.fn();
    await render(<MonthGrid value={null} today="2026-10-14" minDate="2026-10-14" onSelect={onSelect} />);
    expect(screen.getByText('octobre 2026')).toBeTruthy();
    expect(screen.getByTestId('day-2026-10-13')).toBeDisabled();
    await fireEvent.press(screen.getByLabelText('mardi 20 octobre'));
    expect(onSelect).toHaveBeenLastCalledWith('2026-10-20');
    await fireEvent.press(screen.getByText('Aujourd’hui'));
    expect(onSelect).toHaveBeenLastCalledWith('2026-10-14');
    await fireEvent.press(screen.getByLabelText('Mois suivant'));
    expect(screen.getByText('novembre 2026')).toBeTruthy();
  });

  it('accepts a typed 14/10/2026', async () => {
    const onChange = jest.fn();
    await render(<DatePicker value={null} onChange={onChange} today="2026-10-01" labelId="date" />);
    const field = screen.getByPlaceholderText('Date au format jj/mm/aaaa');
    await fireEvent.changeText(field, '14/10/2026');
      await fireEvent(field, 'blur');
    expect(onChange).toHaveBeenLastCalledWith('2026-10-14');
  });

  it('explains an unreadable typed date', async () => {
    const onChange = jest.fn();
    await render(<DatePicker value={null} onChange={onChange} today="2026-10-01" labelId="date" />);
    const field = screen.getByPlaceholderText('Date au format jj/mm/aaaa');
    await fireEvent.changeText(field, '31/02/2026');
      await fireEvent(field, 'blur');
    expect(onChange).not.toHaveBeenCalled();
    expect(screen.getByText('Date non reconnue. Utilisez jj/mm/aaaa.')).toBeTruthy();
    expect(parseTypedDate('2026-10-14')).toBe('2026-10-14');
  });
});

describe('TimePicker', () => {
  it('offers 5-minute steps from 00:00 to 23:55', () => {
    const options = timeOptions();
    expect(options).toHaveLength(288);
    expect(options[0]).toBe('00:00');
    expect(options[1]).toBe('00:05');
    expect(options.at(-1)).toBe('23:55');
  });

  it.each([
    ['1830', '18:30'],
    ['18h30', '18:30'],
    ['18 h 30', '18:30'],
    ['18:30', '18:30'],
    ['9', '09:00'],
    ['18h', '18:00'],
  ])('reads a typed %s as %s', (typed, expected) => {
    expect(parseTypedTime(typed)).toBe(expected);
  });

  it.each(['24:00', '18:32', '18:7', 'soir'])('refuses %s', (typed) => {
    expect(parseTypedTime(typed)).toBeNull();
  });

  it('commits a typed time on blur', async () => {
    const onChange = jest.fn();
    await render(<TimePicker value={null} onChange={onChange} labelId="start" />);
    const field = screen.getByPlaceholderText('Heure au format 18:30');
    await fireEvent.changeText(field, '1830');
      await fireEvent(field, 'blur');
    expect(onChange).toHaveBeenLastCalledWith('18:30');
  });
});
