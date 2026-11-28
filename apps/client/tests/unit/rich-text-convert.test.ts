import {
  htmlToMarkdown,
  markdownToHtml,
  normalizeHtml,
} from '../../src/features/rich-text/convert';

/** Canonical HTML for every allowlisted construct, paired with its Markdown. */
const CASES: Array<[string, string, string]> = [
  ['paragraph', 'Hello world', '<p>Hello world</p>'],
  ['two paragraphs', 'One\n\nTwo', '<p>One</p><p>Two</p>'],
  ['line break', 'One\nTwo', '<p>One<br>Two</p>'],
  ['h2', '## Title', '<h2>Title</h2>'],
  ['h3', '### Sub', '<h3>Sub</h3>'],
  ['strong', 'a **b** c', '<p>a <strong>b</strong> c</p>'],
  ['em', 'a *b* c', '<p>a <em>b</em> c</p>'],
  ['bullets', '- one\n- two', '<ul><li>one</li><li>two</li></ul>'],
  ['numbers', '1. one\n2. two', '<ol><li>one</li><li>two</li></ol>'],
  [
    'link',
    'see [site](https://example.org/a)',
    '<p>see <a href="https://example.org/a">site</a></p>',
  ],
  ['image', 'x ![Mat](media:abc-123) y', '<p>x <img data-media-id="abc-123" alt="Mat"> y</p>'],
  ['strong containing em', '**a *b* c**', '<p><strong>a <em>b</em> c</strong></p>'],
  ['em containing strong', '*a **b** c*', '<p><em>a <strong>b</strong> c</em></p>'],
  ['strong then em', '**a***b*', '<p><strong>a</strong><em>b</em></p>'],
  ['em then strong', '*a***b**', '<p><em>a</em><strong>b</strong></p>'],
  [
    'formatted link',
    '[**bold** link](/news)',
    '<p><a href="/news"><strong>bold</strong> link</a></p>',
  ],
  ['strong around link', '**[x](#top)**', '<p><strong><a href="#top">x</a></strong></p>'],
  ['formatted list item', '- **a** and *b*', '<ul><li><strong>a</strong> and <em>b</em></li></ul>'],
  [
    'mixed document',
    '## T\n\nIntro\n\n- a\n- b\n\n1. c\n\n### S\n\nEnd',
    '<h2>T</h2><p>Intro</p><ul><li>a</li><li>b</li></ul><ol><li>c</li></ol><h3>S</h3><p>End</p>',
  ],
  ['escaped markup characters', 'a \\*b\\* \\[c\\] \\\\', '<p>a *b* [c] \\</p>'],
  ['escaped block markers', '\\## no\n\\- no\n1\\. no', '<p>## no<br>- no<br>1. no</p>'],
  ['html entities', 'a & b <c>', '<p>a &amp; b &lt;c&gt;</p>'],
  [
    'url with parentheses',
    '[w](https://e.org/a\\(b\\))',
    '<p><a href="https://e.org/a(b)">w</a></p>',
  ],
];

describe('rich-text convert: documented constructs', () => {
  it.each(CASES)('%s: Markdown to HTML', (_name, markdown, html) => {
    expect(markdownToHtml(markdown)).toBe(html);
  });

  it.each(CASES)('%s: HTML to Markdown', (_name, markdown, html) => {
    expect(htmlToMarkdown(html)).toBe(markdown);
  });

  it.each(CASES)('%s: round trips are stable both ways', (_name, markdown, html) => {
    expect(htmlToMarkdown(markdownToHtml(markdown))).toBe(markdown);
    expect(markdownToHtml(htmlToMarkdown(html))).toBe(html);
  });

  it('treats empty and missing input as empty', () => {
    expect(markdownToHtml('')).toBe('');
    expect(markdownToHtml(null)).toBe('');
    expect(htmlToMarkdown('')).toBe('');
    expect(htmlToMarkdown(undefined)).toBe('');
  });

  it('numbers a list from one whatever the source numbers say', () => {
    expect(htmlToMarkdown(markdownToHtml('3. a\n7. b'))).toBe('1. a\n2. b');
  });
});

