import { afterEach, beforeAll, beforeEach, describe, expect, it, jest } from '@jest/globals';
import { PortalHost } from '@rn-primitives/portal';
import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { useState } from 'react';
import { Platform, TextInput } from 'react-native';
import { ApiError } from '@iris/api-client';

// Feature 007 (T081, US6): the rich-text editor, its toolbar, dialogs, conflict panel, and the
// public renderer. The upload route, clipboard, file picker, and layout hooks are fakes; the
// converter, commands, and renderer are real.
const mockUpload = jest.fn<(input: unknown) => Promise<unknown>>();
const mockCopy = jest.fn<(text: string) => Promise<boolean>>();
const mockGuard = jest.fn<(dirty: boolean) => void>();
let mockLanguages: string[] = ['fr', 'en'];
let mockWide = true;
let mockFile: { name: string; type: string; size: number; uri: string } = {
  name: 'a.png',
  type: 'image/png',
  size: 1000,
  uri: 'file:///a.png',
};

jest.mock('../../src/features/studio-profile/api', () => ({
  presentationClient: () => ({ uploadMedia: mockUpload }),
}));
jest.mock('expo-clipboard', () => ({ setStringAsync: (text: string) => mockCopy(text) }));
jest.mock('../../src/i18n/content-languages', () => ({
  useContentLanguages: () => mockLanguages,
}));
jest.mock('../../src/ui/page-header', () => ({ useIsWide: () => mockWide }));
jest.mock('../../src/features/admin/form', () => ({
  useUnsavedChangesGuard: (dirty: boolean) => mockGuard(dirty),
}));
jest.mock('../../src/features/public-catalog/studio-context', () => ({
  usePublicStudio: () => ({ timeZone: 'Europe/Paris', currency: 'EUR' }),
}));
jest.mock('../../src/features/studio-profile/file-picker', () => {
  const { Button } =
    jest.requireActual<typeof import('../../src/ui/button')>('../../src/ui/button');
  const { Text } = jest.requireActual<typeof import('../../src/ui/text')>('../../src/ui/text');
  return {
    FilePicker: ({ label, onPick }: { label: string; onPick: (file: unknown) => void }) => (
      <Button onPress={() => onPick(mockFile)}>
        <Text>{label}</Text>
      </Button>
    ),
  };
});

jest.mock('expo-router', () => ({ router: { push: jest.fn() } }));
import {
  RichTextEditor,
  richTextIssues,
  type RichTextValue,
} from '../../src/features/rich-text/editor';
import { RichText } from '../../src/features/public-catalog/rich-text';
import { formatDateTime } from '../../src/i18n/format';
import { initI18n } from '../../src/i18n';
import { setLanguage } from '../../src/preferences/language';
import type { KeyValueStorage } from '../../src/preferences/storage';

const memory: KeyValueStorage = { getItem: () => null, setItem: () => undefined };
const originalOS = Platform.OS;
const setOS = (os: string) =>
  Object.defineProperty(Platform, 'OS', { configurable: true, get: () => os });

beforeAll(async () => {
  await initI18n('fr');
  await setLanguage('en', memory);
});

beforeEach(() => {
  mockLanguages = ['fr', 'en'];
  mockWide = true;
  mockFile = { name: 'a.png', type: 'image/png', size: 1000, uri: 'file:///a.png' };
  mockUpload.mockReset().mockResolvedValue({ id: 'm1', altText: { fr: 'x', en: null } });
  mockCopy.mockReset().mockResolvedValue(true);
  mockGuard.mockReset();
});

afterEach(() => {
  setOS(originalOS);
  jest.restoreAllMocks();
});

const EMPTY: RichTextValue = { fr: '', en: '' };
let lastValue: RichTextValue = EMPTY;

