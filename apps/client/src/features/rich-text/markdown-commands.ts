/**
 * Pure text edits behind the rich-text toolbar (feature 007, FR-027). The editor keeps each
 * language as the Markdown subset of `convert.ts`; these functions apply a toolbar command to
 * that text and a selection, and tell which commands are "on" at the caret (the pressed state
 * of the toolbar buttons). No React, so the same code serves web and Android.
 */

export interface Selection {
  start: number;
  end: number;
}

export interface Edit {
  text: string;
  selection: Selection;
}

export type FormatCommand = 'h2' | 'h3' | 'bold' | 'italic' | 'ul' | 'ol';

export type PressedState = Record<'h2' | 'h3' | 'bold' | 'italic' | 'ul' | 'ol' | 'link', boolean>;

const BLOCK_PREFIX = /^(#{2,3} |- |\d+\. )/;

interface Pair {
  kind: 'strong' | 'em';
  open: number;
  close: number;
  size: number;
}

function lineBounds(text: string, index: number): { from: number; to: number } {
  const from = text.lastIndexOf('\n', index - 1) + 1;
  const next = text.indexOf('\n', index);
  return { from, to: next === -1 ? text.length : next };
}

/** Closed `**strong**` and `*em*` runs on one line, as absolute positions of their markers. */
function pairsOnLine(text: string, from: number, to: number): Pair[] {
  const pairs: Pair[] = [];
  let strongAt = -1;
  let emAt = -1;
  for (let i = from; i < to; i += 1) {
    const ch = text[i];
    if (ch === '\\') {
      i += 1;
    } else if (ch === '*' && text[i + 1] === '*') {
      if (strongAt === -1) strongAt = i;
      else {
        pairs.push({ kind: 'strong', open: strongAt, close: i, size: 2 });
        strongAt = -1;
      }
      i += 1;
    } else if (ch === '*') {
      if (emAt === -1) emAt = i;
      else {
        pairs.push({ kind: 'em', open: emAt, close: i, size: 1 });
        emAt = -1;
      }
    }
  }
  return pairs;
}

function enclosing(text: string, selection: Selection, kind: Pair['kind']): Pair | undefined {
  const { from, to } = lineBounds(text, selection.start);
  return pairsOnLine(text, from, to).find(
    (pair) =>
      pair.kind === kind &&
      pair.open + pair.size <= selection.start &&
      selection.end <= pair.close &&
      selection.end <= to,
  );
}

function insideLink(text: string, caret: number): boolean {
  const { from, to } = lineBounds(text, caret);
  const line = text.slice(from, to);
  const pattern = /!?\[(?:\\.|[^\]\\])*\]\((?:\\.|[^)\\])*\)/g;
  for (let m = pattern.exec(line); m; m = pattern.exec(line)) {
    if (m[0].startsWith('!')) continue;
    if (caret >= from + m.index && caret <= from + m.index + m[0].length) return true;
  }
  return false;
}

/** Which toolbar buttons are on at the caret (follows the selection, FR-027). */
export function pressedAt(text: string, selection: Selection): PressedState {
  const { from, to } = lineBounds(text, selection.start);
  const line = text.slice(from, to);
  return {
    h2: line.startsWith('## '),
    h3: line.startsWith('### '),
    ul: line.startsWith('- '),
    ol: /^\d+\. /.test(line),
    bold: enclosing(text, selection, 'strong') !== undefined,
    italic: enclosing(text, selection, 'em') !== undefined,
    link: insideLink(text, selection.start),
  };
}

function splice(text: string, from: number, to: number, insert: string): string {
  return text.slice(0, from) + insert + text.slice(to);
}

function wrap(text: string, selection: Selection, kind: Pair['kind']): Edit {
  const marker = kind === 'strong' ? '**' : '*';
  const pair = enclosing(text, selection, kind);
  if (pair) {
    const inner = text.slice(pair.open + pair.size, pair.close);
    return {
      text: splice(text, pair.open, pair.close + pair.size, inner),
      selection: {
        start: selection.start - pair.size,
        end: selection.end - pair.size,
      },
    };
  }
  const chosen = text.slice(selection.start, selection.end);
  return {
    text: splice(text, selection.start, selection.end, `${marker}${chosen}${marker}`),
    selection: {
      start: selection.start + marker.length,
      end: selection.end + marker.length,
    },
  };
}

