import { describe, expect, it } from '@jest/globals';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

// T061 (FR-081): a bare RN Pressable directly inside <Link asChild> swallows the router's
// onClick on web and causes a full page load. Use LinkPressable (or Button) instead.
const CLIENT_ROOT = join(__dirname, '..', '..');

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return files(path);
    return /\.tsx$/.test(name) ? [path] : [];
  });
}

const BARE = /<Link\b[^>]*?\basChild\b[^>]*>\s*<Pressable\b/g;

describe('Link asChild children', () => {
  it('flags a bare Pressable child', () => {
    expect('<Link href="/x" asChild>\n  <Pressable a />'.match(BARE)).toHaveLength(1);
    expect('<Link\n href={{ a: 1 }}\n asChild\n>\n<LinkPressable'.match(BARE)).toBeNull();
  });

  it('has no <Link asChild><Pressable> in app/ or src/', () => {
    const offenders = ['app', 'src']
      .flatMap((d) => files(join(CLIENT_ROOT, d)))
      .filter((f) => readFileSync(f, 'utf8').match(BARE))
      .map((f) => f.slice(CLIENT_ROOT.length + 1));
    expect(offenders).toEqual([]);
  });
});
