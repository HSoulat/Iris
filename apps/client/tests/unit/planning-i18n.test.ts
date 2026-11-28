import { describe, expect, it } from '@jest/globals';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

import en from '../../src/i18n/en.json';
import fr from '../../src/i18n/fr.json';
import { PROBLEM_CODES } from '../../src/features/planning/problem-messages';

// Feature 004 (US3, T058): Planning is fully translated (SC-005).
type Tree = { [key: string]: string | Tree };

function keys(tree: Tree, prefix = ''): string[] {
  return Object.entries(tree).flatMap(([key, value]) =>
    typeof value === 'string' ? [`${prefix}${key}`] : keys(value, `${prefix}${key}.`),
  );
}

function values(tree: Tree): string[] {
  return Object.values(tree).flatMap((value) => (typeof value === 'string' ? [value] : values(value)));
}

const sections = (catalog: Tree) => ({
  planning: catalog.planning as Tree,
  locations: (catalog.settings as Tree).locations as Tree,
});

describe('Planning translations', () => {
  it('has the same non-empty keys in French and English', () => {
    const french = sections(fr as Tree);
    const english = sections(en as Tree);
    expect(keys(english.planning).sort()).toEqual(keys(french.planning).sort());
    expect(keys(english.locations).sort()).toEqual(keys(french.locations).sort());
    for (const text of [...values(french.planning), ...values(english.planning), ...values(french.locations), ...values(english.locations)]) {
      expect(text.trim()).not.toBe('');
    }
  });

  it('has a message for every problem code in the contract', () => {
    const contract = readFileSync(join(__dirname, '../../../../contracts/openapi.yaml'), 'utf8');
    // The examples of components.schemas.Problem.code list every planning code.
    const problem = contract.slice(contract.indexOf('\n    Problem:\n      type: object'));
    const block =
      /\n {8}code:\n[\s\S]*?\n {10}examples:\n((?: {12}- .+\n)+)/.exec(problem)?.[1] ?? '';
    const listed = [...block.matchAll(/- ([a-z]+\.[a-z_]+)/g)].map((match) => match[1]);
    expect(listed.length).toBeGreaterThan(10);
    expect([...PROBLEM_CODES].sort()).toEqual([...listed].sort());
    for (const code of listed) {
      const [group, name] = code.split('.');
      const errors = (sections(fr as Tree).planning.errors as Tree)[group] as Tree;
      const englishErrors = (sections(en as Tree).planning.errors as Tree)[group] as Tree;
      expect(errors?.[name]).toBeTruthy();
      expect(englishErrors?.[name]).toBeTruthy();
    }
  });
});

function files(directory: string): string[] {
  return readdirSync(directory).flatMap((name) => {
    const path = join(directory, name);
    if (statSync(path).isDirectory()) return files(path);
    return /\.tsx$/.test(name) ? [path] : [];
  });
}

describe('Planning screens render no untranslated text', () => {
  const root = join(__dirname, '../..');
  const sources = [
    ...files(join(root, 'src/features/planning')),
    ...files(join(root, 'app/(admin)/admin/schedule')),
  ];

  it.each(sources.map((path) => [path.slice(root.length + 1), path]))('%s', (_name, path) => {
    const source = readFileSync(path, 'utf8')
      // Comments may hold any prose.
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/(^|[^:])\/\/.*$/gm, '$1');
    // Literal text between JSX tags, such as <Text>Save</Text>; punctuation alone is fine.
    const jsxText = [...source.matchAll(/>\s*([^<>{}\n]*[A-Za-zÀ-ÿ][^<>{}\n]*?)\s*</g)]
      .map((match) => match[1].trim())
      // Code that happens to sit between `>` and `<` (generics, conditionals) is not text.
      .filter((text) => text && !/[(){}=?;&|]/.test(text) && !/^[A-Z]\w*(\[\])?$/.test(text));
    // Literal accessible names, placeholders and titles.
    const props = [
      ...source.matchAll(/\b(accessibilityLabel|aria-label|placeholder|title|accessibilityHint)="([^"]*[A-Za-z][^"]*)"/g),
    ].map((match) => `${match[1]}="${match[2]}"`);
    expect([...jsxText, ...props]).toEqual([]);
  });
});
