/**
 * Personal-data export, account deletion, and the end-user agreement (FR-059 to FR-063).
 * Identity owns every route here (`/me/data-export`, `/me/deletion`, `/agreement/current`,
 * `/me/agreement-acceptances`, `/admin/agreement/*`).
 */
import type { LocalizedText } from './localized';
import { createRequester, type StudentAuth } from './student';

export type DataExportFormat = 'json' | 'pdf';

/** One agreement version. Published versions are immutable; the draft is shared by the owners. */
export interface AgreementVersion {
  version: number;
  state: 'draft' | 'published';
  terms: LocalizedText;
  privacy: LocalizedText;
  publishedAt: string | null;
}

/** Fields of `PUT /admin/agreement/draft`; only the documents present are changed. */
export interface AgreementDraftInput {
  terms?: { fr: string; en?: string | null };
  privacy?: { fr: string; en?: string | null };
}

/** A draft with the `ETag` to send back as `If-Match` on the next save. */
export interface AgreementDraftRead {
  draft: AgreementVersion;
  etag: string;
}

/** Problem codes of the privacy and agreement endpoints (`ApiError.code`), when the server sets one. */
export const PRIVACY_PROBLEM_CODES = [
  'agreement.acceptance_required',
  'agreement.not_published',
  'agreement.not_latest',
  'agreement.draft_stale',
  'agreement.draft_missing',
  'agreement.texts_missing',
  'privacy.export_rate_limited',
  'privacy.export_unavailable',
  'privacy.export_format_invalid',
  'privacy.deletion_role_conflict',
  'privacy.deletion_phrase_invalid',
] as const;
export type PrivacyProblemCode = (typeof PRIVACY_PROBLEM_CODES)[number];

/**
 * Absolute URL of the caller's data export; open it in the browser (cookie session) to download
 * the attachment. The export is generated on request and limited to 5 per hour (429 beyond).
 */
export function dataExportUrl(baseUrl: string, format: DataExportFormat): string {
  const root = new URL(baseUrl);
  const basePath = root.pathname.replace(/\/+$/, '');
  const url = new URL(`${basePath}/api/v1/me/data-export`, root.origin);
  url.searchParams.set('format', format);
  return url.toString();
}

export function createPrivacyClient(
  baseUrl: string,
  auth: StudentAuth,
  fetcher: typeof fetch = fetch,
) {
  const { send, json } = createRequester(baseUrl, auth, fetcher);
  const readDraft = async (response: Response): Promise<AgreementDraftRead> => ({
    etag: response.headers.get('ETag') ?? '',
    draft: await json<AgreementVersion>(response),
  });
  return {
    dataExportUrl: (format: DataExportFormat) => dataExportUrl(baseUrl, format),
    /** 202 starts the deletion and signs the caller out; 409 for owners and professors. */
    deleteMyAccount: async (confirmationPhrase: string) => {
      await send('POST', '/me/deletion', { body: { confirmationPhrase } });
    },
    getCurrentAgreement: async (signal?: AbortSignal) =>
      json<AgreementVersion>(await send('GET', '/agreement/current', { signal })),
    acceptAgreement: async (version: number) => {
      await send('POST', '/me/agreement-acceptances', { body: { version } });
    },
    getAgreementDraft: async (signal?: AbortSignal) =>
      readDraft(await send('GET', '/admin/agreement/draft', { signal })),
    /** `etag` is the value returned by the last read or save; a stale one gets 412. */
    saveAgreementDraft: async (input: AgreementDraftInput, etag: string) =>
      readDraft(await send('PUT', '/admin/agreement/draft', { body: input, ifMatch: etag })),
    publishAgreement: async () =>
      json<AgreementVersion>(await send('POST', '/admin/agreement/publish')),
  };
}

export type PrivacyClient = ReturnType<typeof createPrivacyClient>;