function heading(text: string, selection: Selection, prefix: '## ' | '### '): Edit {
  const { from, to } = lineBounds(text, selection.start);
  const line = text.slice(from, to);
  const current = BLOCK_PREFIX.exec(line)?.[0] ?? '';
  const next = current === prefix ? '' : prefix;
  const delta = next.length - current.length;
  return {
    text: splice(text, from, from + current.length, next),
    selection: {
      start: Math.max(from, selection.start + delta),
      end: Math.max(from, selection.end + delta),
    },
  };
}

function list(text: string, selection: Selection, ordered: boolean): Edit {
  const first = lineBounds(text, selection.start);
  const last = lineBounds(text, selection.end);
  const lines = text.slice(first.from, last.to).split('\n');
  const isTarget = (line: string) => (ordered ? /^\d+\. /.test(line) : line.startsWith('- '));
  const remove = lines.every(isTarget);
  const out = lines.map((line, index) => {
    const body = line.replace(BLOCK_PREFIX, '');
    if (remove) return body;
    return `${ordered ? `${index + 1}. ` : '- '}${body}`;
  });
  const replaced = out.join('\n');
  const delta = out[0].length - lines[0].length;
  return {
    text: splice(text, first.from, last.to, replaced),
    selection: {
      start: Math.max(first.from, selection.start + delta),
      end: selection.end + (replaced.length - (last.to - first.from)),
    },
  };
}

/** Apply a formatting command to the text at the selection. */
export function applyFormat(text: string, selection: Selection, command: FormatCommand): Edit {
  switch (command) {
    case 'bold':
      return wrap(text, selection, 'strong');
    case 'italic':
      return wrap(text, selection, 'em');
    case 'h2':
      return heading(text, selection, '## ');
    case 'h3':
      return heading(text, selection, '### ');
    case 'ul':
      return list(text, selection, false);
    case 'ol':
      return list(text, selection, true);
  }
}

/** Put `snippet` in a paragraph of its own at the selection (links and images). */
export function insertBlock(text: string, selection: Selection, snippet: string): Edit {
  const before = text.slice(0, selection.start);
  const after = text.slice(selection.end);
  const lead =
    before === '' || before.endsWith('\n\n') ? '' : before.endsWith('\n') ? '\n' : '\n\n';
  const tail =
    after === '' || after.startsWith('\n\n') ? '' : after.startsWith('\n') ? '\n' : '\n\n';
  const caret = before.length + lead.length + snippet.length;
  return {
    text: `${before}${lead}${snippet}${tail}${after}`,
    selection: { start: caret, end: caret },
  };
}

const escapeText = (value: string) => value.replace(/[\\*[\]]/g, '\\$&');
const escapeUrl = (value: string) => value.replace(/[\\()]/g, '\\$&');

/** Insert `[label](url)` inline, replacing the selection. */
export function insertLink(text: string, selection: Selection, label: string, url: string): Edit {
  const snippet = `[${escapeText(label)}](${escapeUrl(url)})`;
  const caret = selection.start + snippet.length;
  return {
    text: splice(text, selection.start, selection.end, snippet),
    selection: { start: caret, end: caret },
  };
}

/** The Markdown for an uploaded image, as a paragraph of its own. */
export function imageMarkdown(mediaId: string, alt: string): string {
  return `![${escapeText(alt)}](media:${mediaId})`;
}

const ALLOWED_LINK = /^(https:\/\/[^\s/][^\s]*|mailto:[^\s]+|tel:[^\s]+|\/(?!\/)[^\s]*)$/i;

/** True when the address follows the link rule (FR-088): https, mailto, tel, or a site page. */
export function linkAllowed(url: string): boolean {
  return ALLOWED_LINK.test(url.trim());
}

/** Addresses of the links in the text that break the rule (FR-030). */
export function invalidLinks(markdown: string): string[] {
  const bad: string[] = [];
  const pattern = /(!?)\[(?:\\.|[^\]\\])*\]\(((?:\\.|[^)\\])*)\)/g;
  for (let m = pattern.exec(markdown); m; m = pattern.exec(markdown)) {
    if (m[1]) continue;
    const url = m[2].replace(/\\(.)/g, '$1');
    if (!linkAllowed(url)) bad.push(url);
  }
  return bad;
}

/** True when an image in the text has no alternative text. */
export function hasImageWithoutAlt(markdown: string): boolean {
  return /!\[\s*\]\(media:[^)]+\)/.test(markdown);
}