function Harness({
  initial = EMPTY,
  conflict,
  onLoadLatest,
}: {
  initial?: RichTextValue;
  conflict?: ApiError | null;
  onLoadLatest?: () => void;
}) {
  const [value, setValue] = useState(initial);
  lastValue = value;
  return (
    <>
      <RichTextEditor
        value={value}
        onChange={(next) => {
          lastValue = next;
          setValue(next);
        }}
        conflict={conflict}
        onLoadLatest={onLoadLatest}
      />
      <PortalHost />
    </>
  );
}

const area = (lang: 'fr' | 'en' = 'fr') => screen.getByTestId(`body-${lang}`);
const typeIn = async (text: string, lang: 'fr' | 'en' = 'fr') =>
  await fireEvent.changeText(area(lang), text);
const select = async (start: number, end = start, lang: 'fr' | 'en' = 'fr') =>
  await fireEvent(area(lang), 'selectionChange', { nativeEvent: { selection: { start, end } } });
const press = async (command: string) => fireEvent.press(screen.getByTestId(`toolbar-${command}`));
const focused = (spy: jest.SpiedFunction<() => void>) =>
  spy.mock.contexts.map((c) => (c as { props: { testID?: string } }).props.testID);

describe('Toolbar', () => {
  it.each([
    ['h2', 'Titre', 0, 0, '## Titre'],
    ['h3', 'Titre', 0, 0, '### Titre'],
    ['bold', 'un mot', 3, 6, 'un **mot**'],
    ['italic', 'un mot', 3, 6, 'un *mot*'],
    ['ul', 'a\nb', 0, 3, '- a\n- b'],
    ['ol', 'a\nb', 0, 3, '1. a\n2. b'],
  ])('%s edits the selected text', async (command, text, start, end, expected) => {
    await render(<Harness />);
    await typeIn(text);
    await select(start, end);
    await press(command);
    expect(area().props.value).toBe(expected);
  });

  it('turns a heading off again and passes the HTML to the form', async () => {
    await render(<Harness />);
    await typeIn('## Titre');
    await select(0);
    await press('h2');
    expect(area().props.value).toBe('Titre');
    await press('h3');
    expect(lastValue.fr).toBe('<h3>Titre</h3>');
  });

  it('inserts a link from its dialog', async () => {
    await render(<Harness />);
    await typeIn('Voir ici');
    await select(5, 8);
    await press('link');
    await fireEvent.changeText(screen.getByTestId('link-url'), 'https://example.org/a');
    await fireEvent.press(screen.getByTestId('link-insert'));
    expect(area().props.value).toContain('[ici](https://example.org/a)');
    expect(lastValue.fr).toContain('<a href="https://example.org/a"');
    expect(screen.queryByTestId('link-dialog')).toBeNull();
  });

  it('uploads and inserts an image with its alternative text', async () => {
    await render(<Harness />);
    await press('image');
    await fireEvent.press(screen.getByText('Choose an image'));
    await fireEvent.changeText(screen.getByTestId('image-alt-fr'), 'La salle');
    await fireEvent.changeText(screen.getByTestId('image-alt-en'), 'The room');
    await fireEvent.press(screen.getByTestId('image-insert'));
    await waitFor(() => expect(area().props.value).toBe('![La salle](media:m1)'));
    expect(mockUpload).toHaveBeenCalledWith(
      expect.objectContaining({ altText: 'La salle', altTextEn: 'The room' }),
    );
    expect(lastValue.fr).toContain('data-media-id="m1"');
  });

  it('places the English alt text in the English body, falling back to the French one', async () => {
    await render(<Harness />);
    await fireEvent(area('en'), 'focus');
    await press('image');
    await fireEvent.press(screen.getByText('Choose an image'));
    await fireEvent.changeText(screen.getByTestId('image-alt-fr'), 'La salle');
    await fireEvent.press(screen.getByTestId('image-insert'));
    await waitFor(() => expect(area('en').props.value).toBe('![La salle](media:m1)'));
    expect(area('fr').props.value).toBe('');
  });
});

