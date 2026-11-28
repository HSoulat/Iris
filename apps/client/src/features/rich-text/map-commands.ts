/**
 * Pure helpers that find, replace, remove and synchronise `::map{…}` lines in the editor's
 * Markdown text (feature 011, FR-021, tasks T038). The n-th map line of one language matches the
 * n-th map line of the other; both must agree on location and zoom (`rich_text.map_mismatch`).
 */
import { mapMd, markdownToHtml, richTextBlocks, type MapBlock } from './convert';

const PREFIX = '::map{';

function isMapLine(line: string): boolean {
  return line.trim().startsWith(PREFIX);
}

/** The map block a `::map{…}` line holds, or null when the line is not a valid one. */
export function mapOfLine(line: string): MapBlock | null {
  const block = richTextBlocks(markdownToHtml(line.trim()))[0];
  return block && block.t === 'map' ? block : null;
}

/** Line indexes of the map lines, in order. */
export function mapLineIndexes(text: string): number[] {
  const out: number[] = [];
  text.split('\n').forEach((line, i) => {
    if (isMapLine(line)) out.push(i);
  });
  return out;
}

/** The map on the line that holds `offset` (a caret position) and its rank among the maps. */
export function mapAtOffset(text: string, offset: number): { n: number; block: MapBlock } | null {
  const lines = text.split('\n');
  let start = 0;
  let n = 0;
  for (const line of lines) {
    const end = start + line.length;
    if (isMapLine(line)) {
      if (offset >= start && offset <= end) {
        const block = mapOfLine(line);
        return block ? { n, block } : null;
      }
      n += 1;
    } else if (offset <= end) {
      return null;
    }
    start = end + 1;
  }
  return null;
}

/** Rank of the map line that `after` has and `before` has not (a block that was just inserted). */
export function insertedMapRank(before: string, after: string): number {
  const a = before.split('\n');
  const b = after.split('\n');
  let p = 0;
  while (p < a.length && p < b.length && a[p] === b[p]) p += 1;
  const at = b.findIndex((line, i) => i >= p && isMapLine(line));
  if (at < 0) return -1;
  return b.slice(0, at).filter(isMapLine).length;
}

function withLines(text: string, change: (lines: string[], maps: number[]) => void): string {
  const lines = text.split('\n');
  change(lines, mapLineIndexes(text));
  return lines.join('\n');
}

/** The n-th map line replaced by `block`; the text is returned unchanged when there is none. */
export function replaceMap(text: string, n: number, block: MapBlock): string {
  return withLines(text, (lines, maps) => {
    const at = maps[n];
    if (at !== undefined) lines[at] = mapMd(block);
  });
}

/** The n-th map line removed together with one of the blank lines around it. */
export function removeMap(text: string, n: number): string {
  return withLines(text, (lines, maps) => {
    const at = maps[n];
    if (at === undefined) return;
    const blankBefore = at > 0 && lines[at - 1]!.trim() === '';
    const blankAfter = at + 1 < lines.length && lines[at + 1]!.trim() === '';
    const drop = blankBefore && blankAfter ? 2 : 1;
    lines.splice(blankBefore && !blankAfter ? at - 1 : at, drop);
  }).replace(/^\s*\n/, '');
}

/**
 * Put the location and zoom of `block` on the n-th map of the other language, keeping its label
 * and address. When it has no n-th map, one is added at the end with an empty label.
 */
export function syncMapLocation(text: string, n: number, block: MapBlock): string {
  const lines = text.split('\n');
  const at = mapLineIndexes(text)[n];
  const current = at === undefined ? null : mapOfLine(lines[at]!);
  const next: MapBlock = {
    ...block,
    label: current?.label ?? '',
    address: current?.address ?? '',
  };
  if (at !== undefined) return replaceMap(text, n, next);
  const trimmed = text.trimEnd();
  return trimmed ? `${trimmed}\n\n${mapMd(next)}` : mapMd(next);
}
