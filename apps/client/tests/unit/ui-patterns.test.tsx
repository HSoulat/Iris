import { afterEach, beforeAll, beforeEach, describe, expect, it, jest } from '@jest/globals';
import { act, fireEvent, render, screen, within } from '@testing-library/react-native';
import { AccessibilityInfo, Platform, Text as RNText } from 'react-native';

let mockWidth = 1280;
jest.mock('react-native/Libraries/Utilities/useWindowDimensions', () => ({
  __esModule: true,
  default: () => ({ width: mockWidth, height: 900, scale: 1, fontScale: 1 }),
}));
jest.mock('uniwind', () => ({
  ...(jest.requireActual('uniwind') as object),
  Uniwind: { setTheme: jest.fn() },
}));

import { initI18n } from '../../src/i18n';
import { Checkbox } from '../../src/ui/checkbox';
import { LoadingSkeleton } from '../../src/ui/states';
import { StatusBadge } from '../../src/ui/status-badge';
import { ToastProvider, useToast, type ToastOptions } from '../../src/ui/toast';
import { PatternsSample } from '../../src/ui/samples/patterns-sample';

// Feature 007 T008: shared patterns (ui-contract § Shared patterns), the toast (FR-070a), and
// the 24 x 24 px pointer targets (FR-049).

beforeAll(async () => {
  await initI18n('en');
});

beforeEach(() => {
  mockWidth = 1280;
});

describe('PageHeader', () => {
  it('renders the single h1, the description, and actions to the right on wide screens', async () => {
    await render(<PatternsSample />);
    const h1 = screen.getAllByRole('heading').filter((n) => n.props['aria-level'] === '1');
    expect(h1).toHaveLength(1);
    expect(screen.getByText('Sample page')).toBeTruthy();
    expect(screen.getByText('Sample description')).toBeTruthy();
    expect(screen.getByTestId('page-header-row').props.className).toContain('flex-row');
    expect(screen.getByTestId('page-header-actions')).toBeTruthy();
  });

  it('puts the actions below the title on phones', async () => {
    mockWidth = 390;
    await render(<PatternsSample />);
    const row = screen.getByTestId('page-header-row');
    expect(row.props.className).toContain('flex-col');
    expect(row.props.className).not.toContain('flex-row');
  });
});

