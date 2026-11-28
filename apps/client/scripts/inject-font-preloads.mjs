/* global process, console */
// Post-export step (T058): writes <link rel="preload" as="font"> for the bundled fonts into
// dist/index.html, using the hashed file names Expo emits. Idempotent; throws when a font is
// missing so a broken image build fails instead of shipping without preloads (FR-075).
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export const FONT_FAMILIES = [
  'CormorantGaramond-SemiBold',
  'SourceSans3-Regular',
  'SourceSans3-SemiBold',
];
const MARK_START = '<!-- iris-font-preloads -->';
const MARK_END = '<!-- /iris-font-preloads -->';

function* walk(dir) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) yield* walk(path);
    else yield path;
  }
}

export function injectFontPreloads(dist) {
  const files = [...walk(dist)].map((p) => p.slice(dist.length).split(/[\\/]/).join('/'));
  const links = [];
  const hrefs = new Map();
  for (const family of FONT_FAMILIES) {
    const re = new RegExp(`/${family}(\\.[0-9a-f]+)?\\.(ttf|otf|woff2?)$`);
    const found = files.find((f) => re.test(f));
    if (!found) {
      const hint = links.length === 0 && files.length === 0 ? ' (no font files found)' : '';
      throw new Error(`Font ${family} not found under ${dist}${hint}; no font preloads written`);
    }
    const ext = found.split('.').pop();
    const type = ext === 'ttf' ? 'font/ttf' : ext === 'otf' ? 'font/otf' : `font/${ext}`;
    hrefs.set(family, found);
    links.push(`<link rel="preload" as="font" type="${type}" href="${found}" crossorigin>`);
  }
  // Expo leaves the @font-face urls from global.css unhashed (they would 404), so point them at
  // the exported files.
  for (const file of files.filter((f) => f.endsWith('.css'))) {
    const cssPath = join(dist, file);
    let css = readFileSync(cssPath, 'utf8');
    for (const [family, href] of hrefs) {
      const re = new RegExp(`url\\((["']?)[^)"']*/${family}\\.ttf\\1\\)`, 'g');
      css = css.replace(re, `url("${href}")`);
    }
    writeFileSync(cssPath, css);
  }
  const indexPath = join(dist, 'index.html');
  let html = readFileSync(indexPath, 'utf8');
  html = html.replace(new RegExp(`\\n${MARK_START}[\\s\\S]*?${MARK_END}\\n`), '');
  if (!html.includes('</head>')) throw new Error('index.html has no </head>');
  const block = `\n${MARK_START}\n${links.join('\n')}\n${MARK_END}\n`;
  html = html.replace('</head>', `${block}</head>`);
  writeFileSync(indexPath, html);
  return links.length;
}

if ((process.argv[1] ?? '').endsWith('inject-font-preloads.mjs')) {
  const dist = process.argv[2] ?? 'dist';
  try {
    console.log(`inject-font-preloads: ${injectFontPreloads(dist)} preload links written`);
  } catch (e) {
    console.error(`inject-font-preloads: ${e.message}`);
    process.exit(1);
  }
}
