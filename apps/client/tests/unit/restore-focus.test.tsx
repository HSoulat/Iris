import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import { renderHook } from '@testing-library/react-native';
import { act } from 'react';

import { useRestoreFocus } from '../../src/features/public-catalog/restore-focus';

beforeEach(() => jest.useFakeTimers());
afterEach(() => jest.useRealTimers());

describe('useRestoreFocus', () => {
  it('focuses straight away when nothing reloads', async () => {
    const focus = jest.fn();
    const { result } = await renderHook(() => useRestoreFocus(true, focus));
    await act(async () => {
      result.current('row', false);
      jest.runAllTimers();
    });
    expect(focus).toHaveBeenCalledWith('row');
  });

  it('waits for the reloaded list before focusing (regression: rows unmount while loading)', async () => {
    const focus = jest.fn();
    const { result, rerender } = await renderHook(
      ({ ready }: { ready: boolean }) => useRestoreFocus(ready, focus),
      { initialProps: { ready: true } },
    );
    await act(async () => {
      result.current('row', true);
      jest.runAllTimers();
    });
    expect(focus).not.toHaveBeenCalled();
    await rerender({ ready: false });
    await act(async () => jest.runAllTimers());
    expect(focus).not.toHaveBeenCalled();
    await rerender({ ready: true });
    await act(async () => jest.runAllTimers());
    expect(focus).toHaveBeenCalledTimes(1);
    expect(focus).toHaveBeenCalledWith('row');
  });
});
