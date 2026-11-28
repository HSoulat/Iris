/**
 * Formatting toolbar of the rich-text editor (feature 007, FR-027, ui-contract § Content
 * editor). One tab stop (`role="toolbar"`, roving tabindex); the arrow keys move between the
 * buttons and Home and End jump to the ends. Every button has a translated name and its on/off
 * state: `aria-pressed` on web, `accessibilityState.selected` on Android.
 */
import Bold from 'lucide-react-native/icons/bold';
import Heading2 from 'lucide-react-native/icons/heading-2';
import Heading3 from 'lucide-react-native/icons/heading-3';
import ImageIcon from 'lucide-react-native/icons/image';
import Italic from 'lucide-react-native/icons/italic';
import LinkIcon from 'lucide-react-native/icons/link';
import List from 'lucide-react-native/icons/list';
import ListOrdered from 'lucide-react-native/icons/list-ordered';
import MapPin from 'lucide-react-native/icons/map-pin';
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Platform, Pressable, View } from 'react-native';

import { Icon } from '../../ui/icon';
import { cn } from '../../ui/utils';

export type ToolbarCommand =
  | 'h2'
  | 'h3'
  | 'bold'
  | 'italic'
  | 'ul'
  | 'ol'
  | 'link'
  | 'image'
  | 'map';

export const TOOLBAR_COMMANDS: readonly ToolbarCommand[] = [
  'h2',
  'h3',
  'bold',
  'italic',
  'ul',
  'ol',
  'link',
  'image',
];

const ICONS = {
  h2: Heading2,
  h3: Heading3,
  bold: Bold,
  italic: Italic,
  ul: List,
  ol: ListOrdered,
  link: LinkIcon,
  image: ImageIcon,
  map: MapPin,
} as const;

interface KeyEventLike {
  key?: string;
  nativeEvent?: { key?: string };
  preventDefault?: () => void;
}

/** Index the key moves the focus to, or null when the key is not a toolbar key. */
export function nextToolbarIndex(key: string | undefined, current: number, count: number) {
  switch (key) {
    case 'ArrowRight':
    case 'ArrowDown':
      return (current + 1) % count;
    case 'ArrowLeft':
    case 'ArrowUp':
      return (current - 1 + count) % count;
    case 'Home':
      return 0;
    case 'End':
      return count - 1;
    default:
      return null;
  }
}

export function Toolbar({
  pressed,
  disabled,
  onCommand,
  withMap = false,
  testID = 'rich-text-toolbar',
}: {
  /** Commands that are on at the selection. */
  pressed: Partial<Record<ToolbarCommand, boolean>>;
  disabled?: boolean;
  onCommand: (command: ToolbarCommand) => void;
  /** Show the "Map" button (content pages only, feature 011 FR-023). */
  withMap?: boolean;
  testID?: string;
}) {
  const { t } = useTranslation();
  const commands = withMap ? [...TOOLBAR_COMMANDS, 'map' as const] : TOOLBAR_COMMANDS;
  const [active, setActive] = useState(0);
  const focusAfterRender = useRef<number | null>(null);
  const buttons = useRef<Array<{ focus?: () => void } | null>>([]);

  useEffect(() => {
    if (focusAfterRender.current === null) return;
    buttons.current[focusAfterRender.current]?.focus?.();
    focusAfterRender.current = null;
  }, [active]);

  const onKeyDown = (event: KeyEventLike) => {
    const key = event.nativeEvent?.key ?? event.key;
    const next = nextToolbarIndex(key, active, commands.length);
    if (next === null) return;
    event.preventDefault?.();
    focusAfterRender.current = next;
    setActive(next);
    buttons.current[next]?.focus?.();
  };

  const web = Platform.OS === 'web';
  return (
    <View
      testID={testID}
      role="toolbar"
      aria-label={t('richText.toolbar.label')}
      accessibilityLabel={t('richText.toolbar.label')}
      className="flex-row flex-wrap gap-1"
      {...({ onKeyDown } as object)}
    >
      {commands.map((command, index) => {
        const on = Boolean(pressed[command]);
        const name = command === 'map' ? t('mapBlock.toolbar') : t(`richText.toolbar.${command}`);
        return (
          <Pressable
            key={command}
            ref={(node) => {
              buttons.current[index] = node as unknown as { focus?: () => void } | null;
            }}
            testID={`toolbar-${command}`}
            role="button"
            accessibilityLabel={name}
            aria-label={name}
            {...(web
              ? ({ 'aria-pressed': on } as object)
              : { accessibilityState: { selected: on, disabled: Boolean(disabled) } })}
            disabled={disabled}
            onPress={() => onCommand(command)}
            onFocus={() => setActive(index)}
            {...({ tabIndex: index === active ? 0 : -1 } as object)}
            className={cn(
              'border-input-border min-h-9 min-w-9 items-center justify-center rounded-md border px-2',
              on ? 'bg-primary border-primary' : 'bg-surface',
              disabled && 'opacity-50',
            )}
          >
            <Icon
              as={ICONS[command]}
              className={cn('size-4', on ? 'text-on-primary' : 'text-ink')}
            />
          </Pressable>
        );
      })}
    </View>
  );
}
