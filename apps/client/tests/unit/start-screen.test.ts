import { describe, expect, it, jest } from '@jest/globals';

// Feature 007 (T061, US11, FR-080): the start screen stays up while the boot gate waits, and
// the gate removes it once it opens.
import { dismissStartScreen, START_SCREEN_ID } from '../../src/features/appearance/start-screen';

describe('start screen', () => {
  it('removes #iris-start', () => {
    const remove = jest.fn();
    const getElementById = jest.fn((id: string) => (id === START_SCREEN_ID ? { remove } : null));
    dismissStartScreen({ getElementById });
    expect(getElementById).toHaveBeenCalledWith('iris-start');
    expect(remove).toHaveBeenCalledTimes(1);
  });

  it('does nothing when it is already gone, or without a document (native)', () => {
    expect(() => dismissStartScreen({ getElementById: () => null })).not.toThrow();
    expect(() => dismissStartScreen(undefined)).not.toThrow();
  });
});
