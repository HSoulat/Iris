import { describe, expect, it } from '@jest/globals';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Linter } from 'eslint';

const clientIconImports = require('../../../../eslint/client-icon-imports.cjs');

function lint(code: string) {
  const linter = new Linter({ configType: 'flat' });
  return linter.verify(code, [
    { languageOptions: { ecmaVersion: 'latest', sourceType: 'module' }, rules: clientIconImports },
  ]);
}

describe('client icon import rule', () => {
  it('rejects the lucide-react-native barrel import', () => {
    const messages = lint("import { Moon } from 'lucide-react-native';\n");
    expect(messages).toHaveLength(1);
    expect(messages[0].message).toContain('lucide-react-native/icons/<name>');
  });

  it('accepts a per-icon import', () => {
    expect(lint("import Moon from 'lucide-react-native/icons/moon';\n")).toHaveLength(0);
  });
});

// T119 (FR-066, FR-067): destination icons come only through src/ui/nav-icons.ts. The menu
// files may keep lucide imports for chrome icons (menu toggle, panel open/close, close X, the
// CircleUser trigger), which are not destinations. Rule: no menu file may import a lucide icon
// that nav-icons.ts already maps to a destination; adding a destination icon directly is then
// caught without maintaining a per-file allowlist.
const CLIENT_ROOT = join(__dirname, '..', '..');
const LUCIDE_IMPORT = /from\s+'lucide-react-native\/icons\/([a-z0-9-]+)'/g;

function lucideSlugs(relativePath: string): string[] {
  const source = readFileSync(join(CLIENT_ROOT, relativePath), 'utf8');
  return [...source.matchAll(LUCIDE_IMPORT)].map((m) => m[1]);
}

function destinationViolations(source: string, destinations: Set<string>): string[] {
  return [...source.matchAll(LUCIDE_IMPORT)].map((m) => m[1]).filter((s) => destinations.has(s));
}

const MENU_FILES = [
  'app/(admin)/admin/_layout.tsx',
  'src/features/auth/personal-menu.tsx',
  'src/features/admin/menu.ts',
  'src/features/public-catalog/public-shell.tsx',
];

describe('menus take destination icons through nav-icons.ts', () => {
  const destinations = new Set(lucideSlugs('src/ui/nav-icons.ts'));

  it('knows the destination icons', () => {
    expect(destinations.has('house')).toBe(true);
    expect(destinations.size).toBeGreaterThan(20);
  });

  it.each(MENU_FILES)('%s imports no destination icon from lucide directly', (file) => {
    const source = readFileSync(join(CLIENT_ROOT, file), 'utf8');
    expect(destinationViolations(source, destinations)).toEqual([]);
  });

  it('flags a destination icon imported directly', () => {
    const source = "import Ticket from 'lucide-react-native/icons/ticket';\n";
    expect(destinationViolations(source, destinations)).toEqual(['ticket']);
  });
});
