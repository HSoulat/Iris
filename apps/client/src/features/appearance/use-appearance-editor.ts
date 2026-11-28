/**
 * State of the owner's Appearance editor (feature 005, research §4; ui-contract § Screen).
 *
 * - Edits are saved to the shared draft automatically, 800 ms after the last change, with the
 *   draft version as `If-Match`; leaving the screen flushes a pending save.
 * - Palette changes are previewed by the server (derivation and contrast checks live there
 *   only), debounced by 200 ms.
 * - A `412 appearance.version_conflict` means another owner saved or published since the
 *   screen opened: autosave stops and `conflict` is set until the owner reloads. Local edits
 *   are never re-sent over someone else's work.
 * - The 007 colour settings (secondary colour, intensity, header and footer colour) are part of
 *   the edits: they are saved with the palette and sent to the preview, so the checks cover the
 *   combination being edited. A `422 appearance.contrast_failed` on publish carries `suggestions`,
 *   which replace the preview's.
 * - The 007 announcement and footer are edits too. A `422` with a `field` (a limit, an address
 *   scheme, dates) is kept as `problem` until the next save succeeds, so the tabs can show it
 *   next to the field; the edits stay on screen and are sent again with the next change.
 * - A `403` means the multi-factor sign-in is older than 15 minutes (`stepUp`).
 */
import {
  ApiError,
  type Announcement,
  type AppearanceEditor,
  type BrandImageKind,
  type ColorSettings,
  type Footer,
  type HomeSection,
  type MenuEntry,
  type MenuEntryInput,
  type PaletteInput,
  type PaletteResult,
} from '@iris/api-client';
import { useCallback, useEffect, useRef, useState } from 'react';

import { appearanceClient } from './api';
import { problemCode, type FieldProblem } from './problem-messages';

export const AUTOSAVE_DELAY_MS = 800;
export const PREVIEW_DELAY_MS = 200;

/** Every 007 colour setting, resolved (null secondary = derived from main and accent). */
export type ColourEdits = Required<ColorSettings>;

/** A menu entry as the API accepts it (feature 007): `url` and `label` only when set. */
export function menuEntryInput({ kind, id, visible, url, label }: MenuEntry): MenuEntryInput {
  return {
    kind,
    id,
    visible,
    ...(url ? { url } : {}),
    ...(label ? { label } : {}),
  };
}

export interface DraftEdits {
  palette: PaletteInput;
  colours: ColourEdits;
  menu: MenuEntry[];
  homeSections: HomeSection[];
  /** Feature 007; null = none. The footer never holds the locked links (the client draws them). */
  announcement: Announcement | null;
  footer: Footer | null;
}

export type SaveStatus = 'idle' | 'saving' | 'saved' | 'error';

type Client = ReturnType<typeof appearanceClient>;

function editsOf(editor: AppearanceEditor): DraftEdits {
  const { draft } = editor;
  return {
    palette: draft.palette,
    colours: {
      secondaryColor: draft.secondaryColor ?? null,
      colorIntensity: draft.colorIntensity ?? 'subtle',
      headerColor: draft.headerColor ?? 'neutral',
      footerColor: draft.footerColor ?? 'neutral',
    },
    menu: draft.menu,
    homeSections: draft.homeSections,
    announcement: draft.announcement ?? null,
    footer: draft.footer ?? null,
  };
}

function previewOf(editor: AppearanceEditor): PaletteResult {
  const { draft } = editor;
  return {
    palette: draft.palette,
    main: draft.main,
    accent: draft.accent,
    tokens: draft.tokens,
    checks: draft.checks,
    passes: draft.contrastPasses,
    suggestions: {},
  };
}