describe('rich-text convert: text outside the allowlist becomes plain text', () => {
  it('drops unknown tags and keeps their text', () => {
    expect(htmlToMarkdown('<p>a <span style="x">b</span> <u>c</u></p>')).toBe('a b c');
  });

  it('turns blockquote and other headings into paragraphs', () => {
    expect(normalizeHtml('<blockquote>Quote</blockquote><h1>Big</h1><h4>Small</h4>')).toBe(
      '<p>Quote</p><p>Big</p><p>Small</p>',
    );
  });

  it('removes scripts, styles, comments and event attributes', () => {
    const html = '<script>alert(1)</script><style>p{}</style><!-- hi --><p onclick="x()">Safe</p>';
    expect(normalizeHtml(html)).toBe('<p>Safe</p>');
  });

  it('keeps loose text and maps b and i to strong and em', () => {
    expect(normalizeHtml('plain <b>bold</b> <i>it</i>')).toBe(
      '<p>plain <strong>bold</strong> <em>it</em></p>',
    );
  });

  it.each(['javascript:alert(1)', 'http://example.org', '//evil.example', 'data:text/html,x'])(
    'turns a link to %s into plain text (both directions)',
    (href) => {
      expect(normalizeHtml(`<p><a href="${href}">click</a></p>`)).toBe('<p>click</p>');
      expect(markdownToHtml(`[click](${href.replace(/[()]/g, '\\$&')})`)).toBe('<p>click</p>');
    },
  );

  it('drops images without a media id and keeps the alt of non-media Markdown images', () => {
    expect(normalizeHtml('<p>a<img src="x.png" alt="y">b</p>')).toBe('<p>ab</p>');
    expect(markdownToHtml('![Logo](https://e.org/x.png)')).toBe('<p>Logo</p>');
  });

  it('does not let Markdown inject HTML', () => {
    expect(markdownToHtml('<img src=x onerror=alert(1)>')).toBe(
      '<p>&lt;img src=x onerror=alert(1)&gt;</p>',
    );
    expect(markdownToHtml('[a"b](/x"y)')).toBe('<p><a href="/x&quot;y">a"b</a></p>');
  });

  it('treats unmatched markers as literal text that survives a round trip', () => {
    const html = markdownToHtml('a ** b * c [d](');
    expect(html).toBe('<p>a ** b * c [d](</p>');
    expect(markdownToHtml(htmlToMarkdown(html))).toBe(html);
  });

  it('decodes entities when reading HTML', () => {
    expect(htmlToMarkdown('<p>a &amp; b &lt; &#65;&nbsp;c</p>')).toBe('a & b < A c');
  });
});

describe('rich-text convert: nesting edge cases', () => {
  it('collapses nested same-kind formatting', () => {
    expect(normalizeHtml('<p><strong>a <strong>b</strong></strong></p>')).toBe(
      '<p><strong>a b</strong></p>',
    );
    expect(normalizeHtml('<p><em><em>a</em></em></p>')).toBe('<p><em>a</em></p>');
  });

  it('merges adjacent same-kind formatting so the Markdown stays parsable', () => {
    const markdown = htmlToMarkdown('<p><em>a</em><em>b</em></p>');
    expect(markdown).toBe('*ab*');
    expect(markdownToHtml(markdown)).toBe('<p><em>ab</em></p>');
  });

  it('drops empty elements and empty blocks', () => {
    expect(normalizeHtml('<p></p><p> </p><p><strong></strong>x</p><ul></ul><h2> </h2>')).toBe(
      '<p>x</p>',
    );
  });

  it('flattens a link inside a link and a paragraph inside a list item', () => {
    expect(
      normalizeHtml('<p><a href="/a">x <a href="/b">y</a></a></p><ul><li><p>item</p></li></ul>'),
    ).toBe('<p><a href="/a">x y</a></p><ul><li>item</li></ul>');
  });

  it('turns a break in a heading or list item into a space', () => {
    expect(normalizeHtml('<h2>a<br>b</h2><ul><li>c<br>d</li></ul>')).toBe(
      '<h2>a b</h2><ul><li>c d</li></ul>',
    );
  });

  it('trims lines and drops stray breaks', () => {
    expect(normalizeHtml('<p><br> a <br><br> b <br></p>')).toBe('<p>a<br>b</p>');
  });

  it('survives unclosed and mismatched tags without throwing', () => {
    expect(normalizeHtml('<p>a <strong>b<p>c</em></p>')).toContain('b');
    expect(() => markdownToHtml('**a *b** c*')).not.toThrow();
    expect(() => markdownToHtml('***')).not.toThrow();
  });

  it('keeps a list item that starts with a marker-like text', () => {
    const html = '<ul><li>- x</li></ul><ol><li>2. y</li></ol>';
    expect(markdownToHtml(htmlToMarkdown(html))).toBe(html);
  });

  it('keeps separate lists of different kinds apart', () => {
    const html = '<ul><li>a</li></ul><ol><li>b</li></ol><ul><li>c</li></ul>';
    expect(markdownToHtml(htmlToMarkdown(html))).toBe(html);
  });
});

// ---------------------------------------------------------------------------------------------
// Generated cases: a seeded PRNG keeps them deterministic.

function rng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 0x100000000;
  };
}

const WORDS = [
  'yoga',
  'a*b',
  'x [y]',
  '1. z',
  '# h',
  '- d',
  'a & b <c>',
  'back\\slash',
  '(p)',
  '**s',
  '![i](j)',
  'déjà vu',
  'q "r"',
];

type Rand = () => number;
const pick = <T>(rand: Rand, items: readonly T[]): T => items[Math.floor(rand() * items.length)]!;

