import { describe, expect, it } from '@jest/globals';
import { render, screen } from '@testing-library/react-native';

import { fillState, FillMeter } from '../../src/ui/fill-meter';

describe('fillState', () => {
  it('is normal with more than 3 spots left', async () => {
    expect(fillState(5, 10)).toBe('normal');
  });
  it('warns at 3 or fewer spots left', async () => {
    expect(fillState(7, 10)).toBe('low');
    expect(fillState(9, 10)).toBe('low');
  });
  it('is full at capacity or above', async () => {
    expect(fillState(10, 10)).toBe('full');
    expect(fillState(11, 10)).toBe('full');
  });
  it('treats zero capacity as full', async () => {
    expect(fillState(0, 0)).toBe('full');
  });
});

describe('FillMeter', () => {
  it('sizes the bar as booked over capacity and hides it from assistive tech', async () => {
    await render(<FillMeter booked={3} capacity={12} label="3 / 12" />);
    const bar = screen.getByTestId('fill-meter-bar', { includeHiddenElements: true });
    expect(bar.props.style).toEqual(expect.objectContaining({ width: '25%' }));
    expect(
      screen.getByTestId('fill-meter-track', { includeHiddenElements: true }).props['aria-hidden'],
    ).toBe(true);
    expect(screen.getByText('3 / 12')).toBeTruthy();
  });
  it('uses the warning tone at 3 spots left', async () => {
    await render(<FillMeter booked={9} capacity={12} label="9 / 12" />);
    expect(
      screen.getByTestId('fill-meter-bar', { includeHiddenElements: true }).props.className,
    ).toContain('bg-warning');
    expect(screen.getByTestId('fill-meter').props['data-state']).toBe('low');
  });
  it('shows the full state at capacity', async () => {
    await render(<FillMeter booked={12} capacity={12} label="12 / 12" />);
    expect(
      screen.getByTestId('fill-meter-bar', { includeHiddenElements: true }).props.style,
    ).toEqual(expect.objectContaining({ width: '100%' }));
    expect(screen.getByTestId('fill-meter').props['data-state']).toBe('full');
  });
});