export function useAppearanceEditor(clientFactory: () => Client = appearanceClient) {
  const client = useRef<Client | null>(null);
  const getClient = () => (client.current ??= clientFactory());
  const [editor, setEditor] = useState<AppearanceEditor | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const [edits, setEdits] = useState<DraftEdits | null>(null);
  const [preview, setPreview] = useState<PaletteResult | null>(null);
  const [saveStatus, setSaveStatus] = useState<SaveStatus>('idle');
  const [conflict, setConflict] = useState(false);
  const [stepUp, setStepUp] = useState(false);
  const [problem, setProblem] = useState<FieldProblem | null>(null);
  const [busy, setBusy] = useState(false);
  const version = useRef(0);
  const pending = useRef<DraftEdits | null>(null);
  const latest = useRef<DraftEdits | null>(null);
  const saveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const previewTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const blocked = useRef(false);

  const accept = useCallback(
    (next: { editor: AppearanceEditor; version: number }, keepEdits = false) => {
      version.current = next.version;
      setEditor(next.editor);
      if (!keepEdits) {
        latest.current = editsOf(next.editor);
        setEdits(latest.current);
        setPreview(previewOf(next.editor));
      }
    },
    [],
  );

  const fail = useCallback((error: unknown) => {
    if (problemCode(error) === 'appearance.version_conflict') {
      blocked.current = true;
      setConflict(true);
    } else if (error instanceof ApiError && error.status === 403) {
      setStepUp(true);
    }
  }, []);

  const load = useCallback(async () => {
    setLoadFailed(false);
    try {
      accept(await getClient().getAppearanceEditor());
      // Reload drops the unsaved edits for the latest draft; they are never re-sent over it.
      pending.current = null;
      blocked.current = false;
      setProblem(null);
      setConflict(false);
      setStepUp(false);
      setSaveStatus('idle');
    } catch (error: unknown) {
      if (error instanceof ApiError && error.status === 403) setStepUp(true);
      else setLoadFailed(true);
    }
  }, [accept]);

  useEffect(() => {
    void load();
  }, [load]);

  /** Save the latest edits now; resolves null, or the problem code when it was refused. */
  const flush = useCallback(async (): Promise<string | null> => {
    if (saveTimer.current) {
      clearTimeout(saveTimer.current);
      saveTimer.current = null;
    }
    const input = pending.current;
    if (!input) return null;
    if (blocked.current) return 'appearance.version_conflict';
    pending.current = null;
    setSaveStatus('saving');
    try {
      const result = await getClient().saveAppearanceDraft(
        {
          palette: input.palette,
          ...input.colours,
          menu: input.menu.map(menuEntryInput),
          homeSections: input.homeSections,
          announcement: input.announcement,
          footer: input.footer,
        },
        version.current,
      );
      // Newer edits made while saving stay on screen and are saved next.
      accept(result, true);
      setProblem(null);
      setSaveStatus(pending.current ? 'saving' : 'saved');
      return null;
    } catch (error: unknown) {
      pending.current ??= input;
      setSaveStatus('error');
      if (error instanceof ApiError && error.status === 422 && error.field) {
        setProblem({ code: error.code, field: error.field });
      }
      fail(error);
      return problemCode(error) ?? 'generic';
    }
  }, [accept, fail]);

  useEffect(
    () => () => {
      if (previewTimer.current) clearTimeout(previewTimer.current);
      void flush();
    },
    [flush],
  );

  const change = useCallback(
    (update: (current: DraftEdits) => DraftEdits) => {
      if (!latest.current) return;
      const next = update(latest.current);
      latest.current = next;
      pending.current = next;
      setEdits(next);
      setSaveStatus('saving');
      if (saveTimer.current) clearTimeout(saveTimer.current);
      saveTimer.current = setTimeout(() => void flush(), AUTOSAVE_DELAY_MS);
    },
    [flush],
  );

  /** Ask the server to derive and check the palette with the colour settings (debounced). */
  const schedulePreview = useCallback(
    (palette: PaletteInput, colours: ColourEdits) => {
      if (previewTimer.current) clearTimeout(previewTimer.current);
      previewTimer.current = setTimeout(() => {
        getClient()
          .previewAppearancePalette(palette, colours)
          .then(setPreview)
          .catch((error: unknown) => fail(error));
      }, PREVIEW_DELAY_MS);
    },
    [fail],
  );

  /** Change the palette, and optionally colour settings with it (a preset sets the secondary). */
  const setPalette = useCallback(
    (palette: PaletteInput, colours?: Partial<ColourEdits>) => {
      change((current) => ({ ...current, palette, colours: { ...current.colours, ...colours } }));
      if (latest.current) schedulePreview(palette, latest.current.colours);
    },
    [change, schedulePreview],
  );

  const setColours = useCallback(
    (colours: Partial<ColourEdits>) => {
      change((current) => ({ ...current, colours: { ...current.colours, ...colours } }));
      if (latest.current) schedulePreview(latest.current.palette, latest.current.colours);
    },
    [change, schedulePreview],
  );

  const setMenu = useCallback(
    (menu: MenuEntry[]) => change((current) => ({ ...current, menu })),
    [change],
  );
  const setAnnouncement = useCallback(
    (announcement: Announcement | null) => change((current) => ({ ...current, announcement })),
    [change],
  );
  const setFooter = useCallback(
    (footer: Footer | null) => change((current) => ({ ...current, footer })),
    [change],
  );
  const setHomeSections = useCallback(
    (homeSections: HomeSection[]) => change((current) => ({ ...current, homeSections })),
    [change],
  );

  /** Run a server action after flushing pending edits; returns the problem code on failure. */
  const act = useCallback(
    async (
      action: (
        client: Client,
        version: number,
      ) => Promise<{ editor: AppearanceEditor; version: number }>,
    ) => {
      const refused = await flush();
      if (refused) return refused;
      setBusy(true);
      try {
        accept(await action(getClient(), version.current));
        setSaveStatus('idle');
        return null;
      } catch (error: unknown) {
        fail(error);
        if (error instanceof ApiError && error.suggestions) {
          const { suggestions } = error;
          setPreview((current) => (current ? { ...current, suggestions } : current));
        }
        return problemCode(error) ?? 'generic';
      } finally {
        setBusy(false);
      }
    },
    [accept, fail, flush],
  );

  return {
    editor,
    edits,
    preview,
    loadFailed,
    saveStatus,
    conflict,
    stepUp,
    problem,
    busy,
    reload: load,
    flush,
    setPalette,
    setColours,
    setMenu,
    setAnnouncement,
    setFooter,
    setHomeSections,
    publish: () => act((c, v) => c.publishAppearance(v)),
    discard: () => act((c, v) => c.discardAppearanceDraft(v)),
    restoreDefault: () => act((c, v) => c.restoreDefaultAppearance(v)),
    restorePrevious: () => act((c, v) => c.restorePreviousAppearance(v)),
    uploadImage: (kind: BrandImageKind, file: Blob) =>
      act((c, v) => c.uploadBrandImage(kind, file, v)),
    removeImage: (kind: BrandImageKind) => act((c, v) => c.removeBrandImage(kind, v)),
  };
}

export type AppearanceEditorState = ReturnType<typeof useAppearanceEditor>;