describe('RecordList', () => {
  it('shows a table with labelled status badges from 768 px and pages through usePagedList', async () => {
    mockWidth = 768;
    await render(<PatternsSample />);
    expect((await screen.findByTestId('record-table')).props.role).toBe('table');
    expect(screen.queryByTestId('record-card')).toBeNull();
    expect(screen.getByText('Alice')).toBeTruthy();
    expect(screen.queryByText('Carol')).toBeNull();
    expect(screen.getAllByText('Active').length).toBeGreaterThan(0);
    expect(
      screen.getAllByTestId('status-badge-icon', { includeHiddenElements: true }).length,
    ).toBeGreaterThan(0);
    await act(async () => {
      fireEvent.press(screen.getByRole('button', { name: 'Load more' }));
    });
    expect(await screen.findByText('Carol')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Load more' })).toBeNull();
  });

  it('wraps the row actions button in a cell so every row child is a cell (axe aria-required-children)', async () => {
    await render(<PatternsSample />);
    const cells = await screen.findAllByTestId('record-actions-cell');
    expect(cells.length).toBeGreaterThan(0);
    for (const cell of cells) expect(cell.props.role).toBe('cell');
  });

  it('shows cards below 768 px', async () => {
    mockWidth = 767;
    await render(<PatternsSample />);
    expect((await screen.findAllByTestId('record-card')).length).toBe(2);
    expect(screen.queryByTestId('record-table')).toBeNull();
  });

  it('keeps row actions in one menu whose button is at least 24 x 24 px', async () => {
    await render(<PatternsSample />);
    const triggers = await screen.findAllByRole('button', { name: /Actions for Alice/ });
    expect(triggers).toHaveLength(1);
    const className = triggers[0].props.className as string;
    expect(className).toContain('min-h-6');
    expect(className).toContain('min-w-6');
  });
});

describe('FormSection and FormActions', () => {
  it('puts labels above fields and help and error text below them', async () => {
    await render(<PatternsSample />);
    const field = screen.getByTestId('field-name');
    const texts = within(field)
      .getAllByText(/.+/)
      .map((n) => String(n.props.children));
    expect(texts.indexOf('Name')).toBeLessThan(texts.indexOf('Shown on the schedule'));
    expect(texts.indexOf('Shown on the schedule')).toBeLessThan(texts.indexOf('Name is required'));
    expect(screen.getByText('Details')).toBeTruthy();
  });

  it('keeps Cancel then Save in the same order, sticky on phones only', async () => {
    await render(<PatternsSample />);
    const wide = screen.getByTestId('form-actions');
    expect(wide.props.className).not.toContain('sticky');
    const names = within(wide)
      .getAllByRole('button')
      .map((b) => b.props.accessibilityLabel ?? b.props['aria-label']);
    expect(names).toEqual(['Cancel', 'Save']);
    await screen.unmountAsync?.();
    mockWidth = 390;
    await render(<PatternsSample />);
    expect(screen.getByTestId('form-actions').props.className).toContain('sticky');
  });
});

describe('LoadingSkeleton', () => {
  it('reserves rows x rowHeight', async () => {
    await render(<LoadingSkeleton rows={4} rowHeight={48} />);
    const shapes = screen.getAllByTestId('skeleton-shape');
    expect(shapes).toHaveLength(4);
    expect(JSON.stringify(shapes[0].props.style)).toContain('"height":48');
  });

  it('still accepts count', async () => {
    await render(<LoadingSkeleton count={2} shape="row" />);
    expect(screen.getAllByTestId('skeleton-shape')).toHaveLength(2);
  });
});

describe('StatusBadge', () => {
  it('uses the badge colour roles with text and an icon', async () => {
    await render(<StatusBadge tone="success" label="Paid" />);
    expect(screen.getByText('Paid')).toBeTruthy();
    expect(screen.getByTestId('status-badge-icon', { includeHiddenElements: true })).toBeTruthy();
    expect(JSON.stringify(screen.toJSON())).toContain('badge-success');
  });
});

function Trigger({ options }: { options: ToastOptions }) {
  const { show, dismiss } = useToast();
  return (
    <>
      <RNText onPress={() => show(options)}>show</RNText>
      <RNText onPress={dismiss}>hide</RNText>
    </>
  );
}

async function advance(ms: number) {
  await act(async () => {
    jest.advanceTimersByTime(ms);
  });
}

async function showToast(options: ToastOptions) {
  await render(
    <ToastProvider>
      <Trigger options={options} />
    </ToastProvider>,
  );
  await act(async () => {
    fireEvent.press(screen.getByText('show'));
  });
}

describe('toast (FR-070a)', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  it('renders in a fixed overlay with a polite live region and a named close button', async () => {
    await showToast({ title: 'Saved', tone: 'success' });
    const overlay = screen.getByTestId('toast-overlay');
    expect(overlay.props['aria-live']).toBe('polite');
    expect(overlay.props.className).toMatch(/\b(fixed|absolute)\b/);
    const close = screen.getByRole('button', { name: 'Close' });
    expect(close.props.className).toContain('min-h-6');
    expect(close.props.className).toContain('min-w-6');
  });

  it('announces through AccessibilityInfo on Android', async () => {
    const announce = jest
      .spyOn(AccessibilityInfo, 'announceForAccessibility')
      .mockImplementation(() => {});
    const original = Platform.OS;
    Platform.OS = 'android';
    try {
      await showToast({ title: 'Saved', description: 'All good', tone: 'success' });
      expect(announce).toHaveBeenCalledWith('Saved. All good');
    } finally {
      Platform.OS = original;
      announce.mockRestore();
    }
  });

  it('hides a success toast after 5 s', async () => {
    await showToast({ title: 'Saved', tone: 'success' });
    await advance(4900);
    expect(screen.getByText('Saved')).toBeTruthy();
    await advance(200);
    expect(screen.queryByText('Saved')).toBeNull();
  });

  it('pauses the timer while hovered or focused', async () => {
    await showToast({ title: 'Saved', tone: 'success' });
    const toast = screen.getByTestId('toast-body');
    await fireEvent(toast, 'pointerEnter');
    await advance(20000);
    expect(screen.getByText('Saved')).toBeTruthy();
    await fireEvent(toast, 'pointerLeave');
    await fireEvent(toast, 'focus');
    await advance(20000);
    expect(screen.getByText('Saved')).toBeTruthy();
    await fireEvent(toast, 'blur');
    await advance(5100);
    expect(screen.queryByText('Saved')).toBeNull();
  });

  it('keeps error toasts until closed', async () => {
    await showToast({ title: 'Failed', tone: 'danger' });
    await advance(60000);
    expect(screen.getByText('Failed')).toBeTruthy();
    await act(async () => {
      fireEvent.press(screen.getByRole('button', { name: 'Close' }));
    });
    expect(screen.queryByText('Failed')).toBeNull();
  });

  it('keeps a toast with an action until it is closed or the action is used', async () => {
    const onPress = jest.fn();
    await showToast({
      title: 'Deleted',
      tone: 'success',
      action: { label: 'Undo', onPress },
    });
    await advance(60000);
    expect(screen.getByText('Deleted')).toBeTruthy();
    await act(async () => {
      fireEvent.press(screen.getByRole('button', { name: 'Undo' }));
    });
    expect(onPress).toHaveBeenCalledTimes(1);
    expect(screen.queryByText('Deleted')).toBeNull();
  });

  it('can be dismissed when the action no longer applies', async () => {
    await showToast({ title: 'Deleted', action: { label: 'Undo', onPress: jest.fn() } });
    await act(async () => {
      fireEvent.press(screen.getByText('hide'));
    });
    expect(screen.queryByText('Deleted')).toBeNull();
  });
});

describe('pointer targets (FR-049)', () => {
  it('gives check boxes a hit slop of at least 24 px', async () => {
    await render(<Checkbox checked onCheckedChange={() => {}} aria-label="Present" />);
    const box = screen.getByRole('checkbox');
    const slop = box.props.hitSlop as number | { top: number };
    expect(typeof slop === 'number' ? slop : slop.top).toBeGreaterThanOrEqual(24);
  });
});
