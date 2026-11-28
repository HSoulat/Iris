/**
 * Pure converter between the documented Markdown subset and the allowlisted HTML (feature 007,
 * FR-026/FR-027, research R5). No DOM and no dependency, so it runs the same on web and native.
 *
 * Markdown subset: `##`, `###` headings, `**strong**`, `*em*`, `- ` bullet lists, `1. ` numbered
 * lists, `[text](url)` links and `![alt](media:ID)` images. A blank line separates blocks and a
 * line break inside a paragraph is a hard break. Special characters in text are escaped with a
 * backslash (`\*`, `\[`, `\]`, `\\`, and `\#`, `\-`, `1\.` at the start of a line).
 *
 * HTML allowlist (matches `services/studio/src/studio/domain/rich_text.py`): `p br h2 h3 strong
 * em ul ol li a[href] img[data-media-id alt]`. Anything else is dropped and only its text is
 * kept (`blockquote`, `h1`, `h4`-`h6` and `div` become paragraphs; `script`/`style` vanish).
 * Links whose scheme is not `https:`, `mailto:`, `tel:`, a `/` path, or a `#` anchor become plain
 * text, as do images without a media id.
 *
 * Both directions go through one normalised tree, so `htmlToMarkdown(markdownToHtml(x))` and
 * `markdownToHtml(htmlToMarkdown(x))` are stable for canonical input. The canonical HTML has no
 * whitespace between blocks, trimmed lines, no empty elements, no nested same-kind formatting
 * and `<br>` only inside paragraphs. Known limit: an emphasis that begins directly with a strong
 * run (`*` followed by `**`) is ambiguous in this subset and is not guaranteed to round-trip.
 */

type Inline =
  | { t: 'text'; v: string }
  | { t: 'br' }
  | { t: 'strong' | 'em'; c: Inline[] }
  | { t: 'a'; href: string; c: Inline[] }
  | { t: 'img'; id: string; alt: string };

type TextBlock = { t: 'p'; c: Inline[] } | { t: 'h2'; c: Inline[] } | { t: 'h3'; c: Inline[] };
type ListBlock = { t: 'ul'; items: Inline[][] } | { t: 'ol'; items: Inline[][] };
/**
 * A map block (feature 011, FR-021): `<div data-iris-map data-lat data-lon data-zoom data-label
 * data-address>` in HTML and one `::map{lat=… lon=… zoom=… label="…" address="…"}` line in the
 * Markdown subset. Latitude -90..90 and longitude -180..180 with at most 6 decimals, zoom an
 * integer 10..19, label up to 80 and address up to 200 characters. A block with a coordinate
 * outside its range is dropped.
 */
export interface MapBlock {
  t: 'map';
  lat: number;
  lon: number;
  zoom: number;
  label: string;
  address: string;
}
type Block = TextBlock | ListBlock | MapBlock;

export const MAP_LABEL_MAX = 80;
export const MAP_ADDRESS_MAX = 200;
export const MAP_ZOOM_MIN = 10;
export const MAP_ZOOM_MAX = 19;

const DECIMAL = /^-?\d+(\.\d+)?$/;

function round6(value: number): number {
  return Math.round(value * 1e6) / 1e6 || 0;
}

