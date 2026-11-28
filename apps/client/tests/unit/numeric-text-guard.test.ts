import { describe, expect, it } from '@jest/globals';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';

// FR (US5): times, dates, prices and counts use equal-width numerals so columns line up.
const ROOT = join(__dirname, '..', '..');
const FOLDERS = ['src', 'app'];

/**
 * Matcher (deliberately simple): every `<Text ...>children</Text>` element, where the opening tag
 * has no `>` inside its props, whose children call a format helper or render a count field, must
 * carry the `numeric` prop. Self-closing and nested `<Text>` are not analysed.
 */
const TEXT_ELEMENT = /<Text\b([^>]*)>([\s\S]*?)<\/Text>/g;
const NUMERIC_CHILD =
  /\bformat(?:Time|DateTime|Date|Money|Duration)\s*\(|\b(?:remainingSessions|availableCount|capacity)\b/;
const HAS_NUMERIC = /\bnumeric\b/;

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return sources(path);
    return /\.tsx$/.test(name) ? [path] : [];
  });
}

function scan(): string[] {
  const offenders: string[] = [];
  for (const folder of FOLDERS) {
    for (const file of sources(join(ROOT, folder))) {
      const name = relative(ROOT, file).split('\\').join('/');
      const text = readFileSync(file, 'utf8');
      for (const m of text.matchAll(TEXT_ELEMENT)) {
        if (HAS_NUMERIC.test(m[1]) || !NUMERIC_CHILD.test(m[2])) continue;
        const line = text.slice(0, m.index).split('\n').length;
        offenders.push(`${name}:${line}`);
      }
    }
  }
  return offenders;
}

describe('numeric text guard', () => {
  it('puts the numeric prop on every <Text> that renders a time, date, amount or count', () => {
    expect(scan()).toEqual([]);
  });
});
