import { afterEach, beforeAll, beforeEach, describe, expect, it, jest } from '@jest/globals';
import { act, fireEvent, render, renderHook, screen } from '@testing-library/react-native';
import { AccessibilityInfo } from 'react-native';
import { ApiError, type AppearanceEditor, type Footer, type MenuEntry } from '@iris/api-client';

// Feature 007 (T126, US12): the Header and Footer tabs of the Appearance editor: custom labels,
// external links, the announcement, footer text, columns, links, social links, toggles, the
// locked links, keyboard reordering (FR-087a), field errors, and the 412 conflict. The rich-text
// editor is a stub (its own suite is rich-text-editor.test.tsx); the tabs and hook are real.
jest.mock('../../src/features/appearance/api', () => ({ appearanceClient: () => null }));
jest.mock('../../src/i18n/content-languages', () => ({
  ...jest.requireActual<object>('../../src/i18n/content-languages'),
  useContentLanguages: () => ['fr', 'en'],
}));
jest.mock('../../src/features/rich-text/editor', () => {
  const { TextInput } = jest.requireActual<typeof import('react-native')>('react-native');
  return {
    RichTextEditor: ({
      value,
      onChange,
    }: {
      value: { fr: string; en: string };
      onChange: (next: { fr: string; en: string }) => void;
    }) => (
      <TextInput
        testID="footer-text-editor"
        value={value.fr}
        onChangeText={(fr) => onChange({ ...value, fr })}
      />
    ),
  };
});

import { FooterTab } from '../../src/features/appearance/footer-tab';
import { HeaderTab } from '../../src/features/appearance/header-tab';
import {
  AUTOSAVE_DELAY_MS,
  useAppearanceEditor,
} from '../../src/features/appearance/use-appearance-editor';
import { initI18n } from '../../src/i18n';
import { setLanguage } from '../../src/preferences/language';
import type { KeyValueStorage } from '../../src/preferences/storage';

const memory: KeyValueStorage = { getItem: () => null, setItem: () => undefined };

beforeAll(async () => {
  await initI18n();
  await setLanguage('en', memory);
});

const MENU: MenuEntry[] = [
  { kind: 'route', id: 'home', visible: true, locked: true },
  { kind: 'route', id: 'schedule', visible: true, locked: true },
  { kind: 'route', id: 'teachers', visible: true, locked: false },
  {
    kind: 'external',
    id: 'e1',
    visible: true,
    locked: false,
    url: 'https://blog.test',
    label: { fr: 'Blog', en: null },
  },
];

async function header(props: Partial<React.ComponentProps<typeof HeaderTab>> = {}) {
  const onMenuChange = jest.fn();
  const onAnnouncementChange = jest.fn();
  const view = await render(
    <HeaderTab
      menu={MENU}
      onMenuChange={onMenuChange}
      announcement={null}
      onAnnouncementChange={onAnnouncementChange}
      problem={null}
      {...props}
    />,
  );
  return { onMenuChange, onAnnouncementChange, view };
}