/** A map block from raw attribute text, or null when a coordinate is missing or out of range. */
export function makeMapBlock(raw: {
  lat?: string;
  lon?: string;
  zoom?: string;
  label?: string;
  address?: string;
}): MapBlock | null {
  if (!raw.lat || !raw.lon || !DECIMAL.test(raw.lat.trim()) || !DECIMAL.test(raw.lon.trim())) {
    return null;
  }
  const lat = round6(Number(raw.lat));
  const lon = round6(Number(raw.lon));
  if (lat < -90 || lat > 90 || lon < -180 || lon > 180) return null;
  const zoomValue = Number(raw.zoom);
  const zoom = Number.isFinite(zoomValue)
    ? Math.min(MAP_ZOOM_MAX, Math.max(MAP_ZOOM_MIN, Math.round(zoomValue)))
    : 16;
  const plain = (value: string | undefined, max: number): string =>
    (value ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
  return {
    t: 'map',
    lat,
    lon,
    zoom,
    label: plain(raw.label, MAP_LABEL_MAX),
    address: plain(raw.address, MAP_ADDRESS_MAX),
  };
}

// ---------------------------------------------------------------------------------------------
// Normalisation

interface Flags {
  strong: boolean;
  em: boolean;
  a: boolean;
}

function normPass(nodes: Inline[], flags: Flags): Inline[] {
  const out: Inline[] = [];
  const push = (node: Inline): void => {
    const last = out[out.length - 1];
    if (last && last.t === 'text' && node.t === 'text') {
      last.v += node.v;
    } else if (last && node.t === 'strong' && last.t === 'strong') {
      last.c = [...last.c, ...node.c];
    } else if (last && node.t === 'em' && last.t === 'em') {
      last.c = [...last.c, ...node.c];
    } else if (last && node.t === 'br' && last.t === 'br') {
      // collapsed later by line handling
      out.push(node);
    } else {
      out.push(node.t === 'text' ? { ...node } : node);
    }
  };
  for (const node of nodes) {
    if (node.t === 'text') {
      if (node.v !== '') push(node);
    } else if (node.t === 'strong' || node.t === 'em') {
      const inner = normPass(node.c, { ...flags, [node.t]: true });
      if (flags[node.t]) inner.forEach(push);
      else if (inner.length > 0) push({ t: node.t, c: inner });
    } else if (node.t === 'a') {
      const inner = normPass(node.c, { ...flags, a: true });
      if (flags.a) inner.forEach(push);
      else if (inner.length > 0) push({ t: 'a', href: node.href, c: inner });
    } else {
      push(node);
    }
  }
  return out;
}

function normInline(nodes: Inline[]): Inline[] {
  let current = nodes;
  let key = '';
  for (let i = 0; i < 4; i += 1) {
    current = normPass(current, { strong: false, em: false, a: false });
    const next = JSON.stringify(current);
    if (next === key) break;
    key = next;
  }
  return current;
}

function trimSide(nodes: Inline[], left: boolean): Inline[] {
  const arr = left ? [...nodes] : [...nodes].reverse();
  const out: Inline[] = [];
  let done = false;
  for (const n of arr) {
    if (done) {
      out.push(n);
    } else if (n.t === 'text') {
      const v = left ? n.v.trimStart() : n.v.trimEnd();
      if (v === '') continue;
      out.push({ t: 'text', v });
      done = true;
    } else if (n.t === 'strong' || n.t === 'em' || n.t === 'a') {
      const c = trimSide(n.c, left);
      if (c.length === 0) continue;
      out.push({ ...n, c });
      done = true;
    } else {
      out.push(n);
      done = true;
    }
  }
  return left ? out : out.reverse();
}

function trimAll(nodes: Inline[]): Inline[] {
  return normInline(trimSide(trimSide(nodes, true), false));
}

function flattenBreaks(nodes: Inline[]): Inline[] {
  return nodes.map((n): Inline => {
    if (n.t === 'br') return { t: 'text', v: ' ' };
    if (n.t === 'strong' || n.t === 'em' || n.t === 'a') return { ...n, c: flattenBreaks(n.c) };
    return n;
  });
}

/** Split a paragraph at its breaks, trim every line, and drop empty lines. */
function paragraphLines(nodes: Inline[]): Inline[][] {
  const lines: Inline[][] = [[]];
  for (const n of normInline(nodes)) {
    if (n.t === 'br') lines.push([]);
    else lines[lines.length - 1]!.push(n);
  }
  return lines.map(trimAll).filter((line) => line.length > 0);
}

function normBlocks(blocks: Block[]): Block[] {
  const out: Block[] = [];
  for (const b of blocks) {
    if (b.t === 'map') {
      out.push(b);
    } else if (b.t === 'ul' || b.t === 'ol') {
      const items = b.items
        .map((item) => trimAll(flattenBreaks(normInline(item))))
        .filter((i) => i.length);
      if (items.length > 0) out.push({ t: b.t, items });
    } else if (b.t === 'p') {
      const lines = paragraphLines(b.c);
      const c: Inline[] = [];
      lines.forEach((line, i) => {
        if (i > 0) c.push({ t: 'br' });
        c.push(...line);
      });
      if (c.length > 0) out.push({ t: 'p', c });
    } else {
      const c = trimAll(flattenBreaks(normInline(b.c)));
      if (c.length > 0) out.push({ t: b.t, c });
    }
  }
  return out;
}

// ---------------------------------------------------------------------------------------------
// HTML parsing

interface El {
  tag: string;
  attrs: Record<string, string>;
  children: Node[];
}
type Node = El | string;

const VOID = new Set(['br', 'img', 'hr', 'input', 'meta', 'link', 'wbr']);
const NAMED: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
};

