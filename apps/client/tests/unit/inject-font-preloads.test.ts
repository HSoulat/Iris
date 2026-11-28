import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const SCRIPT = join(__dirname, '../../scripts/inject-font-preloads.mjs');

// Runs the real CLI (the .mjs is outside Jest's transform) and returns exit status and output.
function run(dist: string) {
  const r = spawnSync(process.execPath, [SCRIPT, dist], { encoding: 'utf8' });
  return { code: r.status, out: `${r.stdout}${r.stderr}` };
}

const HTML =
  '<html><head><title>x</title></head><body><!--# include virtual="/__iris_boot" --></body></html>';

describe('inject-font-preloads', () => {
  let dist: string;
  beforeEach(() => {
    dist = mkdtempSync(join(tmpdir(), 'iris-dist-'));
    writeFileSync(join(dist, 'index.html'), HTML);
  });
  afterEach(() => rmSync(dist, { recursive: true, force: true }));

  const addFont = (name: string) => {
    const dir = join(dist, 'assets', 'assets', 'fonts');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, name), 'x');
  };

  it('writes one crossorigin preload per bundled font and keeps the SSI', () => {
    addFont('CormorantGaramond-SemiBold.abc123.ttf');
    addFont('SourceSans3-Regular.def456.ttf');
    addFont('SourceSans3-SemiBold.0a1b2c.ttf');
    addFont('Unrelated.ttf');
    const r = run(dist);
    const html = readFileSync(join(dist, 'index.html'), 'utf8');
    expect(r.code).toBe(0);
    expect(html.match(/<link rel="preload"/g)).toHaveLength(3);
    expect(html).toContain(
      '<link rel="preload" as="font" type="font/ttf" href="/assets/assets/fonts/SourceSans3-Regular.def456.ttf" crossorigin>',
    );
    expect(html).not.toContain('Unrelated');
    expect(html).toContain('<!--# include virtual="/__iris_boot" -->');
  });

  it('points the @font-face urls in exported css at the hashed files', () => {
    addFont('CormorantGaramond-SemiBold.abc123.ttf');
    addFont('SourceSans3-Regular.def456.ttf');
    addFont('SourceSans3-SemiBold.0a1b2c.ttf');
    mkdirSync(join(dist, '_expo', 'static', 'css'), { recursive: true });
    const cssFile = join(dist, '_expo', 'static', 'css', 'global-1.css');
    writeFileSync(
      cssFile,
      '@font-face{font-family:SourceSans3-Regular;src:url("./assets/fonts/SourceSans3-Regular.ttf")format("truetype")}',
    );
    expect(run(dist).code).toBe(0);
    expect(readFileSync(cssFile, 'utf8')).toContain(
      'url("/assets/assets/fonts/SourceSans3-Regular.def456.ttf")',
    );
  });

  it('is idempotent', () => {
    addFont('CormorantGaramond-SemiBold.abc123.ttf');
    addFont('SourceSans3-Regular.def456.ttf');
    addFont('SourceSans3-SemiBold.0a1b2c.ttf');
    run(dist);
    const once = readFileSync(join(dist, 'index.html'), 'utf8');
    expect(run(dist).code).toBe(0);
    expect(readFileSync(join(dist, 'index.html'), 'utf8')).toBe(once);
  });

  it('fails loudly when a font is missing', () => {
    addFont('SourceSans3-Regular.def456.ttf');
    const r = run(dist);
    expect(r.code).toBe(1);
    expect(r.out).toMatch(/CormorantGaramond-SemiBold/);
  });

  it('fails loudly when no fonts are found', () => {
    const r = run(dist);
    expect(r.code).toBe(1);
    expect(r.out).toMatch(/no font/i);
  });
});