describe('header tab', () => {
  it('sets a custom label per language and clears it back to the default', async () => {
    const { onMenuChange } = await header();
    await fireEvent.changeText(screen.getByLabelText('Label of Teachers (French)'), 'Profs');
    expect(onMenuChange).toHaveBeenLastCalledWith([
      MENU[0],
      MENU[1],
      { ...MENU[2], label: { fr: 'Profs', en: null } },
      MENU[3],
    ]);
    await fireEvent.changeText(screen.getByLabelText('Label of Teachers (English)'), 'Teachers!');
    expect(onMenuChange).toHaveBeenLastCalledWith([
      MENU[0],
      MENU[1],
      { ...MENU[2], label: { fr: '', en: 'Teachers!' } },
      MENU[3],
    ]);
  });

  it('removes the custom label when both languages are emptied', async () => {
    const menu = MENU.map((e) =>
      e.id === 'teachers' ? { ...e, label: { fr: 'Profs', en: null } } : e,
    );
    const { onMenuChange } = await header({ menu });
    await fireEvent.changeText(screen.getByLabelText('Label of Teachers (French)'), '');
    expect(onMenuChange).toHaveBeenLastCalledWith([
      MENU[0],
      MENU[1],
      { ...MENU[2], label: null },
      MENU[3],
    ]);
  });

  it('adds an external link only with a label and an address, and removes one', async () => {
    const { onMenuChange } = await header();
    const add = screen.getByRole('button', { name: 'Add the link' });
    expect(add).toBeDisabled();
    await fireEvent.changeText(screen.getByLabelText('New link label (French)'), 'Shop');
    await fireEvent.changeText(screen.getByLabelText('New link address'), 'https://shop.test');
    await fireEvent.press(screen.getByRole('button', { name: 'Add the link' }));
    expect(onMenuChange).toHaveBeenLastCalledWith([
      ...MENU,
      {
        kind: 'external',
        id: expect.stringMatching(/^[0-9a-f-]{36}$/),
        visible: true,
        locked: false,
        url: 'https://shop.test',
        label: { fr: 'Shop', en: null },
      },
    ]);
    await fireEvent.press(screen.getByLabelText('Remove Blog'));
    expect(onMenuChange).toHaveBeenLastCalledWith(MENU.slice(0, 3));
  });

  it('stops adding at six external links', async () => {
    const externals = Array.from(
      { length: 6 },
      (_, i): MenuEntry => ({
        kind: 'external',
        id: `e${i}`,
        visible: true,
        locked: false,
        url: 'https://x.test',
        label: { fr: `L${i}`, en: null },
      }),
    );
    await header({ menu: [...MENU.slice(0, 3), ...externals] });
    expect(screen.getByRole('button', { name: 'Add the link' })).toBeDisabled();
    expect(screen.getByText('At most 6 external links.')).toBeTruthy();
  });

  it('edits the announcement: text, link, and dates', async () => {
    const { onAnnouncementChange } = await header();
    await fireEvent.changeText(screen.getByLabelText('Announcement (French)'), 'Fermé lundi');
    expect(onAnnouncementChange).toHaveBeenLastCalledWith({
      text: { fr: 'Fermé lundi', en: null },
      url: null,
      startsOn: null,
      endsOn: null,
    });
  });

  it('keeps the other announcement fields and removes it when everything is empty', async () => {
    const announcement = {
      text: { fr: 'Hello', en: null },
      url: 'https://a.test',
      startsOn: '2026-11-01',
      endsOn: null,
    };
    const { onAnnouncementChange } = await header({ announcement });
    await fireEvent.changeText(screen.getByLabelText('Announcement link'), '/news');
    expect(onAnnouncementChange).toHaveBeenLastCalledWith({ ...announcement, url: '/news' });
    await fireEvent.changeText(screen.getByLabelText('Show until (YYYY-MM-DD)'), '2026-11-30');
    expect(onAnnouncementChange).toHaveBeenLastCalledWith({
      ...announcement,
      endsOn: '2026-11-30',
    });
  });

  it('removes the announcement when the text and the other fields are cleared', async () => {
    const { onAnnouncementChange } = await header({
      announcement: { text: { fr: 'Hi', en: null }, url: null, startsOn: null, endsOn: null },
    });
    await fireEvent.changeText(screen.getByLabelText('Announcement (French)'), '');
    expect(onAnnouncementChange).toHaveBeenLastCalledWith(null);
  });

  it('reorders menu entries by name, disabled at the ends, announcing the new position', async () => {
    const announce = jest
      .spyOn(AccessibilityInfo, 'announceForAccessibility')
      .mockImplementation(() => undefined);
    const { onMenuChange } = await header();
    expect(screen.getByLabelText('Move Home up')).toBeDisabled();
    expect(screen.getByLabelText('Move Blog down')).toBeDisabled();
    await fireEvent.press(screen.getByLabelText('Move Blog up'));
    expect(onMenuChange).toHaveBeenLastCalledWith([MENU[0], MENU[1], MENU[3], MENU[2]]);
    expect(announce).toHaveBeenLastCalledWith('Blog moved to position 3 of 4');
  });

  it('shows each refusal next to its field with a translated message', async () => {
    const problems: Array<[string, string, string]> = [
      ['label_too_long', 'menu[2].label.fr', 'This text is too long.'],
      ['link_scheme_not_allowed', 'menu[3].url', 'Use an https:// address'],
      ['link_scheme_not_allowed', 'announcement.url', 'Use an https:// address'],
      [
        'announcement_dates_invalid',
        'announcement.endsOn',
        'The end date cannot be before the start date.',
      ],
      ['too_many_items', 'menu', 'Too many items'],
    ];
    for (const [code, field, text] of problems) {
      const { view } = await header({
        problem: { code, field },
        announcement: { text: { fr: 'x', en: null }, url: null, startsOn: null, endsOn: null },
      });
      expect(
        screen.getAllByText(new RegExp(text.replace(/[.()]/g, '\\$&'))).length,
      ).toBeGreaterThan(0);
      await view.unmount();
    }
  });
});