function decode(value: string): string {
  return value.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, body: string) => {
    if (body[0] === '#') {
      const code =
        body[1]!.toLowerCase() === 'x' ? parseInt(body.slice(2), 16) : parseInt(body.slice(1), 10);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff
        ? String.fromCodePoint(code)
        : whole;
    }
    return NAMED[body.toLowerCase()] ?? whole;
  });
}

function parseAttrs(source: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  const re = /([^\s=/]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+)))?/g;
  for (let m = re.exec(source); m; m = re.exec(source)) {
    attrs[m[1]!.toLowerCase()] = decode(m[2] ?? m[3] ?? m[4] ?? '');
  }
  return attrs;
}

function parseHtml(html: string): Node[] {
  const cleaned = html.replace(/<(script|style)\b[\s\S]*?<\/\1\s*>/gi, '');
  const root: El = { tag: '', attrs: {}, children: [] };
  const stack: El[] = [root];
  const re = /<!--[\s\S]*?-->|<(\/?)([a-zA-Z][a-zA-Z0-9]*)((?:"[^"]*"|'[^']*'|[^>"'])*)>|[^<]+|</g;
  for (let m = re.exec(cleaned); m; m = re.exec(cleaned)) {
    const top = stack[stack.length - 1]!;
    if (m[2] !== undefined) {
      const tag = m[2].toLowerCase();
      if (m[1]) {
        for (let i = stack.length - 1; i > 0; i -= 1) {
          if (stack[i]!.tag === tag) {
            stack.length = i;
            break;
          }
        }
      } else {
        const el: El = { tag, attrs: parseAttrs(m[3] ?? ''), children: [] };
        top.children.push(el);
        if (!VOID.has(tag) && !(m[3] ?? '').trimEnd().endsWith('/')) stack.push(el);
      }
    } else if (!m[0].startsWith('<!--')) {
      top.children.push(m[0] === '<' ? '<' : decode(m[0]));
    }
  }
  return root.children;
}

/** The backend's link rule: `https:`, `mailto:`, `tel:`, a `/` path, or a `#` anchor. */
function hrefAllowed(href: string): boolean {
  // eslint-disable-next-line no-control-regex
  const value = href.replace(/[\x00-\x20\x7f]+/g, '').toLowerCase();
  if (value.startsWith('//')) return false;
  if (value.startsWith('/') || value.startsWith('#')) return true;
  return /^(https:|mailto:|tel:)/.test(value);
}

function inlineOf(nodes: Node[], out: Inline[]): void {
  for (const n of nodes) {
    if (typeof n === 'string') {
      out.push({ t: 'text', v: n.replace(/\s+/g, ' ') });
      continue;
    }
    const inner = (): Inline[] => {
      const c: Inline[] = [];
      inlineOf(n.children, c);
      return c;
    };
    switch (n.tag) {
      case 'br':
        out.push({ t: 'br' });
        break;
      case 'strong':
      case 'b':
        out.push({ t: 'strong', c: inner() });
        break;
      case 'em':
      case 'i':
        out.push({ t: 'em', c: inner() });
        break;
      case 'a': {
        const href = n.attrs.href;
        if (href !== undefined && hrefAllowed(href)) out.push({ t: 'a', href, c: inner() });
        else out.push(...inner());
        break;
      }
      case 'img': {
        const id = n.attrs['data-media-id'];
        if (id) out.push({ t: 'img', id, alt: n.attrs.alt ?? '' });
        break;
      }
      case 'li':
        out.push(...inner(), { t: 'text', v: ' ' });
        break;
      default:
        out.push(...inner());
    }
  }
}

const PARAGRAPH_LIKE = new Set(['p', 'h1', 'h4', 'h5', 'h6']);
const CONTAINERS = new Set([
  'blockquote',
  'div',
  'section',
  'article',
  'body',
  'html',
  'main',
  'header',
  'footer',
  'figure',
]);

function collectBlocks(nodes: Node[]): Block[] {
  const blocks: Block[] = [];
  let loose: Inline[] = [];
  const flush = (): void => {
    if (loose.length > 0) blocks.push({ t: 'p', c: loose });
    loose = [];
  };
  for (const n of nodes) {
    if (typeof n !== 'string' && n.tag === 'div' && n.attrs['data-iris-map'] !== undefined) {
      flush();
      const map = makeMapBlock({
        lat: n.attrs['data-lat'],
        lon: n.attrs['data-lon'],
        zoom: n.attrs['data-zoom'],
        label: n.attrs['data-label'],
        address: n.attrs['data-address'],
      });
      if (map) blocks.push(map);
    } else if (
      typeof n !== 'string' &&
      (PARAGRAPH_LIKE.has(n.tag) || n.tag === 'h2' || n.tag === 'h3')
    ) {
      flush();
      const c: Inline[] = [];
      inlineOf(n.children, c);
      blocks.push({ t: n.tag === 'h2' || n.tag === 'h3' ? n.tag : 'p', c });
    } else if (typeof n !== 'string' && (n.tag === 'ul' || n.tag === 'ol')) {
      flush();
      const items = n.children
        .filter((child): child is El => typeof child !== 'string' && child.tag === 'li')
        .map((li) => {
          const c: Inline[] = [];
          inlineOf(li.children, c);
          return c;
        });
      blocks.push({ t: n.tag, items });
    } else if (typeof n !== 'string' && CONTAINERS.has(n.tag)) {
      flush();
      blocks.push(...collectBlocks(n.children));
    } else {
      inlineOf([n], loose);
    }
  }
  flush();
  return blocks;
}

// ---------------------------------------------------------------------------------------------
// HTML rendering

function escHtml(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function escAttr(value: string): string {
  return escHtml(value).replace(/"/g, '&quot;');
}

function inlineHtml(nodes: Inline[]): string {
  return nodes
    .map((n): string => {
      switch (n.t) {
        case 'text':
          return escHtml(n.v);
        case 'br':
          return '<br>';
        case 'strong':
        case 'em':
          return `<${n.t}>${inlineHtml(n.c)}</${n.t}>`;
        case 'a':
          return `<a href="${escAttr(n.href)}">${inlineHtml(n.c)}</a>`;
        case 'img':
          return `<img data-media-id="${escAttr(n.id)}" alt="${escAttr(n.alt)}">`;
      }
    })
    .join('');
}

function mapHtml(b: MapBlock): string {
  const label = b.label ? ` data-label="${escAttr(b.label)}"` : '';
  const address = b.address ? ` data-address="${escAttr(b.address)}"` : '';
  return `<div data-iris-map="" data-lat="${b.lat}" data-lon="${b.lon}" data-zoom="${b.zoom}"${label}${address}></div>`;
}

function blocksHtml(blocks: Block[]): string {
  return blocks
    .map((b): string =>
      b.t === 'map'
        ? mapHtml(b)
        : b.t === 'ul' || b.t === 'ol'
          ? `<${b.t}>${b.items.map((i) => `<li>${inlineHtml(i)}</li>`).join('')}</${b.t}>`
          : `<${b.t}>${inlineHtml(b.c)}</${b.t}>`,
    )
    .join('');
}

// ---------------------------------------------------------------------------------------------
// Markdown rendering

function escMd(value: string): string {
  return value.replace(/[\\*[\]]/g, '\\$&');
}

function escUrl(value: string): string {
  return value.replace(/\s/g, '%20').replace(/[\\()]/g, '\\$&');
}

function inlineMd(nodes: Inline[]): string {
  return nodes
    .map((n): string => {
      switch (n.t) {
        case 'text':
          return escMd(n.v);
        case 'br':
          return '\n';
        case 'strong':
          return `**${inlineMd(n.c)}**`;
        case 'em':
          return `*${inlineMd(n.c)}*`;
        case 'a':
          return `[${inlineMd(n.c)}](${escUrl(n.href)})`;
        case 'img':
          return `![${escMd(n.alt.replace(/\s+/g, ' '))}](media:${escUrl(n.id)})`;
      }
    })
    .join('');
}

/** Protect a line that would otherwise read as a block marker. */
function lineStart(line: string): string {
  if (line.startsWith('#')) return `\\${line}`;
  if (line.startsWith('::map{')) return `\\${line}`;
  if (/^-(\s|$)/.test(line)) return `\\${line}`;
  return line.replace(/^(\d+)\. /, '$1\\. ');
}

function quoteMd(value: string): string {
  return `"${value.replace(/[\\"]/g, '\\$&')}"`;
}

/** The `::map{…}` line of a map block. */
export function mapMd(b: MapBlock): string {
  const label = b.label ? ` label=${quoteMd(b.label)}` : '';
  const address = b.address ? ` address=${quoteMd(b.address)}` : '';
  return `::map{lat=${b.lat} lon=${b.lon} zoom=${b.zoom}${label}${address}}`;
}

function blocksMd(blocks: Block[]): string {
  return blocks
    .map((b): string => {
      if (b.t === 'map') return mapMd(b);
      if (b.t === 'h2') return `## ${inlineMd(b.c)}`;
      if (b.t === 'h3') return `### ${inlineMd(b.c)}`;
      if (b.t === 'ul') return b.items.map((i) => `- ${inlineMd(i)}`).join('\n');
      if (b.t === 'ol') return b.items.map((i, k) => `${k + 1}. ${inlineMd(i)}`).join('\n');
      return inlineMd(b.c).split('\n').map(lineStart).join('\n');
    })
    .join('\n\n');
}

// ---------------------------------------------------------------------------------------------
// Markdown parsing

const MD_ESCAPABLE = '\\*[]()!#-.:';

function unescapeMd(value: string): string {
  return value.replace(/\\(.)/g, (whole, ch: string) => (MD_ESCAPABLE.includes(ch) ? ch : whole));
}

/** Index of the first unescaped `needle` at or after `from`, or -1. */
function findUnescaped(s: string, needle: string, from: number): number {
  for (let i = from; i < s.length; i += 1) {
    if (s[i] === '\\') i += 1;
    else if (s[i] === needle) return i;
  }
  return -1;
}

interface Parsed {
  nodes: Inline[];
  end: number;
  closed: boolean;
}

function parseInline(s: string, start: number, stop: '' | '*' | '**', links: boolean): Parsed {
  const nodes: Inline[] = [];
  let text = '';
  const flush = (): void => {
    if (text) nodes.push({ t: 'text', v: text.replace(/\s+/g, ' ') });
    text = '';
  };
  let i = start;
  while (i < s.length) {
    const ch = s[i]!;
    if (ch === '\\' && i + 1 < s.length && MD_ESCAPABLE.includes(s[i + 1]!)) {
      text += s[i + 1];
      i += 2;
    } else if (ch === '*') {
      let run = 0;
      while (s[i + run] === '*') run += 1;
      if (stop === '*' && run !== 2) {
        flush();
        return { nodes, end: i + 1, closed: true };
      }
      if (stop === '**' && run >= 2) {
        flush();
        return { nodes, end: i + 2, closed: true };
      }
      const kind = run >= 2 ? 'strong' : 'em';
      const width = kind === 'strong' ? 2 : 1;
      const inner = parseInline(s, i + width, kind === 'strong' ? '**' : '*', links);
      if (inner.closed) {
        flush();
        nodes.push({ t: kind, c: inner.nodes });
        i = inner.end;
      } else {
        text += '*'.repeat(width);
        i += width;
      }
    } else if (links && (ch === '[' || (ch === '!' && s[i + 1] === '['))) {
      const image = ch === '!';
      const open = image ? i + 1 : i;
      const close = findUnescaped(s, ']', open + 1);
      const paren = close >= 0 && s[close + 1] === '(' ? findUnescaped(s, ')', close + 2) : -1;
      if (paren < 0) {
        text += ch;
        i += 1;
        continue;
      }
      const label = s.slice(open + 1, close);
      const url = unescapeMd(s.slice(close + 2, paren));
      flush();
      if (image) {
        const media = /^media:([A-Za-z0-9_-]+)$/.exec(url);
        const alt = unescapeMd(label);
        if (media) nodes.push({ t: 'img', id: media[1]!, alt });
        else if (alt) nodes.push({ t: 'text', v: alt });
      } else {
        const c = parseInline(label, 0, '', false).nodes;
        if (hrefAllowed(url)) nodes.push({ t: 'a', href: url, c });
        else nodes.push(...c);
      }
      i = paren + 1;
    } else {
      text += ch;
      i += 1;
    }
  }
  flush();
  return { nodes, end: i, closed: false };
}

function inlineFromMd(line: string): Inline[] {
  return parseInline(line, 0, '', true).nodes;
}

/** The attributes of a `::map{…}` line: bare words or `"quoted"` values with `\"` and `\\`. */
function parseMapDirective(line: string): MapBlock | null {
  const m = /^::map\{(.*)\}$/.exec(line);
  if (!m) return null;
  const attrs: Record<string, string> = {};
  const re = /\s*([a-z]+)=(?:"((?:[^"\\]|\\.)*)"|([^\s"]+))/gy;
  const body = m[1]!;
  let end = 0;
  for (let a = re.exec(body); a; a = re.exec(body)) {
    attrs[a[1]!] = a[2] !== undefined ? a[2].replace(/\\(.)/g, '$1') : a[3]!;
    end = re.lastIndex;
  }
  if (body.slice(end).trim() !== '') return null;
  return makeMapBlock(attrs);
}