describe('Keyboard and screen readers (FR-027)', () => {
  it('is one tab stop with role toolbar and translated names', async () => {
    await render(<Harness />);
    const toolbar = screen.getByTestId('rich-text-toolbar');
    expect(toolbar.props.role).toBe('toolbar');
    const names = ['h2', 'h3', 'bold', 'italic', 'ul', 'ol', 'link', 'image'].map(
      (c) => screen.getByTestId(`toolbar-${c}`).props.accessibilityLabel,
    );
    expect(names).toEqual([
      'Heading 2',
      'Heading 3',
      'Bold',
      'Italic',
      'Bulleted list',
      'Numbered list',
      'Link',
      'Image',
    ]);
    const stops = ['h2', 'h3', 'bold', 'italic', 'ul', 'ol', 'link', 'image'].map(
      (c) => screen.getByTestId(`toolbar-${c}`).props.tabIndex,
    );
    expect(stops).toEqual([0, -1, -1, -1, -1, -1, -1, -1]);
  });

  it('moves with the arrow keys, Home, and End', async () => {
    await render(<Harness />);
    const toolbar = screen.getByTestId('rich-text-toolbar');
    const key = async (name: string) =>
      await fireEvent(toolbar, 'keyDown', {
        nativeEvent: { key: name },
        preventDefault: jest.fn(),
      });
    const stop = () =>
      ['h2', 'h3', 'bold', 'italic', 'ul', 'ol', 'link', 'image'].find(
        (c) => screen.getByTestId(`toolbar-${c}`).props.tabIndex === 0,
      );
    await key('ArrowRight');
    expect(stop()).toBe('h3');
    await key('ArrowRight');
    expect(stop()).toBe('bold');
    await key('ArrowLeft');
    expect(stop()).toBe('h3');
    await key('End');
    expect(stop()).toBe('image');
    await key('ArrowRight');
    expect(stop()).toBe('h2');
    await key('End');
    await key('Home');
    expect(stop()).toBe('h2');
  });

  it('shows the on/off state as aria-pressed on web and follows the selection', async () => {
    setOS('web');
    await render(<Harness initial={{ fr: '<p>un <strong>mot</strong> fin</p>', en: '' }} />);
    const bold = () => screen.getByTestId('toolbar-bold').props['aria-pressed'];
    await select(8);
    expect(bold()).toBe(true);
    await select(0);
    expect(bold()).toBe(false);
  });

  it('shows the on/off state as accessibilityState.selected on Android', async () => {
    setOS('android');
    await render(<Harness initial={{ fr: '<p>un <strong>mot</strong> fin</p>', en: '' }} />);
    const bold = () => screen.getByTestId('toolbar-bold').props.accessibilityState.selected;
    await select(8);
    expect(bold()).toBe(true);
    await select(1);
    expect(bold()).toBe(false);
  });

  it('runs the web shortcuts', async () => {
    setOS('web');
    await render(<Harness />);
    const keyPress = async (key: string, extra: object = { ctrlKey: true }) => {
      const preventDefault = jest.fn();
      await fireEvent(area(), 'keyPress', { nativeEvent: { key, ...extra }, preventDefault });
      return preventDefault;
    };
    await typeIn('mot');
    await select(0, 3);
    const prevented = await keyPress('b');
    expect(prevented).toHaveBeenCalled();
    expect(area().props.value).toBe('**mot**');
    await select(2, 5);
    await keyPress('i', { metaKey: true });
    expect(area().props.value).toBe('***mot***');
    await keyPress('z');
    expect(area().props.value).toBe('**mot**');
    await keyPress('z', { ctrlKey: true, shiftKey: true });
    expect(area().props.value).toBe('***mot***');
    await keyPress('k');
    expect(screen.getByTestId('link-dialog')).toBeTruthy();
  });

  it('ignores the shortcuts off the web', async () => {
    setOS('android');
    await render(<Harness />);
    await typeIn('mot');
    await select(0, 3);
    await fireEvent(area(), 'keyPress', { nativeEvent: { key: 'b', ctrlKey: true } });
    expect(area().props.value).toBe('mot');
  });

  it('names the editing areas', async () => {
    await render(<Harness />);
    expect(area('fr').props.accessibilityLabel).toBe('Body (French)');
    expect(area('en').props.accessibilityLabel).toBe('Body (English)');
  });

  it('labels the link dialog fields, focuses the first, and returns focus to the text', async () => {
    const focus = jest.spyOn(TextInput.prototype as unknown as { focus: () => void }, 'focus');
    await render(<Harness />);
    await press('link');
    expect(screen.getByLabelText('Web address')).toBeTruthy();
    expect(screen.getByLabelText('Link text (optional)')).toBeTruthy();
    expect(focused(focus)).toContain('link-url');
    focus.mockClear();
    await fireEvent.press(screen.getByTestId('link-cancel'));
    expect(screen.queryByTestId('link-dialog')).toBeNull();
    expect(focused(focus)).toEqual(['body-fr']);
  });

  it('announces a link error next to its field', async () => {
    await render(<Harness />);
    await press('link');
    await fireEvent.changeText(screen.getByTestId('link-url'), 'http://example.org');
    await fireEvent.press(screen.getByTestId('link-insert'));
    const error = screen.getByTestId('link-error');
    expect(error.props.role).toBe('alert');
    expect(screen.getByTestId('link-url').props['aria-invalid']).toBe(true);
    expect(area().props.value).toBe('');
  });

  it('focuses the French alt text when the image dialog opens and returns focus on close', async () => {
    const focus = jest.spyOn(TextInput.prototype as unknown as { focus: () => void }, 'focus');
    await render(<Harness />);
    await press('image');
    expect(screen.getByLabelText(/^Alternative text \(French\)/)).toBeTruthy();
    expect(screen.getByLabelText(/^Alternative text \(English\)/)).toBeTruthy();
    expect(focused(focus)).toContain('image-alt-fr');
    focus.mockClear();
    await fireEvent.press(screen.getByTestId('image-cancel'));
    expect(focused(focus)).toEqual(['body-fr']);
  });
});

