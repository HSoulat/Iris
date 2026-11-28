import { describe, expect, it } from '@jest/globals';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';

// FR-045 / US7 AS5: colours come from the tokens in global.css, never from literals.
const ROOT = join(__dirname, '..', '..');
const FOLDERS = ['src', 'app'];
const RAW_COLOUR = /#[0-9a-fA-F]{3,8}\b|\brgba?\(|\bhsla?\(/;

/**
 * Feature 005's colour picker: swatches and fallbacks are colour data the owner chooses from,
 * not styling of the interface.
 */
const ALLOWED = new Set([
  'src/features/appearance/colour-field.tsx',
  'src/features/appearance/colours-tab.tsx',
]);

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return sources(path);
    return /\.(tsx?|jsx?)$/.test(name) ? [path] : [];
  });
}

describe('no raw colours', () => {
  it('keeps colour literals out of src/ and app/ (outside the colour picker data)', () => {
    const offenders: string[] = [];
    for (const folder of FOLDERS) {
      for (const file of sources(join(ROOT, folder))) {
        const name = relative(ROOT, file).split('\\').join('/');
        if (ALLOWED.has(name)) continue;
        readFileSync(file, 'utf8')
          .split('\n')
          .forEach((line, index) => {
            if (RAW_COLOUR.test(line)) offenders.push(`${name}:${index + 1}: ${line.trim()}`);
          });
      }
    }
    expect(offenders).toEqual([]);
  });

  it('keeps the colour-role tokens in global.css (light, dark, print) and out of literals', () => {
    const css = readFileSync(join(ROOT, 'global.css'), 'utf8');
    const roles = [
      'secondary',
      'on-secondary',
      'header-bg',
      'footer-ink',
      'menu-icon',
      'badge-danger-ink',
    ];
    for (const role of roles) {
      const count = css.split(`--color-${role}:`).length - 1;
      expect(count).toBe(3); // light, dark, print
    }
    // A role used in a class name must be backed by a variable.
    const used = new Set<string>();
    for (const folder of FOLDERS) {
      for (const file of sources(join(ROOT, folder))) {
        for (const m of readFileSync(file, 'utf8').matchAll(
          /\b(?:bg|text|border)-((?:badge|header|footer|page-header|section|card-highlight|menu-icon|on-secondary|secondary|primary-soft|accent-soft|secondary-soft)[a-z-]*)\b/g,
        )) {
          used.add(m[1]);
        }
      }
    }
    for (const name of used) expect(css).toContain(`--color-${name}:`);
  });
});
