import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import { act, renderHook } from '@testing-library/react-native';
import { ApiError, APPEARANCE_PROBLEM_CODES, type AppearanceEditor } from '@iris/api-client';

import en from '../../src/i18n/en.json';
import fr from '../../src/i18n/fr.json';

// Feature 005 (T026, T052): the editor autosaves the shared draft, coalesces quick edits,
// stops on a version conflict, and maps every problem code to a translation.
jest.mock('../../src/features/appearance/api', () => ({ appearanceClient: () => null }));

import { problemKey } from '../../src/features/appearance/problem-messages';
import {
  AUTOSAVE_DELAY_MS,
  useAppearanceEditor,
} from '../../src/features/appearance/use-appearance-editor';

function editor(version: number): AppearanceEditor {
  return {
    draft: {
      palette: { kind: 'preset', presetId: 'iris' },
      main: '#243329',
      accent: '#9c5b42',
      tokens: { light: {}, dark: {} } as AppearanceEditor['draft']['tokens'],
      contrastPasses: true,
      checks: [],
      menu: [
        { kind: 'route', id: 'home', visible: true, locked: true },
        {
          kind: 'page',
          id: 'p1',
          visible: false,
          locked: false,
          page: { id: 'p1', slug: 'tarifs', label: { fr: 'Tarifs', en: null } },
        },
        {
          kind: 'external',
          id: 'e1',
          visible: true,
          locked: false,
          url: 'https://blog.test',
          label: { fr: 'Blog', en: null },
        },
      ],
      homeSections: [],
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

function fakeClient() {
  let version = 1;
  return {
    getAppearanceEditor: jest.fn(async () => ({ editor: editor(version), version })),
    saveAppearanceDraft: jest.fn<
      (
        input: unknown,
        version: number,
      ) => Promise<{ editor: ReturnType<typeof editor>; version: number }>
    >(async () => {
      version += 1;
      return { editor: editor(version), version };
    }),
    previewAppearancePalette: jest.fn(async () => ({ passes: true })),
    publishAppearance: jest.fn(async () => {
      version += 1;
      return { editor: editor(version), version };
    }),
    discardAppearanceDraft: jest.fn(),
    restoreDefaultAppearance: jest.fn(),
    restorePreviousAppearance: jest.fn(),
    uploadBrandImage: jest.fn(),
    removeBrandImage: jest.fn(),
  };
}

function flat(tree: object, prefix = ''): Record<string, unknown> {
  return Object.entries(tree).reduce<Record<string, unknown>>((acc, [key, value]) => {
    const path = prefix ? `${prefix}.${key}` : key;
    if (value && typeof value === 'object') Object.assign(acc, flat(value, path));
    else acc[path] = value;
    return acc;
  }, {});
}

describe('appearance editor', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  async function mounted(client: ReturnType<typeof fakeClient>) {
    const hook = await renderHook(() => useAppearanceEditor(() => client as never));
    await act(async () => {
      await Promise.resolve();
    });
    return hook;
  }

  it('coalesces quick edits into one save with the draft version', async () => {
    const client = fakeClient();
    const { result } = await mounted(client);
    expect(result.current.editor?.draft.version).toBe(1);
    await act(async () => {
      result.current.setHomeSections([{ key: 'news', visible: false }]);
      result.current.setHomeSections([{ key: 'news', visible: true }]);
    });
    expect(result.current.saveStatus).toBe('saving');
    await act(async () => {
      jest.advanceTimersByTime(AUTOSAVE_DELAY_MS);
      await Promise.resolve();
    });
    expect(client.saveAppearanceDraft).toHaveBeenCalledTimes(1);
    const [input, version] = client.saveAppearanceDraft.mock.calls[0];
    expect(version).toBe(1);
    expect((input as { homeSections: unknown }).homeSections).toEqual([
      { key: 'news', visible: true },
    ]);
    expect((input as { menu: unknown }).menu).toEqual([
      { kind: 'route', id: 'home', visible: true },
      { kind: 'page', id: 'p1', visible: false },
      {
        kind: 'external',
        id: 'e1',
        visible: true,
        url: 'https://blog.test',
        label: { fr: 'Blog', en: null },
      },
    ]);
    expect(result.current.saveStatus).toBe('saved');

    await act(async () => {
      await result.current.publish();
    });
    expect(client.publishAppearance).toHaveBeenCalledWith(2);
  });

  it('saves all 5 home sections and a hidden pricing menu entry (FR-044, FR-049)', async () => {
    const client = fakeClient();
    const { result } = await mounted(client);
    const sections = [
      { key: 'upcoming_classes', visible: true },
      { key: 'teachers', visible: true },
      { key: 'pricing', visible: true },
      { key: 'news', visible: true },
      { key: 'practical_info', visible: false },
    ] as const;
    await act(async () => {
      result.current.setHomeSections([...sections]);
      result.current.setMenu([
        { kind: 'route', id: 'home', visible: true, locked: true },
        { kind: 'route', id: 'pricing', visible: false, locked: false },
      ]);
    });
    await act(async () => {
      jest.advanceTimersByTime(AUTOSAVE_DELAY_MS);
      await Promise.resolve();
    });
    const [input] = client.saveAppearanceDraft.mock.calls[0];
    expect((input as { homeSections: unknown }).homeSections).toEqual(sections);
    expect((input as { menu: unknown }).menu).toEqual([
      { kind: 'route', id: 'home', visible: true },
      { kind: 'route', id: 'pricing', visible: false },
    ]);
  });

  it('saves and previews the 007 colour settings, and keeps publish suggestions', async () => {
    const client = fakeClient();
    const { result } = await mounted(client);
    await act(async () =>
      result.current.setColours({ colorIntensity: 'vivid', headerColor: 'main' }),
    );
    await act(async () => {
      jest.advanceTimersByTime(AUTOSAVE_DELAY_MS);
      await Promise.resolve();
    });
    const colours = {
      secondaryColor: null,
      colorIntensity: 'vivid',
      headerColor: 'main',
      footerColor: 'neutral',
    };
    expect(client.saveAppearanceDraft.mock.calls[0][0]).toMatchObject(colours);
    expect(client.previewAppearancePalette).toHaveBeenCalledWith(
      { kind: 'preset', presetId: 'iris' },
      colours,
    );

    client.publishAppearance.mockRejectedValueOnce(
      new ApiError('contrast', 422, {
        code: 'appearance.contrast_failed',
        suggestions: { secondary: '#6b5430' },
      }),
    );
    await act(async () => {
      await result.current.publish();
    });
    expect(result.current.preview?.suggestions).toEqual({ secondary: '#6b5430' });
  });

  it('stops autosaving on a version conflict', async () => {
    const client = fakeClient();
    client.saveAppearanceDraft.mockRejectedValueOnce(
      new ApiError('changed', 412, { code: 'appearance.version_conflict' }),
    );
    const { result } = await mounted(client);
    await act(async () => result.current.setHomeSections([{ key: 'news', visible: false }]));
    await act(async () => {
      jest.advanceTimersByTime(AUTOSAVE_DELAY_MS);
      await Promise.resolve();
    });
    expect(result.current.conflict).toBe(true);
    await act(async () => result.current.setHomeSections([{ key: 'news', visible: true }]));
    await act(async () => {
      jest.advanceTimersByTime(AUTOSAVE_DELAY_MS);
      await Promise.resolve();
    });
    expect(client.saveAppearanceDraft).toHaveBeenCalledTimes(1);
    let code: string | null = null;
    await act(async () => {
      code = await result.current.publish();
    });
    expect(code).toBe('appearance.version_conflict');
    expect(client.publishAppearance).not.toHaveBeenCalled();

    await act(async () => {
      await result.current.reload();
    });
    expect(result.current.conflict).toBe(false);
  });

  it('asks for a fresh sign-in on 403', async () => {
    const client = fakeClient();
    client.getAppearanceEditor.mockRejectedValueOnce(new ApiError('mfa', 403));
    const { result } = await mounted(client);
    expect(result.current.stepUp).toBe(true);
  });

  it('translates every problem code in both languages', () => {
    const keys = { fr: flat(fr), en: flat(en) };
    for (const code of [...APPEARANCE_PROBLEM_CODES, 'unknown.code', undefined]) {
      const key = problemKey(code);
      expect(keys.fr[key]).toEqual(expect.any(String));
      expect(keys.en[key]).toEqual(expect.any(String));
    }
    expect(problemKey('appearance.image_type')).toBe('branding.errors.image_type');
    expect(problemKey('class.title_required')).toBe('branding.errors.generic');
  });
});
