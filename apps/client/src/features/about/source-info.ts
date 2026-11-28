// What the About view and the footer show about the running build: app version, source
// location, revision, and license (feature 006, research R4/R6/R9). The values are fixed at
// build time and were validated by `app.config.js`, so they are not re-checked here.
import appJson from '../../../app.json';

export type SourceInfo = {
  appName: string;
  appVersion: string;
  sourceUrl: string;
  revision: string | null;
  revisionUrlPattern: string | null;
};

const DEFAULT_SOURCE_URL = 'https://github.com/HSoulat/Iris';

// Each process.env reference is written out literally so Expo can inline it.
export const SOURCE_INFO: SourceInfo = {
  appName: 'Iris',
  appVersion: appJson.expo.version,
  sourceUrl: process.env.EXPO_PUBLIC_IRIS_SOURCE_URL || DEFAULT_SOURCE_URL,
  revision: process.env.EXPO_PUBLIC_IRIS_SOURCE_REVISION || null,
  revisionUrlPattern: process.env.EXPO_PUBLIC_IRIS_SOURCE_REVISION_URL_PATTERN || null,
};

export const LICENSE = {
  name: 'GNU Affero General Public License v3.0',
  spdx: 'AGPL-3.0-only',
  url: 'https://www.gnu.org/licenses/agpl-3.0.html',
} as const;

/** Where the source link goes: the revision when it can be addressed, else the location. */
export function sourceLink(info: SourceInfo): string {
  if (!info.revision) return info.sourceUrl;
  if (info.revisionUrlPattern) {
    return info.revisionUrlPattern.replace('{revision}', encodeURIComponent(info.revision));
  }
  if (new URL(info.sourceUrl).hostname === 'github.com') {
    return `${info.sourceUrl}/tree/${info.revision}`;
  }
  return info.sourceUrl;
}

/** The first 12 characters of the revision, or null when none is known. */
export function revisionLabel(info: SourceInfo): string | null {
  return info.revision ? info.revision.slice(0, 12) : null;
}
