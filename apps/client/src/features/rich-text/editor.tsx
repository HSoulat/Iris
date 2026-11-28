/**
 * `RichTextEditor` (feature 007, FR-026 to FR-032, ui-contract § Content editor). Edits one rich
 * text in French and English, with no editor dependency: each language is the Markdown subset of
 * `convert.ts` in a plain text area, a toolbar inserts the syntax, and the value goes in and out
 * as the allowlisted HTML the server stores (so opening and saving without changes leaves the
 * formatting as it was, SC-010). Images are uploaded through `uploadMedia` and placed as
 * `![alt](media:ID)`.
 *
 * Languages sit side by side on wide screens and behind a toggle on phones; only French shows
 * while English is off (FR-056). The editor owns the unsaved-changes warning (FR-032), the
 * preview (FR-028) and the stale-save panel (FR-029); the screen owns saving and passes the 412
 * in as `conflict`, and fetches the latest version in `onLoadLatest`.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Platform, View } from 'react-native';
import * as Clipboard from 'expo-clipboard';

import { useContentLanguages } from '../../i18n/content-languages';
import { formatDateTime, type Language } from '../../i18n/format';
import { Button } from '../../ui/button';
import { Input } from '../../ui/input';
import { Label } from '../../ui/label';
import { useIsWide } from '../../ui/page-header';
import { Text } from '../../ui/text';
import { Textarea } from '../../ui/textarea';
import { ConfirmDestructive } from '../admin/confirm-destructive';
import { useUnsavedChangesGuard } from '../admin/form';
import { RichText } from '../public-catalog/rich-text';
import { usePublicStudio } from '../public-catalog/studio-context';
import {
  htmlToMarkdown,
  mapMd as mapMdLine,
  markdownToHtml,
  normalizeHtml,
  type MapBlock,
} from './convert';
import { ImageDialog, type UploadedImage } from './image-dialog';
import { MapDialog } from './map-dialog';
import {
  insertedMapRank,
  mapAtOffset,
  removeMap,
  replaceMap,
  syncMapLocation,
} from './map-commands';
import {
  applyFormat,
  hasImageWithoutAlt,
  imageMarkdown,
  insertBlock,
  insertLink,
  invalidLinks,
  linkAllowed,
  pressedAt,
  type Edit,
  type Selection,
} from './markdown-commands';
import { Toolbar, type ToolbarCommand } from './toolbar';

/** The two bodies as the allowlisted HTML the server stores. */
export interface RichTextValue {
  fr: string;
  en: string;
}

/** What a 412 carries about the save that won (`ApiError` fits). */
export interface RichTextConflict {
  changedAt?: string;
  changedBy?: { displayName: string | null };
}

export interface RichTextEditorProps {
  value: RichTextValue;
  onChange: (next: RichTextValue) => void;
  /** The last saved value, for the unsaved-changes check; defaults to the value at mount. */
  savedValue?: RichTextValue;
  conflict?: RichTextConflict | null;
  /** Fetch the latest version and replace `value`; called after the user confirmed. */
  onLoadLatest?: () => void | Promise<void>;
  /** Turn the leave warning off (a screen that has its own). */
  guard?: boolean;
  /** Offer the map block (content pages only; news, footer and bios refuse it, FR-023). */
  allowMap?: boolean;
  testID?: string;
}

/** Problems that make a save pointless; a screen checks these before sending (FR-027b, FR-030). */
export function richTextIssues(value: RichTextValue): {
  invalidLink: string | null;
  imageAltMissing: boolean;
} {
  const fr = htmlToMarkdown(value.fr);
  const en = htmlToMarkdown(value.en);
  return {
    invalidLink: [...invalidLinks(fr), ...invalidLinks(en)][0] ?? null,
    imageAltMissing: hasImageWithoutAlt(fr),
  };
}

type Lang = 'fr' | 'en';
type Panel = null | 'link' | 'image' | 'map';
interface Entry {
  text: string;
  selection: Selection;
}
interface KeyEventLike {
  key?: string;
  ctrlKey?: boolean;
  metaKey?: boolean;
  shiftKey?: boolean;
  nativeEvent?: { key?: string; ctrlKey?: boolean; metaKey?: boolean; shiftKey?: boolean };
  preventDefault?: () => void;
}
type Focusable = { focus?: () => void } | null;

