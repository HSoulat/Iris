import { beforeAll, describe, expect, it, jest } from '@jest/globals';
import { fireEvent, render, screen } from '@testing-library/react-native';
import { AccessibilityInfo, Platform } from 'react-native';

import { moveItem, ReorderList, ROW_HEIGHT, targetIndex } from '../../src/features/appearance/reorder-list';
import { initI18n } from '../../src/i18n';
import { setLanguage } from '../../src/preferences/language';
import type { KeyValueStorage } from '../../src/preferences/storage';

// Feature 005 (T043): keyboard-accessible reordering with announcements (FR-010, FR-021).
const memory: KeyValueStorage = { getItem: () => null, setItem: () => undefined };

const ITEMS = [
  { key: 'home', visible: true, locked: true },
  { key: 'news', visible: true, locked: false },
  { key: 'teachers', visible: false, locked: false },
];

beforeAll(async () => {
  await initI18n();
  setLanguage('en', memory);
});

describe('reorder list', () => {
  it('moves rows with the buttons and announces each move', async () => {
    const onChange = jest.fn();
    const announce = jest.spyOn(AccessibilityInfo, 'announceForAccessibility').mockImplementation(() => undefined);
    await render(
      <ReorderList
        items={ITEMS}
        label={(item) => item.key}
        listLabel="Menu entries"
        isLocked={(item) => item.locked}
        lockedNote="Always visible"
        onChange={onChange}
      />,
    );
    await fireEvent.press(screen.getByLabelText('Move news up'));
    expect(onChange).toHaveBeenLastCalledWith([ITEMS[1], ITEMS[0], ITEMS[2]]);
    expect(announce).toHaveBeenLastCalledWith('news moved to position 1 of 3');

    expect(screen.getByLabelText('Move home up')).toBeDisabled();
    expect(screen.getByLabelText('Move teachers down')).toBeDisabled();

    // Locked rows have no switch but show the note.
    expect(screen.queryByLabelText('Show home')).toBeNull();
    expect(screen.getAllByText('Always visible')).toHaveLength(1);

    await fireEvent(screen.getByLabelText('Show teachers'), 'onCheckedChange', true);
    expect(onChange).toHaveBeenLastCalledWith([ITEMS[0], ITEMS[1], { ...ITEMS[2], visible: true }]);
    expect(announce).toHaveBeenLastCalledWith('teachers shown');
  });

  it('keeps the web live region outside the list (a list holds only list items)', async () => {
    // Regression: axe aria-required-children on the Menu tab, with the region inside the list.
    jest.replaceProperty(Platform, 'OS', 'web');
    await render(
      <ReorderList items={ITEMS} label={(item) => item.key} listLabel="Menu entries" onChange={jest.fn()} />,
    );
    type Node = { props?: Record<string, unknown>; children?: readonly unknown[] };
    const liveRegions = (node: unknown): number => {
      if (!node || typeof node !== 'object') return 0;
      const { props, children } = node as Node;
      const own = props?.['aria-live'] === 'polite' ? 1 : 0;
      return own + (children ?? []).reduce<number>((sum, child) => sum + liveRegions(child), 0);
    };
    expect(liveRegions(screen.root)).toBeGreaterThan(0);
    expect(liveRegions(screen.getByLabelText('Menu entries'))).toBe(0);
    jest.restoreAllMocks();
  });

  it('computes the drop position from the drag distance', () => {
    expect(targetIndex(0, ROW_HEIGHT * 1.6, ROW_HEIGHT, 4)).toBe(2);
    expect(targetIndex(2, -ROW_HEIGHT * 0.4, ROW_HEIGHT, 4)).toBe(2);
    expect(targetIndex(1, ROW_HEIGHT * 10, ROW_HEIGHT, 4)).toBe(3);
    expect(targetIndex(1, -ROW_HEIGHT * 10, ROW_HEIGHT, 4)).toBe(0);
    expect(moveItem(['a', 'b', 'c'], 0, 2)).toEqual(['b', 'c', 'a']);
  });
});