/** Plain text kept free of edge whitespace; `esc` is the Markdown escaping done by hand is not needed. */
const word = (rand: Rand): string => pick(rand, WORDS);
const escHtml = (v: string): string =>
  v.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** One line of inline content as canonical HTML, with text between every formatted run. */
function inlineHtml(rand: Rand, depth: number): string {
  const parts: string[] = [];
  const count = 1 + Math.floor(rand() * 3);
  for (let i = 0; i < count; i += 1) {
    const text = escHtml(word(rand));
    const first = i === 0;
    const kind = pick(rand, ['text', 'strong', 'em', 'a', 'img', 'strongem', 'emstrong'] as const);
    const pad = (s: string): string => (first ? s : ` ${s}`);
    const textPart =
      parts.length === 0 || !parts[parts.length - 1]!.startsWith('<') ? '' : pad(text);
    if (textPart) parts.push(textPart);
    const lead = parts.length === 0 ? '' : ' ';
    switch (kind) {
      case 'text':
        if (!textPart) parts.push(pad(text));
        break;
      case 'strong':
        parts.push(`${lead}<strong>${text}</strong>`);
        break;
      case 'em':
        parts.push(`${lead}<em>${text}</em>`);
        break;
      case 'a':
        parts.push(`${lead}<a href="/p/${i}">${depth > 0 ? `<strong>${text}</strong>` : text}</a>`);
        break;
      case 'img':
        parts.push(
          `${lead}<img data-media-id="m${i}" alt="${escHtml(word(rand)).replace(/"/g, '&quot;')}">`,
        );
        break;
      case 'strongem':
        parts.push(`${lead}<strong>${text} <em>${escHtml(word(rand))}</em> ${text}</strong>`);
        break;
      case 'emstrong':
        parts.push(`${lead}<em>${text} <strong>${escHtml(word(rand))}</strong> ${text}</em>`);
        break;
    }
    // A formatted run is always followed by text, so neighbours never touch.
    if (parts[parts.length - 1]!.startsWith('<') || parts[parts.length - 1]!.startsWith(' <')) {
      parts.push(` ${escHtml(word(rand))}`);
    }
  }
  return parts.join('').trim();
}

function documentHtml(rand: Rand): string {
  const blocks: string[] = [];
  const count = 1 + Math.floor(rand() * 5);
  let previousList = '';
  for (let i = 0; i < count; i += 1) {
    const kind = pick(rand, ['p', 'p', 'h2', 'h3', 'ul', 'ol', 'pbr'] as const);
    if (kind === 'ul' || kind === 'ol') {
      if (previousList === kind) continue; // adjacent lists of one kind would merge
      const items = Array.from(
        { length: 1 + Math.floor(rand() * 3) },
        () => `<li>${inlineHtml(rand, 1)}</li>`,
      );
      blocks.push(`<${kind}>${items.join('')}</${kind}>`);
      previousList = kind;
      continue;
    }
    previousList = '';
    if (kind === 'pbr') blocks.push(`<p>${inlineHtml(rand, 0)}<br>${inlineHtml(rand, 0)}</p>`);
    else blocks.push(`<${kind}>${inlineHtml(rand, 0)}</${kind}>`);
  }
  return blocks.join('');
}

describe('rich-text convert: generated documents', () => {
  const rand = rng(20261024);
  const documents = Array.from({ length: 300 }, () => documentHtml(rand));

  it('generates documents that are already canonical', () => {
    for (const html of documents) expect(normalizeHtml(html)).toBe(html);
  });

  it('HTML to Markdown to HTML is the identity on canonical HTML', () => {
    for (const html of documents) {
      const markdown = htmlToMarkdown(html);
      expect({ html, markdown, back: markdownToHtml(markdown) }).toEqual({
        html,
        markdown,
        back: html,
      });
    }
  });

  it('Markdown to HTML to Markdown is stable on generated Markdown', () => {
    for (const html of documents) {
      const markdown = htmlToMarkdown(html);
      expect(htmlToMarkdown(markdownToHtml(markdown))).toBe(markdown);
    }
  });

  it('never throws and always yields allowlisted tags on random character soup', () => {
    const soup = rng(7);
    const alphabet = [
      '*',
      '**',
      '[',
      ']',
      '(',
      ')',
      '!',
      '\\',
      '#',
      '- ',
      '1. ',
      '\n',
      '\n\n',
      ' ',
      'a',
      '<',
      '>',
      '&',
      'media:x',
    ];
    const allowed = /^(p|br|h2|h3|strong|em|ul|ol|li|a|img)$/;
    for (let n = 0; n < 300; n += 1) {
      const source = Array.from({ length: 1 + Math.floor(soup() * 30) }, () =>
        pick(soup, alphabet),
      ).join('');
      const html = markdownToHtml(source);
      for (const m of html.matchAll(/<\/?([a-z0-9]+)/g)) expect(m[1]).toMatch(allowed);
      expect(markdownToHtml(htmlToMarkdown(html))).toBe(html);
    }
  });
});