const CARET: Selection = { start: 0, end: 0 };

function LinkDialog({
  initialLabel,
  onInsert,
  onCancel,
}: {
  initialLabel: string;
  onInsert: (label: string, url: string) => void;
  onCancel: () => void;
}) {
  const { t } = useTranslation();
  const [url, setUrl] = useState('');
  const [label, setLabel] = useState(initialLabel);
  const [invalid, setInvalid] = useState(false);
  const first = useRef<Focusable>(null);
  useEffect(() => {
    first.current?.focus?.();
  }, []);
  const submit = () => {
    if (!linkAllowed(url)) {
      setInvalid(true);
      first.current?.focus?.();
      return;
    }
    onInsert(label.trim() || url.trim(), url.trim());
  };
  return (
    <View
      testID="link-dialog"
      role="dialog"
      aria-labelledby="rich-text-link-title"
      accessibilityLabel={t('richText.link.title')}
      className="bg-card border-divider gap-3 rounded-card border p-4"
    >
      <Text nativeID="rich-text-link-title" className="font-sans-semibold">
        {t('richText.link.title')}
      </Text>
      <View className="gap-2">
        <Label nativeID="rich-text-link-url">{t('richText.link.address')}</Label>
        <Input
          ref={(node) => {
            first.current = node as unknown as Focusable;
          }}
          testID="link-url"
          aria-labelledby="rich-text-link-url"
          accessibilityLabel={t('richText.link.address')}
          aria-invalid={invalid}
          autoCapitalize="none"
          autoCorrect={false}
          keyboardType="url"
          value={url}
          onChangeText={(value) => {
            setUrl(value);
            setInvalid(false);
          }}
        />
        {invalid ? (
          <Text role="alert" className="text-danger" testID="link-error">
            {t('richText.link.invalid')}
          </Text>
        ) : null}
      </View>
      <View className="gap-2">
        <Label nativeID="rich-text-link-label">{t('richText.link.text')}</Label>
        <Input
          testID="link-text"
          aria-labelledby="rich-text-link-label"
          accessibilityLabel={t('richText.link.text')}
          value={label}
          onChangeText={setLabel}
        />
      </View>
      <View className="flex-row flex-wrap gap-2">
        <Button onPress={submit} testID="link-insert">
          <Text>{t('richText.link.insert')}</Text>
        </Button>
        <Button variant="outline" onPress={onCancel} testID="link-cancel">
          <Text>{t('richText.cancel')}</Text>
        </Button>
      </View>
    </View>
  );
}

