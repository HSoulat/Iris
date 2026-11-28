/**
 * An accessible reorderable list (feature 005, FR-010, FR-021, FR-025; research §11), shared
 * by the Menu and Home page tabs.
 *
 * - Every row has "Move up" / "Move down" buttons: the keyboard and screen-reader path.
 * - A drag handle reorders by dragging (React Native `PanResponder`, web and Android). Rows
 *   have a fixed height, so the target index is the drag distance divided by it.
 * - Each row may have a visibility switch; locked rows show a lock and a note instead.
 * - `noun` names the kind of row in the buttons ("Move column Studio up", "Move link A up"; the
 *   default is "Move Home up"), and rows without a `visible` flag (footer columns and links,
 *   feature 007, FR-087a) always show without a switch.
 * - Every move is announced: `AccessibilityInfo.announceForAccessibility` on native, a polite
 *   live region on web.
 */
import ArrowDown from 'lucide-react-native/icons/arrow-down';
import ArrowUp from 'lucide-react-native/icons/arrow-up';
import GripVertical from 'lucide-react-native/icons/grip-vertical';
import Lock from 'lucide-react-native/icons/lock';
import { useMemo, useRef, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { AccessibilityInfo, PanResponder, Platform, View } from 'react-native';

import { Button } from '../../ui/button';
import { Icon } from '../../ui/icon';
import { Switch } from '../../ui/switch';
import { Text } from '../../ui/text';

export const ROW_HEIGHT = 56;

export interface ReorderItem {
  key: string;
  /** Absent = always shown (no switch). */
  visible?: boolean;
}

/** Index a dragged row lands on, rounded to the nearest row and kept inside the list. */
export function targetIndex(start: number, dy: number, rowHeight: number, count: number): number {
  return Math.max(0, Math.min(count - 1, start + Math.round(dy / rowHeight)));
}

/** A copy of `items` with the entry at `from` moved to `to`. */
export function moveItem<T>(items: readonly T[], from: number, to: number): T[] {
  const next = [...items];
  const [moved] = next.splice(from, 1);
  next.splice(to, 0, moved);
  return next;
}

function announce(message: string, setLive: (value: string) => void) {
  if (Platform.OS === 'web') setLive(message);
  else AccessibilityInfo.announceForAccessibility(message);
}

export function ReorderList<T extends ReorderItem>({
  items,
  label,
  isLocked,
  lockedNote,
  hideSwitch,
  onChange,
  listLabel,
  renderActions,
  noun,
}: {
  items: T[];
  /** The row's accessible name, also used in announcements. */
  label: (item: T) => string;
  /** Extra content under the label, such as "Information page". */
  isLocked?: (item: T) => boolean;
  lockedNote?: string;
  /** Rows that keep their visibility (no switch), for example none in the home tab. */
  hideSwitch?: (item: T) => boolean;
  onChange: (items: T[]) => void;
  listLabel: string;
  /** Extra controls at the end of a row, such as Rename and Retire. */
  renderActions?: (item: T) => ReactNode;
  noun?: 'column' | 'link';
}) {
  const { t } = useTranslation();
  const [live, setLive] = useState('');

  const move = (from: number, to: number) => {
    if (to === from || to < 0 || to >= items.length) return;
    const next = moveItem(items, from, to);
    onChange(next);
    announce(
      t('branding.announce.moved', {
        label: label(items[from]),
        position: to + 1,
        total: items.length,
      }),
      setLive,
    );
  };

  const toggle = (index: number, visible: boolean) => {
    onChange(items.map((item, at) => (at === index ? { ...item, visible } : item)));
    announce(
      t(visible ? 'branding.announce.shown' : 'branding.announce.hidden', {
        label: label(items[index]),
      }),
      setLive,
    );
  };

  // The live region sits beside the list, not inside it: a list may only contain list items.
  return (
    <View>
      <View role="list" aria-label={listLabel} className="border-divider rounded-card border">
        {items.map((item, index) => (
          <Row
            key={item.key}
            index={index}
            count={items.length}
            name={label(item)}
            locked={isLocked?.(item) ?? false}
            lockedNote={lockedNote}
            noun={noun}
            showSwitch={item.visible !== undefined && !(hideSwitch?.(item) ?? false)}
            visible={item.visible ?? true}
            actions={renderActions?.(item)}
            onMove={(to) => move(index, to)}
            onToggle={(visible) => toggle(index, visible)}
          />
        ))}
      </View>
      {Platform.OS === 'web' ? (
        <View aria-live="polite" className="absolute h-px w-px overflow-hidden opacity-0">
          <Text>{live}</Text>
        </View>
      ) : null}
    </View>
  );
}

function Row({
  index,
  count,
  name,
  locked,
  lockedNote,
  noun,
  showSwitch,
  visible,
  actions,
  onMove,
  onToggle,
}: {
  index: number;
  count: number;
  name: string;
  locked: boolean;
  lockedNote?: string;
  noun?: 'column' | 'link';
  showSwitch: boolean;
  visible: boolean;
  actions?: ReactNode;
  onMove: (to: number) => void;
  onToggle: (visible: boolean) => void;
}) {
  const { t } = useTranslation();
  const [offset, setOffset] = useState(0);
  const latest = useRef({ index, count, onMove });
  latest.current = { index, count, onMove };

  const responder = useMemo(
    () =>
      PanResponder.create({
        onStartShouldSetPanResponder: () => true,
        onMoveShouldSetPanResponder: () => true,
        onPanResponderMove: (_event, gesture) => setOffset(gesture.dy),
        onPanResponderRelease: (_event, gesture) => {
          setOffset(0);
          const { index: from, count: total, onMove: move } = latest.current;
          move(targetIndex(from, gesture.dy, ROW_HEIGHT, total));
        },
        onPanResponderTerminate: () => setOffset(0),
      }),
    [],
  );

  const extra: ReactNode = locked ? (
    <View className="flex-row items-center gap-1">
      <Icon as={Lock} className="text-muted size-3.5" />
      <Text className="text-muted text-sm">{lockedNote}</Text>
    </View>
  ) : null;

  return (
    <View
      role="listitem"
      className="bg-card border-divider flex-row items-center gap-2 border-b px-2"
      style={{ minHeight: ROW_HEIGHT, transform: [{ translateY: offset }], zIndex: offset ? 1 : 0 }}
    >
      <View
        {...responder.panHandlers}
        aria-hidden
        className="p-2"
        style={
          Platform.OS === 'web' ? ({ cursor: 'grab', touchAction: 'none' } as object) : undefined
        }
      >
        <Icon as={GripVertical} className="text-muted size-5" />
      </View>
      <View className="flex-1 py-2">
        <Text className={visible ? 'text-ink' : 'text-muted'}>{name}</Text>
        {extra}
      </View>
      <Button
        variant="ghost"
        size="icon"
        disabled={index === 0}
        accessibilityLabel={t(
          noun === 'column'
            ? 'branding.reorder.upColumn'
            : noun === 'link'
              ? 'branding.reorder.upLink'
              : 'branding.reorder.up',
          { label: name },
        )}
        onPress={() => onMove(index - 1)}
      >
        <Icon as={ArrowUp} className="text-ink size-4" />
      </Button>
      <Button
        variant="ghost"
        size="icon"
        disabled={index === count - 1}
        accessibilityLabel={t(
          noun === 'column'
            ? 'branding.reorder.downColumn'
            : noun === 'link'
              ? 'branding.reorder.downLink'
              : 'branding.reorder.down',
          { label: name },
        )}
        onPress={() => onMove(index + 1)}
      >
        <Icon as={ArrowDown} className="text-ink size-4" />
      </Button>
      {actions}
      {showSwitch && !locked ? (
        <Switch
          checked={visible}
          onCheckedChange={onToggle}
          accessibilityLabel={t('branding.reorder.visible', { label: name })}
        />
      ) : (
        <View className="w-11" />
      )}
    </View>
  );
}