describe('Images (FR-027b)', () => {
  it('requires the French alt text, announces the error next to it, and keeps English optional', async () => {
    await render(<Harness />);
    await press('image');
    await fireEvent.press(screen.getByText('Choose an image'));
    await fireEvent.press(screen.getByTestId('image-insert'));
    expect(mockUpload).not.toHaveBeenCalled();
    expect(screen.getByTestId('image-alt-error').props.role).toBe('alert');
    expect(screen.getByTestId('image-alt-fr').props['aria-required']).toBe(true);
    expect(screen.getByTestId('image-alt-en').props['aria-required']).toBeUndefined();
    await fireEvent.changeText(screen.getByTestId('image-alt-fr'), 'La salle');
    await fireEvent.press(screen.getByTestId('image-insert'));
    await waitFor(() => expect(mockUpload).toHaveBeenCalledTimes(1));
    expect(mockUpload.mock.calls[0][0]).toEqual(
      expect.objectContaining({ altText: 'La salle', altTextEn: undefined }),
    );
  });

  it('has no English alt field while English is off', async () => {
    mockLanguages = ['fr'];
    await render(<Harness />);
    await press('image');
    expect(screen.queryByTestId('image-alt-en')).toBeNull();
  });

  it('flags an image without alt text', () => {
    expect(richTextIssues({ fr: '<p><img data-media-id="m1" alt=""></p>', en: '' })).toEqual({
      invalidLink: null,
      imageAltMissing: true,
    });
  });
});