export function RichTextEditor({
  value,
  onChange,
  savedValue,
  conflict,
  onLoadLatest,
  guard = true,
  allowMap = false,
  testID = 'rich-text-editor',
}: RichTextEditorProps) {
  const { t, i18n } = useTranslation();
  const { timeZone } = usePublicStudio();
  const showEnglish = useContentLanguages().includes('en');
  const wide = useIsWide();

  const [md, setMd] = useState({ fr: htmlToMarkdown(value.fr), en: htmlToMarkdown(value.en) });
  const [sel, setSel] = useState<Record<Lang, Selection>>({ fr: CARET, en: CARET });
  const [forced, setForced] = useState<Partial<Record<Lang, Selection>>>({});
  const [active, setActive] = useState<Lang>('fr');
  const [panel, setPanel] = useState<Panel>(null);
  const [linkLabel, setLinkLabel] = useState('');
  const [mapEdit, setMapEdit] = useState<{ n: number; block: MapBlock } | null>(null);
  const [preview, setPreview] = useState(false);
  const [copied, setCopied] = useState(false);
  const [confirmLoad, setConfirmLoad] = useState(false);

  const latest = useRef(value);
  latest.current = value;
  const baseline = useRef(savedValue ?? value);
  if (savedValue) baseline.current = savedValue;
  const history = useRef<Record<Lang, { past: Entry[]; future: Entry[] }>>({
    fr: { past: [], future: [] },
    en: { past: [], future: [] },
  });
  const areas = useRef<Record<Lang, Focusable>>({ fr: null, en: null });

  // A value that changed from outside (the latest version was loaded) replaces the text.
  useEffect(() => {
    setMd((current) => {
      const next = { ...current };
      for (const lang of ['fr', 'en'] as const) {
        if (normalizeHtml(value[lang]) !== markdownToHtml(current[lang])) {
          next[lang] = htmlToMarkdown(value[lang]);
        }
      }
      return next.fr === current.fr && next.en === current.en ? current : next;
    });
  }, [value]);

  const dirty =
    normalizeHtml(value.fr) !== normalizeHtml(baseline.current.fr) ||
    normalizeHtml(value.en) !== normalizeHtml(baseline.current.en);
  useUnsavedChangesGuard(guard && dirty);

  const lang: Lang = showEnglish ? active : 'fr';
  const visible: Lang[] = !showEnglish ? ['fr'] : wide ? ['fr', 'en'] : [lang];
  const language = (i18n.language === 'en' ? 'en' : 'fr') as Language;

  const emit = (which: Lang, text: string) => {
    onChange({ ...latest.current, [which]: markdownToHtml(text) });
  };

  const commit = (which: Lang, edit: Edit, forceSelection: boolean) => {
    const past = history.current[which].past;
    past.push({ text: md[which], selection: sel[which] });
    history.current[which].future = [];
    setMd((current) => ({ ...current, [which]: edit.text }));
    setSel((current) => ({ ...current, [which]: edit.selection }));
    if (forceSelection) setForced((current) => ({ ...current, [which]: edit.selection }));
    emit(which, edit.text);
  };

  const step = (which: Lang, direction: 'undo' | 'redo') => {
    const h = history.current[which];
    const from = direction === 'undo' ? h.past : h.future;
    const to = direction === 'undo' ? h.future : h.past;
    const entry = from.pop();
    if (!entry) return;
    to.push({ text: md[which], selection: sel[which] });
    setMd((current) => ({ ...current, [which]: entry.text }));
    setSel((current) => ({ ...current, [which]: entry.selection }));
    setForced((current) => ({ ...current, [which]: entry.selection }));
    emit(which, entry.text);
  };

  const focusText = (which: Lang) => areas.current[which]?.focus?.();

  const openLink = () => {
    const s = sel[lang];
    setLinkLabel(md[lang].slice(s.start, s.end));
    setPanel('link');
  };

  const openMap = () => {
    setMapEdit(mapAtOffset(md[lang], sel[lang].start));
    setPanel('map');
  };

  /** Write new texts for one or both languages with a single change event. */
  const commitTexts = (texts: Partial<Record<Lang, string>>, selection?: Selection) => {
    const nextValue = { ...latest.current };
    for (const which of ['fr', 'en'] as const) {
      const text = texts[which];
      if (text === undefined || text === md[which]) continue;
      history.current[which].past.push({ text: md[which], selection: sel[which] });
      history.current[which].future = [];
      nextValue[which] = markdownToHtml(text);
    }
    setMd((current) => ({ ...current, ...texts }));
    if (selection && texts[lang] !== undefined) {
      setSel((current) => ({ ...current, [lang]: selection }));
      setForced((current) => ({ ...current, [lang]: selection }));
    }
    onChange(nextValue);
  };

  const otherLang: Lang = lang === 'fr' ? 'en' : 'fr';
  const bothSet = showEnglish && md[otherLang].trim() !== '';

  const applyMap = (block: MapBlock) => {
    const texts: Partial<Record<Lang, string>> = {};
    let selection: Selection | undefined;
    let rank: number;
    if (mapEdit) {
      rank = mapEdit.n;
      texts[lang] = replaceMap(md[lang], rank, block);
    } else {
      const edit = insertBlock(md[lang], sel[lang], mapMdLine(block));
      rank = insertedMapRank(md[lang], edit.text);
      texts[lang] = edit.text;
      selection = edit.selection;
    }
    // The other language keeps its own label and address but shares location and zoom.
    if (bothSet && rank >= 0) texts[otherLang] = syncMapLocation(md[otherLang], rank, block);
    commitTexts(texts, selection);
    closePanel();
  };

  const deleteMap = () => {
    if (!mapEdit) return;
    const texts: Partial<Record<Lang, string>> = { [lang]: removeMap(md[lang], mapEdit.n) };
    if (bothSet) texts[otherLang] = removeMap(md[otherLang], mapEdit.n);
    commitTexts(texts);
    closePanel();
  };

  const onCommand = (command: ToolbarCommand) => {
    if (command === 'link') return openLink();
    if (command === 'image') return setPanel('image');
    if (command === 'map') return openMap();
    commit(lang, applyFormat(md[lang], sel[lang], command), true);
  };

  const closePanel = () => {
    setPanel(null);
    focusText(lang);
  };

  const onKeyPress = (event: KeyEventLike) => {
    if (Platform.OS !== 'web') return;
    const e = event.nativeEvent ?? event;
    if (!(e.ctrlKey || e.metaKey)) return;
    const key = (e.key ?? '').toLowerCase();
    const run = (fn: () => void) => {
      event.preventDefault?.();
      fn();
    };
    if (key === 'b') run(() => onCommand('bold'));
    else if (key === 'i') run(() => onCommand('italic'));
    else if (key === 'k') run(openLink);
    else if (key === 'z') run(() => step(lang, e.shiftKey ? 'redo' : 'undo'));
    else if (key === 'y') run(() => step(lang, 'redo'));
  };

  const uploaded = ({ media, altFr, altEn }: UploadedImage) => {
    const alt = lang === 'en' ? altEn || altFr : altFr;
    commit(lang, insertBlock(md[lang], sel[lang], imageMarkdown(media.id, alt)), true);
    closePanel();
  };

  const pressed = useMemo(() => pressedAt(md[lang], sel[lang]), [md, sel, lang]);

  const copyText = async () => {
    const text = showEnglish ? `${md.fr}\n\n---\n\n${md.en}` : md.fr;
    await Clipboard.setStringAsync(text);
    setCopied(true);
  };

  const changedBy = conflict?.changedBy?.displayName || t('richText.conflict.anotherStaff');
  const changedAt = conflict?.changedAt
    ? formatDateTime(conflict.changedAt, language, timeZone)
    : null;

  const issues = {
    link: visible.map((l) => invalidLinks(md[l])[0]).find((u) => u !== undefined),
    alt: visible.includes('fr') && hasImageWithoutAlt(md.fr),
  };

  return (
    <View testID={testID} className="gap-3">
      {conflict ? (
        <View
          testID="conflict-panel"
          role="alert"
          className="bg-card border-danger gap-3 rounded-card border-l-4 p-4"
        >
          <Text className="font-sans-semibold">{t('richText.conflict.title')}</Text>
          <Text testID="conflict-message">
            {changedAt
              ? t('richText.conflict.changedByAt', { name: changedBy, date: changedAt })
              : t('richText.conflict.changedBy', { name: changedBy })}
          </Text>
          <Text variant="muted">{t('richText.conflict.kept')}</Text>
          <View className="flex-row flex-wrap gap-2">
            <Button variant="outline" testID="conflict-copy" onPress={() => void copyText()}>
              <Text>{t('richText.conflict.copy')}</Text>
            </Button>
            {onLoadLatest ? (
              <Button variant="outline" testID="conflict-load" onPress={() => setConfirmLoad(true)}>
                <Text>{t('richText.conflict.load')}</Text>
              </Button>
            ) : null}
          </View>
          {copied ? (
            <Text role="status" variant="muted">
              {t('richText.conflict.copied')}
            </Text>
          ) : null}
        </View>
      ) : null}

      <View className="flex-row flex-wrap items-center justify-between gap-2">
        <Toolbar pressed={pressed} disabled={preview} onCommand={onCommand} withMap={allowMap} />
        <Button
          variant="outline"
          size="sm"
          testID="preview-toggle"
          role="button"
          {...(Platform.OS === 'web'
            ? ({ 'aria-pressed': preview } as object)
            : { accessibilityState: { selected: preview } })}
          onPress={() => setPreview((on) => !on)}
        >
          <Text>{t('richText.preview.toggle')}</Text>
        </Button>
      </View>

      {showEnglish && !wide ? (
        <View
          role="tablist"
          className="flex-row gap-2"
          accessibilityLabel={t('richText.language.label')}
        >
          {(['fr', 'en'] as const).map((which) => (
            <Button
              key={which}
              size="sm"
              variant={lang === which ? 'default' : 'outline'}
              testID={`lang-toggle-${which}`}
              role="tab"
              {...(Platform.OS === 'web'
                ? ({ 'aria-selected': lang === which } as object)
                : { accessibilityState: { selected: lang === which } })}
              onPress={() => setActive(which)}
            >
              <Text>{t(`richText.language.${which}`)}</Text>
            </Button>
          ))}
        </View>
      ) : null}

      {panel === 'link' ? (
        <LinkDialog
          initialLabel={linkLabel}
          onCancel={closePanel}
          onInsert={(label, url) => {
            commit(lang, insertLink(md[lang], sel[lang], label, url), true);
            closePanel();
          }}
        />
      ) : null}
      {panel === 'map' && allowMap ? (
        <MapDialog
          initial={mapEdit?.block ?? null}
          lang={lang}
          onApply={applyMap}
          onRemove={mapEdit ? deleteMap : undefined}
          onCancel={closePanel}
        />
      ) : null}
      {panel === 'image' ? (
        <ImageDialog showEnglish={showEnglish} onUploaded={uploaded} onCancel={closePanel} />
      ) : null}

      <View className={visible.length > 1 ? 'flex-row gap-4' : 'gap-3'}>
        {visible.map((which) => {
          const name = t(`richText.body.${which}`);
          return (
            <View key={which} className="min-w-0 flex-1 gap-2">
              {preview ? (
                <>
                  <Text className="font-sans-semibold">{t(`richText.preview.${which}`)}</Text>
                  <View
                    testID={`preview-${which}`}
                    className="border-divider rounded-card border p-3"
                  >
                    <RichText
                      value={{ fr: markdownToHtml(md.fr), en: markdownToHtml(md.en) || null }}
                      language={which}
                    />
                  </View>
                </>
              ) : (
                <>
                  <Label nativeID={`rich-text-${which}`}>{name}</Label>
                  <Textarea
                    ref={(node) => {
                      areas.current[which] = node as unknown as Focusable;
                    }}
                    testID={`body-${which}`}
                    aria-labelledby={`rich-text-${which}`}
                    accessibilityLabel={name}
                    numberOfLines={10}
                    className="min-h-48 font-mono"
                    value={md[which]}
                    selection={forced[which]}
                    {...({ lang: which } as object)}
                    onFocus={() => setActive(which)}
                    onChangeText={(text) => commit(which, { text, selection: sel[which] }, false)}
                    onSelectionChange={(event) => {
                      const next = event.nativeEvent.selection;
                      setSel((current) => ({ ...current, [which]: next }));
                      setForced((current) =>
                        current[which] ? { ...current, [which]: undefined } : current,
                      );
                    }}
                    onKeyPress={onKeyPress as never}
                  />
                </>
              )}
            </View>
          );
        })}
      </View>

      {issues.link ? (
        <Text role="alert" className="text-danger" testID="link-issue">
          {t('richText.errors.link', { url: issues.link })}
        </Text>
      ) : null}
      {issues.alt ? (
        <Text role="alert" className="text-danger" testID="alt-issue">
          {t('richText.errors.imageAlt')}
        </Text>
      ) : null}

      <ConfirmDestructive
        open={confirmLoad}
        onOpenChange={setConfirmLoad}
        title={t('richText.conflict.confirmTitle')}
        consequences={[t('richText.conflict.confirmLoss')]}
        confirmLabel={t('richText.conflict.confirmAction')}
        onConfirm={async () => {
          setConfirmLoad(false);
          setCopied(false);
          await onLoadLatest?.();
        }}
      />
    </View>
  );
}