const FOOTER: Footer = {
  text: { fr: '<p>Bienvenue</p>', en: null },
  columns: [
    {
      title: { fr: 'Studio', en: null },
      links: [
        { kind: 'external', url: 'https://a.test', label: { fr: 'A', en: null } },
        { kind: 'external', url: 'https://b.test', label: { fr: 'B', en: null } },
      ],
    },
    { title: { fr: 'Aide', en: null }, links: [] },
  ],
  social: [{ network: 'instagram', url: 'https://instagram.com/x' }],
  showAddress: true,
  showContact: false,
  showHours: false,
};

const PAGES = [
  { id: 'p1', label: { fr: 'Tarifs', en: null } },
  { id: 'p2', label: { fr: 'Contact', en: null } },
];

async function footer(props: Partial<React.ComponentProps<typeof FooterTab>> = {}) {
  const onChange = jest.fn();
  const view = await render(
    <FooterTab footer={FOOTER} pages={PAGES} onChange={onChange} problem={null} {...props} />,
  );
  return { onChange, view };
}

describe('FooterTab studio-info defaults without a stored footer (user, 2026-11-06)', () => {
  it('shows the public footer defaults: address and contact on, hours off', async () => {
    await footer({ footer: null });
    expect(screen.getByLabelText('Show the address')).toBeChecked();
    expect(screen.getByLabelText('Show the contact details')).toBeChecked();
    expect(screen.getByLabelText('Show the opening hours')).not.toBeChecked();
  });

  it('keeps the other defaults explicit when one switch is changed', async () => {
    const { onChange } = await footer({ footer: null });
    await fireEvent(screen.getByLabelText('Show the opening hours'), 'onCheckedChange', true);
    expect(onChange).toHaveBeenLastCalledWith({
      showAddress: true,
      showContact: true,
      showHours: true,
    });
    await fireEvent(screen.getByLabelText('Show the address'), 'onCheckedChange', false);
    expect(onChange).toHaveBeenLastCalledWith({
      showAddress: false,
      showContact: true,
      showHours: false,
    });
  });
});

