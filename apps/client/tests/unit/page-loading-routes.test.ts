import { describe, expect, it } from '@jest/globals';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';

// T170: the shell keeps the footer out until a screen has reported through
// `usePublicPageLoading`. A route that never reports would leave the page without a footer, so
// every route file under the three shell groups calls the hook itself or renders a shared screen
// component that does.
const CLIENT_ROOT = join(__dirname, '..', '..');
const GROUPS = ['(public)', '(auth)', '(student)'];

/** Route file (relative to app/) -> shared screen component that reports for it. */
const SHARED: Record<string, string> = {
  '(auth)/register.tsx': 'src/features/auth/sign-in-screen.tsx',
  '(auth)/sign-in.tsx': 'src/features/auth/sign-in-screen.tsx',
  '(public)/legal/privacy.tsx': 'src/features/privacy/legal-document.tsx',
  '(public)/legal/terms.tsx': 'src/features/privacy/legal-document.tsx',
  '(student)/agreement.tsx': 'src/features/privacy/agreement-screen.tsx',
  '(student)/account/data.tsx': 'src/features/privacy/data-export-screen.tsx',
  '(student)/account/profile.tsx': 'src/features/profile/profile-screen.tsx',
  '(student)/account/delete.tsx': 'src/features/privacy/delete-account-screen.tsx',
};

/** Routes that render nothing but a redirect: reporting would let the footer in too early. */
const REDIRECTS = ['(public)/classes/index.tsx'];

function routes(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return routes(path);
    return /\.tsx$/.test(name) && name !== '_layout.tsx' ? [path] : [];
  });
}

const HOOK = /\busePublicPageLoading\(/;
const read = (path: string) => readFileSync(path, 'utf8');
const appRoot = join(CLIENT_ROOT, 'app');
const all = GROUPS.flatMap((g) => routes(join(appRoot, g))).map((f) =>
  relative(appRoot, f).split('\\').join('/'),
);

describe('page loading reports', () => {
  it('finds the route files', () => {
    expect(all.length).toBeGreaterThan(20);
  });

  it('keeps the allowlists pointing at existing routes', () => {
    for (const route of [...Object.keys(SHARED), ...REDIRECTS]) expect(all).toContain(route);
  });

  it.each(all.filter((r) => !REDIRECTS.includes(r)))('%s reports its loading state', (route) => {
    const shared = SHARED[route];
    const source = read(shared ? join(CLIENT_ROOT, shared) : join(appRoot, route));
    expect(source).toMatch(HOOK);
  });
});
