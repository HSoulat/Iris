import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import { PortalHost } from '@rn-primitives/portal';
import { act, render, screen } from '@testing-library/react-native';
import { BackHandler, Platform, Text } from 'react-native';

let mockWidth = 400;
jest.mock('react-native/Libraries/Utilities/useWindowDimensions', () => ({
  __esModule: true,
  default: () => ({ width: mockWidth, height: 800, scale: 1, fontScale: 1 }),
}));

import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogTitle,
  isOverlayDismissPress,
} from '../../src/ui/dialog';

// Feature 010 T005 (research R4): below 768 px the dialog is a bottom sheet.
const original = Platform.OS;
// The primitive's accessibility-focus timer must not outlive the test.
beforeEach(() => {
  jest.useFakeTimers();
});
afterEach(() => {
  jest.clearAllTimers();
  jest.useRealTimers();
  Platform.OS = original;
});

async function renderDialog(width: number, onOpenChange = jest.fn(), footer = true) {
  mockWidth = width;
  await render(
    <>
      <Dialog open onOpenChange={onOpenChange}>
        <DialogContent sheetOnPhone testID="content">
          <Text>Body</Text>
          {footer ? (
            <DialogFooter testID="footer">
              <Text>Actions</Text>
            </DialogFooter>
          ) : null}
        </DialogContent>
      </Dialog>
      <PortalHost />
    </>,
  );
  return onOpenChange;
}

describe('DialogContent sheetOnPhone', () => {
  it('is a full-width bottom sheet capped at 90% of the viewport below 768 px', async () => {
    await renderDialog(767);
    const cls = screen.getByTestId('content').props.className as string;
    expect(cls).toContain('max-h-[90vh]');
    expect(cls).toContain('w-full');
    expect(cls).toContain('rounded-b-none');
    expect(screen.getByTestId('dialog-sheet-scroll')).toBeTruthy();
    expect(screen.getByTestId('dialog-sheet-actions')).toBeTruthy();
  });

  it('draws no actions bar without a DialogFooter', async () => {
    await renderDialog(390, jest.fn(), false);
    expect(screen.getByTestId('dialog-sheet-scroll')).toBeTruthy();
    expect(screen.queryByTestId('dialog-sheet-actions')).toBeNull();
  });

  it('drops the centring classes that offset and narrowed the sheet', async () => {
    await renderDialog(390);
    const cls = screen.getByTestId('content').props.className as string;
    expect(cls).not.toContain('mx-auto');
    expect(cls).not.toContain('sm:max-w-lg');
    expect(cls).not.toContain('calc(100%-2rem)');
    expect(cls).toContain('max-w-full');
    const overlay = screen.getByTestId('content').parent;
    let node = overlay;
    while (node && !String(node.props.className ?? '').includes('justify-end')) node = node.parent;
    const overlayCls = String(node?.props.className);
    expect(overlayCls).toContain('items-stretch');
    expect(overlayCls).not.toContain('items-end');
  });

  it('sits on the white card role, not the page background (FR-021)', async () => {
    await renderDialog(768);
    const cls = screen.getByTestId('content').props.className as string;
    expect(cls).toContain('bg-card');
    expect(cls).not.toContain('bg-surface');
  });

  it('is the centred dialog from 768 px', async () => {
    await renderDialog(768);
    const cls = screen.getByTestId('content').props.className as string;
    expect(cls).not.toContain('max-h-[90vh]');
    expect(cls).not.toContain('rounded-b-none');
    expect(screen.queryByTestId('dialog-sheet-scroll')).toBeNull();
  });

  it('is at least 44x44 px so it meets the WCAG 2.5.8 target size', async () => {
    await renderDialog(1024);
    // The sr-only label is a child of the close Pressable; find the nearest className-bearing ancestor.
    let node = screen.getByText('Close', { includeHiddenElements: true }).parent;
    while (node && !String(node.props.className ?? '').includes('absolute')) node = node.parent;
    const cls = String(node?.props.className);
    expect(cls).toContain('min-h-11');
    expect(cls).toContain('min-w-11');
    expect(cls).toContain('items-center');
    expect(cls).toContain('justify-center');
  });

  it('sets dialog titles in the app sans-serif, not the system font', async () => {
    await render(
      <>
        <Dialog open>
          <DialogContent>
            <DialogTitle testID="title">T</DialogTitle>
          </DialogContent>
        </Dialog>
        <PortalHost />
      </>,
    );
    expect(screen.getByTestId('title').props.className).toContain('font-sans-semibold');
  });

  // T172: on a phone the click that opened a Select inside the sheet is dispatched to the overlay
  // (the open listbox disables pointer events on the dialog), which used to dismiss the sheet. The
  // native build of the primitive toggles on any overlay press, and jest-expo renders only that
  // build, so the web decision is tested on its own; the Playwright run covers the wiring.
  describe('isOverlayDismissPress', () => {
    const target = {} as never;
    const event = (overTarget: unknown) => ({
      target: overTarget as never,
      currentTarget: target,
      isDefaultPrevented: () => false,
    });

    it('dismisses when the press started and ended on the overlay', () => {
      expect(isOverlayDismissPress(true, event(target))).toBe(true);
    });

    it('does not dismiss when the press started on a control inside the dialog', () => {
      expect(isOverlayDismissPress(false, event(target))).toBe(false);
    });

    it('does not dismiss a press that ended on a child or was default-prevented', () => {
      expect(isOverlayDismissPress(true, event({}))).toBe(false);
      expect(
        isOverlayDismissPress(true, { ...event(target), isDefaultPrevented: () => true }),
      ).toBe(false);
    });
  });

  it('closes on Android back (hardware back button)', async () => {
    Platform.OS = 'android';
    const handlers: Array<() => boolean> = [];
    const add = jest.spyOn(BackHandler, 'addEventListener').mockImplementation((_event, cb) => {
      handlers.push(cb);
      return { remove: jest.fn() };
    });
    const onOpenChange = await renderDialog(400);
    expect(handlers).toHaveLength(1);
    act(() => {
      handlers[0]();
    });
    add.mockRestore();
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  // Escape on the web is handled by the Radix primitive (dialog.web); jest-expo runs the native
  // build without a DOM, so that path is covered by the Playwright e2e run instead.
});
