import { beforeAll, describe, expect, it } from '@jest/globals';
import { render, screen } from '@testing-library/react-native';

import { initI18n } from '../../src/i18n';
import { rowToneOf } from '../../src/features/public-catalog/class-row-model';
import {
  AvailabilityBadge,
  ScheduleAvailabilityBadge,
  availabilityOf,
} from '../../src/ui/availability-badge';
import { StatusBadge } from '../../src/ui/status-badge';

beforeAll(async () => {
  await initI18n('en');
});

describe('availabilityOf (FR-013, T148)', () => {
  it.each([
    [{ remaining: 10, capacity: 12 }, 'available'],
    [{ remaining: 3, capacity: 10 }, 'available'],
    [{ remaining: 2, capacity: 10 }, 'almost_full'],
    [{ remaining: 1, capacity: 10 }, 'almost_full'],
    [{ remaining: 4, capacity: 20 }, 'almost_full'],
    [{ remaining: 5, capacity: 20 }, 'available'],
    [{ remaining: 2, capacity: 2 }, 'available'],
    [{ remaining: 1, capacity: 1 }, 'available'],
    [{ remaining: 1, capacity: 2 }, 'almost_full'],
    [{ remaining: 0, capacity: 10 }, 'full'],
    [{ remaining: 5, capacity: 10, cancelled: true }, 'cancelled'],
    [{ remaining: 0, capacity: 10, cancelled: true }, 'cancelled'],
  ])('%p is %s', (input, expected) => {
    expect(availabilityOf(input)).toBe(expected);
  });
});

describe('AvailabilityBadge', () => {
  it.each([
    [{ remaining: 8, capacity: 12 }, '8 places left'],
    [{ remaining: 2, capacity: 10 }, 'Almost full'],
    [{ remaining: 2, capacity: 2 }, '2 places left'],
    [{ remaining: 0, capacity: 10 }, 'Full, join waitlist'],
    [{ remaining: 4, capacity: 10, cancelled: true }, 'Cancelled'],
  ])('labels %p as "%s"', async (input, label) => {
    await render(<AvailabilityBadge {...input} />);
    expect(screen.getByText(label)).toBeTruthy();
  });
});

describe('StatusBadge (FR-041)', () => {
  it('always pairs the colour with text and an icon', async () => {
    await render(<StatusBadge tone="danger" label="Refund failed" />);
    expect(screen.getByText('Refund failed')).toBeTruthy();
    // The icon is decorative (hidden from assistive technology); the text carries the meaning.
    expect(screen.getByTestId('status-badge-icon', { includeHiddenElements: true })).toBeTruthy();
  });
});

describe('ScheduleAvailabilityBadge (FR-009, FR-010, T148)', () => {
  it.each([
    [{ available: 0, capacity: 10 }, 'Full', 'border-badge-warning-ink'],
    [{ available: 2, capacity: 10 }, 'Only 2 spots left', 'border-accent'],
    [{ available: 4, capacity: 20 }, 'Only 4 spots left', 'border-accent'],
    [{ available: 5, capacity: 20 }, '5 spots left', 'border-divider'],
    [{ available: 2, capacity: 2 }, '2 spots left', 'border-divider'],
    [{ available: 12, capacity: 12 }, '12 spots left', 'border-divider'],
    [{ available: 5, capacity: 10, cancelled: true }, 'Cancelled', 'border-badge-danger-ink'],
  ])('%p reads %s in one tone, the same for row and class page', async (input, label, border) => {
    await render(
      <ScheduleAvailabilityBadge tone={rowToneOf(input)} count={input.available} testID="badge" />,
    );
    expect(screen.getByTestId('badge')).toHaveTextContent(label);
    expect(screen.getByTestId('badge').props.className).toContain(border);
  });

  it('shows the neutral count without an icon or accent', async () => {
    await render(<ScheduleAvailabilityBadge tone="normal" count={5} testID="badge" />);
    expect(screen.queryByTestId('status-badge-icon', { includeHiddenElements: true })).toBeNull();
    expect(screen.getByText('5 spots left').props.className).not.toContain('text-accent');
  });
});

describe('few-spots wording is pluralised (T192)', () => {
  it.each([
    ['en', 1, 'Only 1 spot left'],
    ['en', 2, 'Only 2 spots left'],
    ['fr', 1, "Plus qu'une place"],
    ['fr', 3, 'Plus que 3 places'],
  ])('%s with %i left', async (lng, count, text) => {
    await initI18n(lng as 'en' | 'fr');
    await render(<ScheduleAvailabilityBadge tone="few" count={count} />);
    expect(screen.getByText(text)).toBeTruthy();
    await initI18n('en');
  });
});