describe('footer tab', () => {
  it('edits the text through the rich-text editor', async () => {
    const { onChange } = await footer();
    await fireEvent.changeText(screen.getByTestId('footer-text-editor'), '<p>Salut</p>');
    expect(onChange).toHaveBeenLastCalledWith({
      ...FOOTER,
      text: { fr: '<p>Salut</p>', en: '' },
    });
  });

  it('adds a column, up to three, and removes one', async () => {
    const { onChange } = await footer();
    await fireEvent.changeText(screen.getByLabelText('New column title (French)'), 'Légal');
    await fireEvent.press(screen.getByRole('button', { name: 'Add the column' }));
    expect(onChange).toHaveBeenLastCalledWith({
      ...FOOTER,
      columns: [...FOOTER.columns!, { title: { fr: 'Légal', en: null }, links: [] }],
    });
    await fireEvent.press(screen.getByLabelText('Remove column Aide'));
    expect(onChange).toHaveBeenLastCalledWith({ ...FOOTER, columns: [FOOTER.columns![0]] });
  });

  it('refuses a fourth column', async () => {
    await footer({
      footer: {
        ...FOOTER,
        columns: [...FOOTER.columns!, { title: { fr: 'Trois', en: null }, links: [] }],
      },
    });
    expect(screen.getByRole('button', { name: 'Add the column' })).toBeDisabled();
    expect(screen.getByText('At most 3 columns.')).toBeTruthy();
  });

  it('renames a column title', async () => {
    const { onChange } = await footer();
    await fireEvent.changeText(screen.getByLabelText('Title of column Aide (French)'), 'Aides');
    expect(onChange).toHaveBeenLastCalledWith({
      ...FOOTER,
      columns: [FOOTER.columns![0], { title: { fr: 'Aides', en: null }, links: [] }],
    });
  });

  it('adds and removes links in a column', async () => {
    const { onChange } = await footer();
    await fireEvent.changeText(screen.getByLabelText('New link label in Aide (French)'), 'FAQ');
    await fireEvent.changeText(
      screen.getByLabelText('New link address in Aide'),
      'https://faq.test',
    );
    await fireEvent.press(screen.getByRole('button', { name: 'Add the link to Aide' }));
    expect(onChange).toHaveBeenLastCalledWith({
      ...FOOTER,
      columns: [
        FOOTER.columns![0],
        {
          title: { fr: 'Aide', en: null },
          links: [{ kind: 'external', url: 'https://faq.test', label: { fr: 'FAQ', en: null } }],
        },
      ],
    });
    await fireEvent.press(screen.getByLabelText('Remove link A'));
    expect(onChange).toHaveBeenLastCalledWith({
      ...FOOTER,
      columns: [
        { ...FOOTER.columns![0], links: [FOOTER.columns![0].links[1]] },
        FOOTER.columns![1],
      ],
    });
  });

  it('adds and removes social links, and flips the profile toggles', async () => {
    const { onChange } = await footer();
    await fireEvent.press(screen.getByRole('button', { name: 'Facebook' }));
    await fireEvent.changeText(
      screen.getByLabelText('Social link address'),
      'https://facebook.com/y',
    );
    await fireEvent.press(screen.getByRole('button', { name: 'Add the social link' }));
    expect(onChange).toHaveBeenLastCalledWith({
      ...FOOTER,
      social: [...FOOTER.social!, { network: 'facebook', url: 'https://facebook.com/y' }],
    });
    await fireEvent.press(screen.getByLabelText('Remove Instagram'));
    expect(onChange).toHaveBeenLastCalledWith({ ...FOOTER, social: [] });
    await fireEvent(screen.getByLabelText('Show the address'), 'onCheckedChange', false);
    expect(onChange).toHaveBeenLastCalledWith({ ...FOOTER, showAddress: false });
    await fireEvent(screen.getByLabelText('Show the contact details'), 'onCheckedChange', true);
    expect(onChange).toHaveBeenLastCalledWith({ ...FOOTER, showContact: true });
    await fireEvent(screen.getByLabelText('Show the opening hours'), 'onCheckedChange', true);
    expect(onChange).toHaveBeenLastCalledWith({ ...FOOTER, showHours: true });
  });

  it('switches a social link off and on', async () => {
    const { onChange } = await footer();
    await fireEvent(screen.getByLabelText('Show Instagram'), 'onCheckedChange', false);
    expect(onChange).toHaveBeenLastCalledWith({
      ...FOOTER,
      social: [{ network: 'instagram', url: 'https://instagram.com/x', enabled: false }],
    });
  });

  it('edits a social link in place, saving the new network and address', async () => {
    const { onChange } = await footer();
    await fireEvent.press(screen.getByLabelText('Edit Instagram'));
    // The edit row's network buttons come first, before the add form's.
    await fireEvent.press(screen.getAllByRole('button', { name: 'Facebook' })[0]);
    await fireEvent.changeText(
      screen.getByLabelText('Instagram link address'),
      ' https://facebook.com/new ',
    );
    await fireEvent.press(screen.getByRole('button', { name: 'Save' }));
    expect(onChange).toHaveBeenLastCalledWith({
      ...FOOTER,
      social: [{ network: 'facebook', url: 'https://facebook.com/new' }],
    });
  });

  it('cancels a social edit without changing anything', async () => {
    const { onChange } = await footer();
    await fireEvent.press(screen.getByLabelText('Edit Instagram'));
    await fireEvent.changeText(screen.getByLabelText('Instagram link address'), 'https://z.test');
    await fireEvent.press(screen.getByRole('button', { name: 'Cancel' }));
    expect(onChange).not.toHaveBeenCalled();
    expect(screen.getByText('https://instagram.com/x')).toBeTruthy();
  });

  it('blocks a social edit with an empty or non-https address', async () => {
    const { onChange } = await footer();
    await fireEvent.press(screen.getByLabelText('Edit Instagram'));
    await fireEvent.changeText(screen.getByLabelText('Instagram link address'), 'http://a.test');
    await fireEvent.press(screen.getByRole('button', { name: 'Save' }));
    expect(onChange).not.toHaveBeenCalled();
    expect(screen.getByText('Enter an https:// address.')).toBeTruthy();
    await fireEvent.changeText(screen.getByLabelText('Instagram link address'), '');
    await fireEvent.press(screen.getByRole('button', { name: 'Save' }));
    expect(onChange).not.toHaveBeenCalled();
  });

  it('adds a link to a page of the site or to a built-in page', async () => {
    const { onChange } = await footer();
    await fireEvent.press(screen.getByRole('button', { name: 'Add the page Tarifs to Aide' }));
    expect(onChange).toHaveBeenLastCalledWith({
      ...FOOTER,
      columns: [
        FOOTER.columns![0],
        { title: { fr: 'Aide', en: null }, links: [{ kind: 'page', pageId: 'p1' }] },
      ],
    });
    await fireEvent.press(screen.getByRole('button', { name: 'Add the Teachers page to Aide' }));
    expect(onChange).toHaveBeenLastCalledWith({
      ...FOOTER,
      columns: [
        FOOTER.columns![0],
        { title: { fr: 'Aide', en: null }, links: [{ kind: 'route', route: 'teachers' }] },
      ],
    });
  });

  it('edits an external link: label in both languages and address', async () => {
    const { onChange } = await footer();
    await fireEvent.changeText(screen.getByLabelText('Label of link 1 in Studio (French)'), 'AA');
    expect(onChange).toHaveBeenLastCalledWith({
      ...FOOTER,
      columns: [
        {
          ...FOOTER.columns![0],
          links: [
            { kind: 'external', url: 'https://a.test', label: { fr: 'AA', en: null } },
            FOOTER.columns![0].links[1],
          ],
        },
        FOOTER.columns![1],
      ],
    });
    await fireEvent.changeText(screen.getByLabelText('Label of link 1 in Studio (English)'), 'Aye');
    expect(onChange).toHaveBeenLastCalledWith({
      ...FOOTER,
      columns: [
        {
          ...FOOTER.columns![0],
          links: [
            { kind: 'external', url: 'https://a.test', label: { fr: 'A', en: 'Aye' } },
            FOOTER.columns![0].links[1],
          ],
        },
        FOOTER.columns![1],
      ],
    });
    await fireEvent.changeText(
      screen.getByLabelText('Address of link 2 in Studio'),
      'mailto:x@y.test',
    );
    expect(onChange).toHaveBeenLastCalledWith({
      ...FOOTER,
      columns: [
        {
          ...FOOTER.columns![0],
          links: [
            FOOTER.columns![0].links[0],
            { kind: 'external', url: 'mailto:x@y.test', label: { fr: 'B', en: null } },
          ],
        },
        FOOTER.columns![1],
      ],
    });
  });

  it('changes the target of an existing page link and route link', async () => {
    const footer2: Footer = {
      ...FOOTER,
      columns: [
        {
          title: { fr: 'Studio', en: null },
          links: [
            { kind: 'page', pageId: 'p1' },
            { kind: 'route', route: 'home' },
          ],
        },
      ],
    };
    const { onChange } = await footer({ footer: footer2 });
    await fireEvent.press(screen.getByLabelText('Target of link 1 in Studio: Contact'));
    expect(onChange).toHaveBeenLastCalledWith({
      ...footer2,
      columns: [
        {
          title: { fr: 'Studio', en: null },
          links: [
            { kind: 'page', pageId: 'p2' },
            { kind: 'route', route: 'home' },
          ],
        },
      ],
    });
    await fireEvent.press(screen.getByLabelText('Target of link 2 in Studio: Schedule'));
    expect(onChange).toHaveBeenLastCalledWith({
      ...footer2,
      columns: [
        {
          title: { fr: 'Studio', en: null },
          links: [
            { kind: 'page', pageId: 'p1' },
            { kind: 'route', route: 'schedule' },
          ],
        },
      ],
    });
  });

  it('shows the locked links greyed with a lock and never sends them', async () => {
    const { onChange } = await footer();
    for (const id of ['terms', 'privacy', 'source-code', 'about']) {
      const row = screen.getByTestId(`footer-locked-${id}`);
      expect(row).toBeTruthy();
      expect(screen.getByTestId(`footer-locked-${id}-lock`)).toBeTruthy();
    }
    expect(screen.queryByLabelText('Remove Terms')).toBeNull();
    await fireEvent(screen.getByLabelText('Show the address'), 'onCheckedChange', false);
    const sent = onChange.mock.calls.at(-1)![0] as object;
    for (const key of ['lockedLinks', 'terms', 'privacy', 'sourceCode', 'about']) {
      expect(sent).not.toHaveProperty(key);
    }
  });

  it('reorders columns and links by name, disabled at the ends, announcing the position', async () => {
    const announce = jest
      .spyOn(AccessibilityInfo, 'announceForAccessibility')
      .mockImplementation(() => undefined);
    const { onChange } = await footer();
    expect(screen.getByLabelText('Move column Studio up')).toBeDisabled();
    expect(screen.getByLabelText('Move column Aide down')).toBeDisabled();
    await fireEvent.press(screen.getByLabelText('Move column Aide up'));
    expect(onChange).toHaveBeenLastCalledWith({
      ...FOOTER,
      columns: [FOOTER.columns![1], FOOTER.columns![0]],
    });
    expect(announce).toHaveBeenLastCalledWith('Aide moved to position 1 of 2');

    expect(screen.getByLabelText('Move link A up')).toBeDisabled();
    expect(screen.getByLabelText('Move link B down')).toBeDisabled();
    await fireEvent.press(screen.getByLabelText('Move link B up'));
    expect(onChange).toHaveBeenLastCalledWith({
      ...FOOTER,
      columns: [
        {
          ...FOOTER.columns![0],
          links: [FOOTER.columns![0].links[1], FOOTER.columns![0].links[0]],
        },
        FOOTER.columns![1],
      ],
    });
    expect(announce).toHaveBeenLastCalledWith('B moved to position 1 of 2');
  });

  it('shows each refusal next to its field with a translated message', async () => {
    const problems: Array<[string, string, string]> = [
      ['label_too_long', 'footer.columns[0].title.fr', 'This text is too long.'],
      ['link_scheme_not_allowed', 'footer.columns[0].links[1].url', 'Use an https:// address'],
      ['link_scheme_not_allowed', 'footer.social[0].url', 'Use an https:// address'],
      ['too_many_items', 'footer.columns[1].links', 'Too many items'],
      ['locked_entry', 'footer.terms', 'These links are always shown'],
    ];
    for (const [code, field, text] of problems) {
      const { view } = await footer({ problem: { code, field } });
      expect(
        screen.getAllByText(new RegExp(text.replace(/[.()]/g, '\\$&'))).length,
      ).toBeGreaterThan(0);
      await view.unmount();
    }
  });
});

