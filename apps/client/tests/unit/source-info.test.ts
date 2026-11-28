import { describe, expect, it } from '@jest/globals';

import {
  LICENSE,
  revisionLabel,
  sourceLink,
  type SourceInfo,
} from '../../src/features/about/source-info';

// Link building for the source-code offer (feature 006, research R4).

const SHA = '0123456789abcdef0123456789abcdef01234567';

function info(overrides: Partial<SourceInfo>): SourceInfo {
  return {
    appName: 'Iris',
    appVersion: '1.0.0',
    sourceUrl: 'https://github.com/HSoulat/Iris',
    revision: null,
    revisionUrlPattern: null,
    ...overrides,
  };
}

describe('sourceLink', () => {
  it('returns the source location when there is no revision', () => {
    expect(sourceLink(info({}))).toBe('https://github.com/HSoulat/Iris');
    expect(
      sourceLink(info({ revisionUrlPattern: 'https://gitlab.example/o/i/-/tree/{revision}' })),
    ).toBe('https://github.com/HSoulat/Iris');
  });

  it('substitutes the encoded revision into the pattern', () => {
    expect(
      sourceLink(
        info({
          sourceUrl: 'https://gitlab.example/o/i',
          revision: 'v1.2.0',
          revisionUrlPattern: 'https://gitlab.example/o/i/-/tree/{revision}',
        }),
      ),
    ).toBe('https://gitlab.example/o/i/-/tree/v1.2.0');
    expect(
      sourceLink(info({ revision: 'a+b', revisionUrlPattern: 'https://x.example/r/{revision}' })),
    ).toBe(`https://x.example/r/${encodeURIComponent('a+b')}`);
  });

  it('links to the tree of the revision on a github.com host without a pattern', () => {
    expect(sourceLink(info({ revision: SHA }))).toBe(`https://github.com/HSoulat/Iris/tree/${SHA}`);
  });

  it('links to the tree of a release tag (feature 013)', () => {
    expect(sourceLink(info({ revision: 'v1.2.3' }))).toBe(
      'https://github.com/HSoulat/Iris/tree/v1.2.3',
    );
  });

  it('falls back to the source location on another host without a pattern', () => {
    expect(sourceLink(info({ sourceUrl: 'https://codeberg.org/org/iris', revision: SHA }))).toBe(
      'https://codeberg.org/org/iris',
    );
  });
});

describe('revisionLabel', () => {
  it('returns the first 12 characters', () => {
    expect(revisionLabel(info({ revision: SHA }))).toBe('0123456789ab');
  });

  it('keeps a short revision whole', () => {
    expect(revisionLabel(info({ revision: 'v1.2.0' }))).toBe('v1.2.0');
  });

  it('returns null without a revision', () => {
    expect(revisionLabel(info({}))).toBeNull();
  });
});

describe('LICENSE', () => {
  it('names AGPL-3.0-only', () => {
    expect(LICENSE.name).toBe('GNU Affero General Public License v3.0');
    expect(LICENSE.spdx).toBe('AGPL-3.0-only');
    expect(LICENSE.url).toBe('https://www.gnu.org/licenses/agpl-3.0.html');
  });
});