describe('Links (FR-030)', () => {
  it.each([
    'http://example.org',
    'javascript:alert(1)',
    'ftp://example.org',
    '//example.org',
    'example.org',
  ])('flags %s in the editor', async (url) => {
    await render(<Harness />);
    await typeIn(`[x](${url})`);
    expect(screen.getByTestId('link-issue').props.role).toBe('alert');
    expect(richTextIssues({ fr: `<p><a href="${url}">x</a></p>`, en: '' }).invalidLink).toBeNull();
  });

  it.each(['https://example.org', 'mailto:a@example.org', 'tel:+33123456789', '/about'])(
    'accepts %s',
    async (url) => {
      await render(<Harness />);
      await typeIn(`[x](${url})`);
      expect(screen.queryByTestId('link-issue')).toBeNull();
    },
  );
});

describe('Languages', () => {
  it('shows French and English side by side on wide screens', async () => {
    await render(<Harness />);
    expect(area('fr')).toBeTruthy();
    expect(area('en')).toBeTruthy();
    expect(screen.queryByTestId('lang-toggle-fr')).toBeNull();
  });

  it('toggles between the languages on phones', async () => {
    mockWide = false;
    await render(<Harness />);
    expect(area('fr')).toBeTruthy();
    expect(screen.queryByTestId('body-en')).toBeNull();
    await fireEvent.press(screen.getByTestId('lang-toggle-en'));
    expect(area('en')).toBeTruthy();
    expect(screen.queryByTestId('body-fr')).toBeNull();
  });

  it.each([true, false])('shows only French while English is off (wide: %s)', async (wide) => {
    mockWide = wide;
    mockLanguages = ['fr'];
    await render(<Harness />);
    expect(area('fr')).toBeTruthy();
    expect(screen.queryByTestId('body-en')).toBeNull();
    expect(screen.queryByTestId('lang-toggle-en')).toBeNull();
  });

  it('keeps the other language untouched when one is edited (SC-006)', async () => {
    const english = '<p>Hello <em>there</em></p>';
    await render(<Harness initial={{ fr: '<p>Bonjour</p>', en: english }} />);
    await typeIn('Salut');
    expect(lastValue).toEqual({ fr: '<p>Salut</p>', en: english });
  });
});

describe('Preview (FR-028)', () => {
  it('renders the public text in each shown language', async () => {
    await render(<Harness initial={{ fr: '<h2>Titre</h2>', en: '<p>Hello</p>' }} />);
    await fireEvent.press(screen.getByTestId('preview-toggle'));
    expect(screen.getByTestId('preview-fr')).toBeTruthy();
    expect(screen.getByText('Titre')).toBeTruthy();
    expect(screen.getByText('Hello')).toBeTruthy();
    expect(screen.queryByTestId('body-fr')).toBeNull();
    await fireEvent.press(screen.getByTestId('preview-toggle'));
    expect(area('fr').props.value).toBe('## Titre');
  });

  it('previews the chosen language only on phones', async () => {
    mockWide = false;
    await render(<Harness initial={{ fr: '<p>Bonjour</p>', en: '<p>Hello</p>' }} />);
    await fireEvent.press(screen.getByTestId('lang-toggle-en'));
    await fireEvent.press(screen.getByTestId('preview-toggle'));
    expect(screen.getByText('Hello')).toBeTruthy();
    expect(screen.queryByText('Bonjour')).toBeNull();
  });
});