function parseMarkdown(markdown: string): Block[] {
  const blocks: Block[] = [];
  let para: Inline[][] = [];
  const flushPara = (): void => {
    if (para.length === 0) return;
    const c: Inline[] = [];
    para.forEach((line, i) => {
      if (i > 0) c.push({ t: 'br' });
      c.push(...line);
    });
    blocks.push({ t: 'p', c });
    para = [];
  };
  const last = (): Block | undefined => blocks[blocks.length - 1];
  let listOpen = false;
  for (const raw of markdown.split(/\r?\n/)) {
    const line = raw.trim();
    let m: RegExpExecArray | null;
    if (line === '') {
      flushPara();
      listOpen = false;
    } else if (line.startsWith('::map{') && line.endsWith('}')) {
      flushPara();
      listOpen = false;
      const map = parseMapDirective(line);
      if (map) blocks.push(map);
    } else if ((m = /^(#{2,3}) +(.*)$/.exec(line))) {
      flushPara();
      listOpen = false;
      blocks.push({ t: m[1]!.length === 2 ? 'h2' : 'h3', c: inlineFromMd(m[2]!) });
    } else if ((m = /^(-|\d+\.) +(.*)$/.exec(line))) {
      flushPara();
      const kind = m[1] === '-' ? 'ul' : 'ol';
      const prev = last();
      if (listOpen && prev && prev.t === kind && (prev.t === 'ul' || prev.t === 'ol'))
        prev.items.push(inlineFromMd(m[2]!));
      else blocks.push({ t: kind, items: [inlineFromMd(m[2]!)] });
      listOpen = true;
    } else if (listOpen) {
      const prev = last();
      if (prev && (prev.t === 'ul' || prev.t === 'ol')) {
        prev.items[prev.items.length - 1]!.push({ t: 'text', v: ' ' }, ...inlineFromMd(line));
      }
    } else {
      para.push(inlineFromMd(line));
    }
  }
  flushPara();
  return blocks;
}

// ---------------------------------------------------------------------------------------------
// Public API

/** Allowlisted HTML (or any HTML) to the Markdown subset; non-allowlisted markup becomes text. */
export function htmlToMarkdown(html: string | null | undefined): string {
  return blocksMd(normBlocks(collectBlocks(parseHtml(html ?? ''))));
}

/** The Markdown subset to canonical allowlisted HTML (text is escaped, unsafe links dropped). */
export function markdownToHtml(markdown: string | null | undefined): string {
  return blocksHtml(normBlocks(parseMarkdown(markdown ?? '')));
}

/** Canonical form of any HTML: what `markdownToHtml(htmlToMarkdown(html))` yields. */
export function normalizeHtml(html: string | null | undefined): string {
  return blocksHtml(normBlocks(collectBlocks(parseHtml(html ?? ''))));
}

/** Inline and block nodes of the canonical tree, for renderers that draw the allowlist natively. */
export type RichInline = Inline;
export type RichBlock = Block;

/** Allowlisted HTML as the canonical block tree (anything else is already plain text). */
export function richTextBlocks(html: string | null | undefined): RichBlock[] {
  return normBlocks(collectBlocks(parseHtml(html ?? '')));
}
