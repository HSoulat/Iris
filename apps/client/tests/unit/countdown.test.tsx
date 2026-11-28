import { act, render, screen } from '@testing-library/react-native';

import { Countdown, remainingMs } from '../../src/features/booking-flow/countdown';
import { initI18n } from '../../src/i18n';

describe('Countdown (FR-018)', () => {
  beforeAll(async () => {
    await initI18n('en');
  });
  beforeEach(() => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date('2026-10-14T10:00:00Z'));
  });
  afterEach(() => jest.useRealTimers());

  it('derives the remaining time from expiresAt and the client clock', () => {
    expect(remainingMs('2026-10-14T10:05:00Z', Date.now())).toBe(300_000);
    expect(remainingMs('2026-10-14T09:59:00Z', Date.now())).toBe(0);
  });

  it('ticks down and announces at most once a minute', async () => {
    await render(<Countdown expiresAt="2026-10-14T10:02:30Z" onBookAgain={() => {}} />);
    expect(screen.getByTestId('countdown-time', { includeHiddenElements: true })).toHaveTextContent('2:30');
    const announcement = screen.getByTestId('countdown-announcement');
    expect(announcement.props.accessibilityLiveRegion).toBe('polite');
    const first = announcement.props.children;

    await act(async () => {
      jest.advanceTimersByTime(10_000);
    });
    expect(screen.getByTestId('countdown-time', { includeHiddenElements: true })).toHaveTextContent('2:20');
    expect(screen.getByTestId('countdown-announcement').props.children).toBe(first);

    await act(async () => {
      jest.advanceTimersByTime(60_000);
    });
    expect(screen.getByTestId('countdown-announcement').props.children).not.toBe(first);
  });

  it('re-syncs when the server sends a new expiry', async () => {
    const view = await render(<Countdown expiresAt="2026-10-14T10:01:00Z" onBookAgain={() => {}} />);
    await view.rerender(<Countdown expiresAt="2026-10-14T10:09:00Z" onBookAgain={() => {}} />);
    expect(screen.getByTestId('countdown-time', { includeHiddenElements: true })).toHaveTextContent('9:00');
  });

  it('shows the expiry message and Book again at zero', async () => {
    const bookAgain = jest.fn();
    await render(<Countdown expiresAt="2026-10-14T10:00:05Z" onBookAgain={bookAgain} />);
    await act(async () => {
      jest.advanceTimersByTime(6_000);
    });
    expect(screen.getByText('Your reservation has expired and the place was released.')).toBeTruthy();
    expect(screen.getByText('Book again')).toBeTruthy();
  });
});