describe('Save conflict (FR-029)', () => {
  const conflict = new ApiError('stale', 412, {
    code: 'content_version_conflict',
    changedAt: '2026-10-23T10:30:00Z',
    changedBy: { displayName: 'Camille' },
  });

  it('names who changed the text and when, and keeps the text', async () => {
    await render(<Harness initial={{ fr: '<p>Mon texte</p>', en: '' }} conflict={conflict} />);
    const when = formatDateTime('2026-10-23T10:30:00Z', 'en', 'Europe/Paris');
    expect(screen.getByTestId('conflict-message').props.children).toBe(
      `Changed by Camille on ${when}.`,
    );
    expect(area().props.value).toBe('Mon texte');
  });

  it('says "another staff member" when the person is unknown', async () => {
    const unknown = new ApiError('stale', 412, {
      code: 'content_version_conflict',
      changedAt: '2026-10-23T10:30:00Z',
      changedBy: { displayName: null },
    });
    await render(<Harness conflict={unknown} />);
    expect(screen.getByTestId('conflict-message').props.children).toContain(
      'Changed by another staff member on',
    );
  });

  it('copies the unsaved text to the clipboard', async () => {
    await render(<Harness initial={{ fr: '<p>Mon texte</p>', en: '' }} conflict={conflict} />);
    await fireEvent.press(screen.getByText('Copy my text'));
    expect(mockCopy).toHaveBeenCalledTimes(1);
    expect(mockCopy.mock.calls[0][0]).toContain('Mon texte');
    expect(await screen.findByText('Your text was copied.')).toBeTruthy();
  });

  it('loads the latest version only after a confirmation', async () => {
    const load = jest.fn();
    await render(<Harness conflict={conflict} onLoadLatest={load} />);
    await fireEvent.press(screen.getByTestId('conflict-load'));
    expect(load).not.toHaveBeenCalled();
    expect(screen.getByText('Your unsaved text will be lost.')).toBeTruthy();
    await fireEvent.press(screen.getByText('Replace with the latest version'));
    expect(load).toHaveBeenCalledTimes(1);
  });

  it('replaces the text when the screen passes a new value', async () => {
    function Reload() {
      const [value, setValue] = useState<RichTextValue>({ fr: '<p>Ancien</p>', en: '' });
      return (
        <>
          <RichTextEditor
            value={value}
            onChange={setValue}
            conflict={conflict}
            onLoadLatest={() => setValue({ fr: '<p>Dernier</p>', en: '' })}
          />
          <PortalHost />
        </>
      );
    }
    await render(<Reload />);
    await fireEvent.press(screen.getByTestId('conflict-load'));
    await fireEvent.press(screen.getByText('Replace with the latest version'));
    await waitFor(() => expect(area().props.value).toBe('Dernier'));
  });
});

describe('Leaving (FR-032)', () => {
  it('warns only once the text differs from the saved one', async () => {
    await render(<Harness initial={{ fr: '<p>Bonjour</p>', en: '' }} />);
    expect(mockGuard).toHaveBeenLastCalledWith(false);
    await typeIn('Bonjour à tous');
    expect(mockGuard).toHaveBeenLastCalledWith(true);
    await typeIn('Bonjour');
    expect(mockGuard).toHaveBeenLastCalledWith(false);
  });
});

describe('Upload errors', () => {
  const choose = async (file: Partial<typeof mockFile>) => {
    mockFile = { ...mockFile, ...file };
    await render(<Harness initial={{ fr: '<p>Mon texte</p>', en: '' }} />);
    await press('image');
    await fireEvent.press(screen.getByText('Choose an image'));
  };
  const error = () => screen.getByTestId('image-file-error').props.children;

  it('refuses a wrong type with its own message and keeps the text', async () => {
    await choose({ type: 'application/pdf' });
    expect(error()).toBe(
      'This file is not an accepted image. Accepted formats are JPEG, PNG, and WebP.',
    );
    expect(area().props.value).toBe('Mon texte');
  });

  it('refuses a file that is too large', async () => {
    await choose({ size: 6 * 1024 * 1024 });
    expect(error()).toBe('This image is too large. The default limit is 5 MB.');
    expect(area().props.value).toBe('Mon texte');
  });

  it('refuses an unreadable file', async () => {
    await choose({ size: 0 });
    expect(error()).toBe('This file could not be read as an image. Choose another one.');
  });

  it('shows the server refusal and keeps the text', async () => {
    mockUpload.mockRejectedValue(new ApiError('too large', 413, { code: 'media.too_large' }));
    await choose({});
    await fireEvent.changeText(screen.getByTestId('image-alt-fr'), 'La salle');
    await fireEvent.press(screen.getByTestId('image-insert'));
    await waitFor(() => expect(mockUpload).toHaveBeenCalled());
    expect(
      await screen.findByText('This image is too large. The default limit is 5 MB.'),
    ).toBeTruthy();
    expect(area().props.value).toBe('Mon texte');
  });

  it('reports an undecodable image from the server as unreadable', async () => {
    mockUpload.mockRejectedValue(new ApiError('bad type', 415, { code: 'media.type' }));
    await choose({});
    await fireEvent.changeText(screen.getByTestId('image-alt-fr'), 'La salle');
    await fireEvent.press(screen.getByTestId('image-insert'));
    expect(
      await screen.findByText('This file could not be read as an image. Choose another one.'),
    ).toBeTruthy();
  });
});

