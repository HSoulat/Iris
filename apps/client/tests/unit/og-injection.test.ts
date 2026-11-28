import { describe, expect, it } from '@jest/globals';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// Runs the web image's start-up script (docker/inject-og.sh) against a small index.html to
// pin the HTML escaping of the studio-level link-preview tags (FR-006, research §29).

const script = join(__dirname, '../../docker/inject-og.sh');
const page =
  '<!DOCTYPE html><html><head><meta charset="utf-8" /><title>Iris</title>' +
  '<script src="/theme-boot.js"></script></head><body><div id="root"></div></body></html>';

function inject(env: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), 'og-'));
  const src = join(dir, 'in.html');
  const dest = join(dir, 'out', 'index.html');
  writeFileSync(src, page);
  execFileSync('sh', [script, src, dest], { env: { PATH: process.env.PATH ?? '', ...env } });
  return readFileSync(dest, 'utf8');
}

const count = (html: string, needle: string) => html.split(needle).length - 1;

describe('Open Graph injection', () => {
  it('writes the studio name, tagline, and image as og tags', () => {
    const out = inject({
      IRIS_PUBLIC_STUDIO_NAME: 'Studio Lotus',
      IRIS_PUBLIC_TAGLINE: 'Yoga for everyone',
      IRIS_PUBLIC_SHARE_IMAGE: 'https://example.test/share.png',
    });
    expect(out).toContain('<meta property="og:title" content="Studio Lotus" />');
    expect(out).toContain('<meta property="og:description" content="Yoga for everyone" />');
    expect(out).toContain('<meta property="og:image" content="https://example.test/share.png" />');
    expect(out.indexOf('og:title')).toBeLessThan(out.indexOf('</head>'));
  });

  it('skips empty optional values and defaults the name', () => {
    const out = inject({});
    expect(out).toContain('content="Iris"');
    expect(out).not.toContain('og:description');
    expect(out).not.toContain('og:image');
  });

  it('escapes markup and quotes in the tagline and adds no element', () => {
    const hostile = `</title><script>alert(1)</script>"'`;
    const out = inject({ IRIS_PUBLIC_STUDIO_NAME: 'A & B', IRIS_PUBLIC_TAGLINE: hostile });
    expect(out).toContain(
      'content="&lt;/title&gt;&lt;script&gt;alert(1)&lt;/script&gt;&quot;&#39;"',
    );
    expect(out).toContain('content="A &amp; B"');
    // Same elements as the source page plus the og meta tags (title, type, description).
    expect(count(out, '<script')).toBe(count(page, '<script'));
    expect(count(out, '</title>')).toBe(count(page, '</title>'));
    expect(count(out, '<meta')).toBe(count(page, '<meta') + 3);
  });
});
