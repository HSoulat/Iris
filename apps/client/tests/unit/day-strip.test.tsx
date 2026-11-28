import { beforeEach, describe, expect, it, jest } from '@jest/globals';
import { fireEvent, render, screen } from '@testing-library/react-native';

import { DayStrip } from '../../src/features/public-catalog/day-strip';
import { initI18n } from '../../src/i18n';

// Feature 010 T016 (FR-001, FR-002, FR-006, FR-007). The live region
// `schedule-day-status` belongs to the screen (T020), not to the strip.
const PARIS = 'Europe/Paris';
const DAYS = [
  '2024-10-14',
  '2024-10-15',
  '2024-10-16',
  '2024-10-17',
  '2024-10-18',
  '2024-10-19',
  '2024-10-20',
];

function strip(overrides: Partial<React.ComponentProps<typeof DayStrip>> = {}) {
  return (
    <DayStrip
      days={DAYS}
      selected="2024-10-16"
      today="2024-10-15"
      classCounts={
        new Map([
          ['2024-10-16', 2],
          ['2024-10-18', 1],
        ])
      }
      language="en"
      timeZone={PARIS}
      onSelect={() => undefined}
      {...overrides}
    />
  );
}

beforeEach(async () => {
  await initI18n('en');
});

describe('DayStrip', () => {
  it('renders a labelled group of seven toggle buttons with their test IDs', async () => {
    await render(strip());
    expect(screen.getByTestId('day-strip')).toBeTruthy();
    expect(screen.getByLabelText('Days of the week')).toBeTruthy();
    for (const day of DAYS) expect(screen.getByTestId(`day-strip-${day}`)).toBeTruthy();
    expect(screen.getAllByRole('button')).toHaveLength(7);
  });

  it('sets aria-pressed on the selected day only', async () => {
    await render(strip());
    const pressed = DAYS.filter(
      (day) => screen.getByTestId(`day-strip-${day}`).props['aria-pressed'] === true,
    );
    expect(pressed).toEqual(['2024-10-16']);
  });

  it('names each day by its full date, with today and selected', async () => {
    await render(strip());
    expect(screen.getByRole('button', { name: 'Monday 14 October' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Tuesday 15 October, today' })).toBeTruthy();
    expect(
      screen.getByRole('button', { name: 'Wednesday 16 October, 2 classes, selected' }),
    ).toBeTruthy();
  });

  it('adds the class count to the name of days with classes (T149)', async () => {
    await render(strip());
    expect(screen.getByRole('button', { name: 'Friday 18 October, 1 class' })).toBeTruthy();
  });

  it('keeps the plain name on days without classes (T149)', async () => {
    await render(strip());
    expect(screen.getByRole('button', { name: 'Monday 14 October' })).toBeTruthy();
  });

  it('counts classes in French (T149)', async () => {
    await initI18n('fr');
    await render(strip({ language: 'fr' }));
    expect(
      screen.getByRole('button', { name: 'mercredi 16 octobre, 2 cours, sélectionné' }),
    ).toBeTruthy();
  });

  it('draws the dot in the primary colour and hides it from assistive tech (T149)', async () => {
    await render(strip());
    const dot = screen.getByTestId('day-strip-dot-2024-10-18', { includeHiddenElements: true });
    expect(String(dot.props.className)).toContain('bg-primary');
    expect(dot.props['aria-hidden']).toBe(true);
  });

  it('names a day that is both today and selected', async () => {
    await render(strip({ selected: '2024-10-15' }));
    expect(
      screen.getByRole('button', { name: 'Tuesday 15 October, today, selected' }),
    ).toBeTruthy();
  });

  it('shows the short weekday, the date number and the Today marker once', async () => {
    await render(strip());
    expect(screen.getByText('Mon')).toBeTruthy();
    expect(screen.getByText('14')).toBeTruthy();
    expect(screen.getAllByText('Today')).toHaveLength(1);
  });

  it('shows a dot only for days with classes', async () => {
    await render(strip());
    expect(
      screen.getByTestId('day-strip-dot-2024-10-16', { includeHiddenElements: true }),
    ).toBeTruthy();
    expect(
      screen.getByTestId('day-strip-dot-2024-10-18', { includeHiddenElements: true }),
    ).toBeTruthy();
    expect(
      screen.queryByTestId('day-strip-dot-2024-10-14', { includeHiddenElements: true }),
    ).toBeNull();
  });

  it('keeps empty days pressable', async () => {
    const onSelect = jest.fn();
    await render(strip({ onSelect }));
    fireEvent.press(screen.getByTestId('day-strip-2024-10-14'));
    expect(onSelect).toHaveBeenCalledWith('2024-10-14');
  });

  it('keeps a 44 x 44 touch target on every day', async () => {
    await render(strip());
    const style = screen.getByTestId('day-strip-2024-10-14').props.style;
    const flat = Object.assign({}, ...[style].flat(3).filter(Boolean));
    expect(flat.minWidth).toBeGreaterThanOrEqual(44);
    expect(flat.minHeight).toBeGreaterThanOrEqual(44);
  });

  it('localizes in French', async () => {
    await initI18n('fr');
    await render(strip({ language: 'fr' }));
    expect(screen.getByLabelText('Jours de la semaine')).toBeTruthy();
    expect(screen.getByRole('button', { name: "mardi 15 octobre, aujourd'hui" })).toBeTruthy();
  });

  it('does not grow along the page column', async () => {
    // Regression: the horizontal ScrollView kept its default growth and stretched every day
    // button to the remaining page height on the web schedule.
    await render(strip());
    expect(screen.getByTestId('day-strip-scroll')).toHaveStyle({ flexGrow: 0 });
  });

  it('fills the selected day with primary-soft and ink text, not primary (T146)', async () => {
    await render(strip());
    const selected = String(
      screen.getByRole('button', { name: 'Wednesday 16 October, 2 classes, selected' }).props
        .className,
    );
    expect(selected).toContain('bg-primary-soft');
    expect(selected).toContain('border-primary');
    expect(selected).not.toMatch(/(^|\s)bg-primary(\s|$)/);
    const other = String(
      screen.getByRole('button', { name: /Thursday 17 October/ }).props.className,
    );
    expect(other).not.toContain('bg-primary-soft');
  });

  it('keeps the today pill and the dot inside the card (T192)', async () => {
    await render(strip());
    const card = screen.getByTestId('day-strip-2024-10-15');
    expect(String(card.props.className)).toContain('py-2');
    const dot = screen.getByTestId('day-strip-dot-2024-10-18', { includeHiddenElements: true });
    expect(String(dot.props.className)).toContain('absolute');
  });

  it('gives every card room for the today pill under the numeral (T192)', async () => {
    await render(strip());
    const flat = (id: string) =>
      Object.assign({}, ...[screen.getByTestId(id).props.style].flat(Infinity).filter(Boolean));
    expect(flat('day-strip-2024-10-15').minHeight).toBeGreaterThanOrEqual(88);
    expect(flat('day-strip-2024-10-17').minHeight).toBe(flat('day-strip-2024-10-15').minHeight);
    expect(String(screen.getByTestId('day-strip-2024-10-15').props.className)).toContain('py-2');
    const pill = screen.getByTestId('day-strip-today-pill-2024-10-15');
    expect(String(pill.props.className)).toContain('shrink-0');
  });
});