describe('Public renderer (public-catalog/rich-text.tsx)', () => {
  it('renders headings, emphasis, and lists natively', async () => {
    await render(
      <RichText
        value={{
          fr: '<h2>Titre</h2><h3>Sous</h3><p>un <strong>gras</strong> et <em>italique</em></p><ul><li>a</li><li>b</li></ul><ol><li>un</li></ol>',
          en: null,
        }}
      />,
    );
    const headings = screen.getAllByRole('heading');
    expect(headings.map((h) => h.props['aria-level'])).toEqual(['2', '3']);
    expect(screen.getByText('Titre')).toBeTruthy();
    expect(screen.getAllByTestId('rich-list')).toHaveLength(2);
    expect(screen.getAllByTestId('rich-list-item')).toHaveLength(3);
  });

  it('opens external links in a new tab with a hint for assistive technology and rel', async () => {
    setOS('web');
    await render(
      <RichText value={{ fr: '<p><a href="https://example.org/x">Le site</a></p>', en: null }} />,
    );
    const link = screen.getByRole('link');
    expect(link.props.href).toBe('https://example.org/x');
    expect(link.props.hrefAttrs).toEqual({ target: '_blank', rel: 'noopener noreferrer' });
    expect(link.props.accessibilityLabel).toBe('Le site, opens in a new tab');
  });

  it('keeps site links in the same tab', async () => {
    setOS('web');
    await render(<RichText value={{ fr: '<p><a href="/a-propos">Qui</a></p>', en: null }} />);
    const link = screen.getByRole('link');
    expect(link.props.href).toBe('/a-propos');
    expect(link.props.hrefAttrs).toBeUndefined();
    expect(link.props.accessibilityLabel).toBe('Qui');
  });

  it('draws images through Photo with the alt text of the language shown', async () => {
    const html = (alt: string) => `<p><img data-media-id="m1" alt="${alt}"></p>`;
    await render(<RichText value={{ fr: html('La salle'), en: html('The room') }} />);
    expect(screen.getByLabelText('The room')).toBeTruthy();
    expect(screen.queryByLabelText('La salle')).toBeNull();
  });

  it('uses the French alt text for a French-only text', async () => {
    await render(
      <RichText value={{ fr: '<p><img data-media-id="m1" alt="La salle"></p>', en: null }} />,
    );
    expect(screen.getByLabelText('La salle')).toBeTruthy();
  });

  it('falls back to plain text for anything else', async () => {
    await render(
      <RichText
        value={{
          fr: '<div>Bonjour <script>alert(1)</script><blockquote>citation</blockquote></div>',
          en: null,
        }}
      />,
    );
    expect(screen.getByText(/Bonjour/)).toBeTruthy();
    expect(screen.getByText(/citation/)).toBeTruthy();
    expect(screen.queryByText(/alert/)).toBeNull();
  });

  it('shows text with no markup as paragraphs', async () => {
    await render(<RichText value={{ fr: 'Un\n\nDeux', en: null }} />);
    expect(screen.getByText('Un')).toBeTruthy();
    expect(screen.getByText('Deux')).toBeTruthy();
  });

  it('tags French text shown in English', async () => {
    await render(<RichText value={{ fr: '<p>Bonjour</p>', en: null }} />);
    expect(screen.getByText('Available in French only')).toBeTruthy();
  });
});
