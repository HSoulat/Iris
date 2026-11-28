import { afterEach, beforeEach, describe, expect, it } from '@jest/globals';

// Build-time validation of the source-code offer settings (feature 006, research R2/R3,
// contracts/source-info.md section 1). The real app.config.js is called without mocks.

const {
  DEFAULT_SOURCE_URL,
  validateSourceUrl,
  validateRevision,
  validateRevisionUrlPattern,
  readSourceSettings,
} = require('../../source-config.js');
const appConfig = require('../../app.config.js');
const { expo } = require('../../app.json');

const KEYS = [
  'EXPO_PUBLIC_IRIS_SOURCE_URL',
  'EXPO_PUBLIC_IRIS_SOURCE_REVISION',
  'EXPO_PUBLIC_IRIS_SOURCE_REVISION_URL_PATTERN',
] as const;

const saved: Record<string, string | undefined> = {};

beforeEach(() => {
  for (const key of KEYS) {
    saved[key] = process.env[key];
    delete process.env[key];
  }
});

afterEach(() => {
  for (const key of KEYS) {
    if (saved[key] === undefined) delete process.env[key];
    else process.env[key] = saved[key];
  }
});

const SHA = 'a'.repeat(40);

describe('source location', () => {
  it('defaults to the project repository when unset or empty', () => {
    expect(DEFAULT_SOURCE_URL).toBe('https://github.com/HSoulat/Iris');
    expect(readSourceSettings({}).sourceUrl).toBe('https://github.com/HSoulat/Iris');
    expect(readSourceSettings({ EXPO_PUBLIC_IRIS_SOURCE_URL: '' }).sourceUrl).toBe(
      'https://github.com/HSoulat/Iris',
    );
  });

  it('removes a trailing slash', () => {
    expect(validateSourceUrl('https://codeberg.org/org/iris/')).toBe(
      'https://codeberg.org/org/iris',
    );
  });

  it.each([
    'http://example.org',
    'example.org/iris',
    '/relative',
    'javascript:alert(1)',
    'https://user:pw@host/x',
    'https://host/x?y=1',
    'https://host/x#frag',
  ])('rejects %s', (value) => {
    expect(() => validateSourceUrl(value)).toThrow(Error);
  });
});

describe('revision', () => {
  it.each([SHA, 'v1.2.0'])('accepts %s', (value) => {
    expect(validateRevision(value)).toBe(value);
  });

  it.each(['a/b', 'a b', '../x', 'a'.repeat(65)])('rejects %s', (value) => {
    expect(() => validateRevision(value)).toThrow(Error);
  });

  it('treats an empty value as null', () => {
    expect(readSourceSettings({ EXPO_PUBLIC_IRIS_SOURCE_REVISION: '' }).revision).toBeNull();
    expect(readSourceSettings({}).revision).toBeNull();
  });
});

describe('revision link pattern', () => {
  it('accepts one placeholder in an https URL', () => {
    const pattern = 'https://gitlab.example/org/iris/-/tree/{revision}';
    expect(validateRevisionUrlPattern(pattern)).toBe(pattern);
  });

  it.each([
    'https://gitlab.example/org/iris/-/tree/main',
    'https://gitlab.example/{revision}/tree/{revision}',
    'http://gitlab.example/org/iris/-/tree/{revision}',
  ])('rejects %s', (value) => {
    expect(() => validateRevisionUrlPattern(value)).toThrow(Error);
  });

  it('treats an empty value as null', () => {
    expect(
      readSourceSettings({ EXPO_PUBLIC_IRIS_SOURCE_REVISION_URL_PATTERN: '' }).revisionUrlPattern,
    ).toBeNull();
  });
});

describe('readSourceSettings', () => {
  it('returns the normalized values', () => {
    expect(
      readSourceSettings({
        EXPO_PUBLIC_IRIS_SOURCE_URL: 'https://codeberg.org/org/iris/',
        EXPO_PUBLIC_IRIS_SOURCE_REVISION: SHA,
        EXPO_PUBLIC_IRIS_SOURCE_REVISION_URL_PATTERN:
          'https://codeberg.org/org/iris/src/commit/{revision}',
      }),
    ).toEqual({
      sourceUrl: 'https://codeberg.org/org/iris',
      revision: SHA,
      revisionUrlPattern: 'https://codeberg.org/org/iris/src/commit/{revision}',
    });
  });
});

describe('app.config.js', () => {
  it('returns the app.json config unchanged when the values are valid', () => {
    process.env.EXPO_PUBLIC_IRIS_SOURCE_URL = 'https://codeberg.org/org/iris';
    process.env.EXPO_PUBLIC_IRIS_SOURCE_REVISION = 'v1.2.0';
    expect(appConfig({ config: expo })).toEqual(expo);
  });

  it('returns the config unchanged when nothing is set', () => {
    expect(appConfig({ config: expo })).toEqual(expo);
  });

  it('fails the build with a clear message on an invalid source location', () => {
    process.env.EXPO_PUBLIC_IRIS_SOURCE_URL = 'http://example.org';
    expect(() => appConfig({ config: expo })).toThrow(
      /^Invalid EXPO_PUBLIC_IRIS_SOURCE_URL: .+\. See docs\/operations\/configuration\.md#source-code-offer\.$/,
    );
  });

  it('never echoes the credentials of a rejected URL', () => {
    process.env.EXPO_PUBLIC_IRIS_SOURCE_URL = 'https://admin:s3cret-pw@host/x';
    let message = '';
    try {
      appConfig({ config: expo });
    } catch (error) {
      message = (error as Error).message;
    }
    expect(message).toMatch(/^Invalid EXPO_PUBLIC_IRIS_SOURCE_URL: /);
    expect(message).not.toContain('s3cret-pw');
    expect(message).not.toContain('admin');
  });

  it('names the variable for an invalid revision', () => {
    process.env.EXPO_PUBLIC_IRIS_SOURCE_REVISION = 'a/b';
    expect(() => appConfig({ config: expo })).toThrow(
      /^Invalid EXPO_PUBLIC_IRIS_SOURCE_REVISION: /,
    );
  });
});