function editorWith(version: number): AppearanceEditor {
  return {
    draft: {
      palette: { kind: 'preset', presetId: 'iris' },
      main: '#3f6b55',
      accent: '#ad5337',
      tokens: { light: {}, dark: {} } as AppearanceEditor['draft']['tokens'],
      contrastPasses: true,
      checks: [],
      menu: MENU,
      homeSections: [],
      announcement: null,
      footer: FOOTER,
      logo: null,
      icon: null,
      version,
    },
    published: null,
    hasUnpublishedChanges: false,
    hasPrevious: false,
    presets: [],
  };
}

describe('header and footer saving', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  async function mounted(save: jest.Mock<(input: unknown, version: number) => Promise<unknown>>) {
    const client = {
      getAppearanceEditor: jest.fn(async () => ({ editor: editorWith(4), version: 4 })),
      saveAppearanceDraft: save,
    };
    const hook = await renderHook(() => useAppearanceEditor(() => client as never));
    await act(async () => {
      await Promise.resolve();
    });
    return { hook, client };
  }

  it('sends the announcement and footer with the draft, and no locked footer link', async () => {
    const save = jest.fn(async (_input: unknown, version: number) => ({
      editor: editorWith(version + 1),
      version: version + 1,
    }));
    const { hook } = await mounted(save);
    const announcement = { text: { fr: 'Hi', en: null }, url: null, startsOn: null, endsOn: null };
    await act(async () => {
      hook.result.current.setAnnouncement(announcement);
      jest.advanceTimersByTime(AUTOSAVE_DELAY_MS);
      await Promise.resolve();
    });
    const [input, version] = save.mock.calls[0];
    expect(version).toBe(4);
    expect(input).toMatchObject({ announcement, footer: FOOTER });
    expect(Object.keys((input as { footer: object }).footer)).not.toContain('lockedLinks');
  });

  it('exposes a refused field and keeps the edits on screen', async () => {
    const save = jest.fn(async () => {
      throw new ApiError('refused', 422, {
        code: 'label_too_long',
        field: 'footer.columns[0].title.fr',
      });
    });
    const { hook } = await mounted(save);
    await act(async () => {
      hook.result.current.setFooter({ ...FOOTER, showHours: true });
      jest.advanceTimersByTime(AUTOSAVE_DELAY_MS);
      await Promise.resolve();
    });
    expect(hook.result.current.problem).toEqual({
      code: 'label_too_long',
      field: 'footer.columns[0].title.fr',
    });
    expect(hook.result.current.edits?.footer?.showHours).toBe(true);
    expect(hook.result.current.saveStatus).toBe('error');
  });

  it('keeps the unsaved changes on a 412 and offers Reload', async () => {
    const save = jest.fn(async () => {
      throw new ApiError('stale', 412, { code: 'appearance.version_conflict' });
    });
    const { hook, client } = await mounted(save);
    await act(async () => {
      hook.result.current.setFooter({ ...FOOTER, showHours: true });
      jest.advanceTimersByTime(AUTOSAVE_DELAY_MS);
      await Promise.resolve();
    });
    expect(hook.result.current.conflict).toBe(true);
    expect(hook.result.current.edits?.footer?.showHours).toBe(true);
    await act(async () => {
      await hook.result.current.reload();
    });
    expect(client.getAppearanceEditor).toHaveBeenCalledTimes(2);
    expect(hook.result.current.conflict).toBe(false);
    expect(hook.result.current.edits?.footer?.showHours).toBe(false);
  });
});
