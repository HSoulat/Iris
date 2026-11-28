/**
 * The studio's public presentation and teacher profiles (FR-009, FR-010, FR-029), and image
 * URLs. Images are served as WebP at three widths with immutable caching (research §3).
 */
import type { LocalizedText } from './localized';
import type { Page } from './public-catalog';
import { createRequester, type StudentAuth } from './student';

export const MEDIA_WIDTHS = [480, 960, 1600] as const;
export type MediaWidth = (typeof MEDIA_WIDTHS)[number];

export interface Media {
  id: string;
  altText: LocalizedText;
  width: number;
  height: number;
}

export interface PracticalInfo {
  address?: string;
  directions: LocalizedText;
  phone?: string;
  email?: string;
  openingNotes: LocalizedText;
}

export interface Presentation {
  state: 'draft' | 'published';
  tagline: LocalizedText;
  /** Sanitized rich text in each language. */
  introduction: LocalizedText;
  heroImage: Media | null;
  practicalInfo: PracticalInfo;
  /** Feature 007: home page main title; null when empty (the client falls back). */
  homeTitle?: string | null;
  homeTitleEn?: string | null;
  version: number;
}

export interface TeacherProfile {
  teacherId: string;
  displayName: string;
  bio: LocalizedText;
  photo: Media | null;
  /** Present on admin reads only. */
  published?: boolean;
  /** Version from the save response `ETag`; send it back as `If-Match` (optional). */
  version?: number;
}

/** Absolute URL of one published image width. */
export function mediaUrl(baseUrl: string, mediaId: string, width: MediaWidth): string {
  const root = new URL(baseUrl);
  const basePath = root.pathname.replace(/\/+$/, '');
  return new URL(
    `${basePath}/api/v1/media/${encodeURIComponent(mediaId)}/${width}`,
    root.origin,
  ).toString();
}

/** Fields of `PUT /admin/presentation`; only the languages and fields present are changed. */
export interface PresentationInput {
  tagline?: { fr?: string; en?: string };
  /** Rich text; the server sanitizes it. */
  introduction?: { fr?: string; en?: string };
  heroMediaId?: string | null;
  practicalInfo?: {
    address?: string;
    phone?: string;
    email?: string;
    directions?: { fr?: string; en?: string };
    openingNotes?: { fr?: string; en?: string };
  };
  /** Feature 007: at most 80 characters; empty or null clears. Changing it needs recent MFA. */
  homeTitle?: string | null;
  homeTitleEn?: string | null;
}

/** An image nothing references any more (feature 007, spec FR-027d). */
export interface UnusedMedia {
  id: string;
  width: number;
  height: number;
  sizeBytes: number;
  createdAt: string;
  alt?: LocalizedText;
}

/** Fields of `PUT /admin/teachers/{teacherId}/profile`; only the fields present are changed. */
export interface TeacherProfileInput {
  bio?: string;
  bioEn?: string | null;
  photoMediaId?: string | null;
  published?: boolean;
}

/**
 * An image to upload: a browser `File`/`Blob`, or the `{ uri, name, type }` descriptor React
 * Native's `FormData` turns into a file part.
 */
export type UploadableFile = Blob | { uri: string; name: string; type: string };

export interface MediaUpload {
  file: UploadableFile;
  /** Required French alternative text (1 to 250 characters). */
  altText: string;
  altTextEn?: string;
  /** File name sent with a `Blob` part. */
  fileName?: string;
}

/** Problem codes of the presentation, profile, and media endpoints (`ApiError.code`). */
export const PRESENTATION_PROBLEM_CODES = [
  'presentation.hero_alt_required',
  'presentation.hero_unknown',
  'presentation.tagline_invalid',
  'presentation.introduction_invalid',
  'presentation.practical_info_invalid',
  'presentation.empty',
  'profile.photo_unknown',
  'media.too_large',
  'media.type',
  'media.dimensions',
  'media.alt_text_required',
  'media.alt_text_too_long',
  'media.file_required',
  'media_not_allowed',
  'media_in_use',
  'content_version_conflict',
] as const;
export type PresentationProblemCode = (typeof PRESENTATION_PROBLEM_CODES)[number];

/**
 * The owner's presentation editor, teacher-profile saves, and image uploads (FR-029, FR-030).
 * The draft is shared; each save sends `If-Match` with the draft version and a stale one is
 * refused with `412 content_version_conflict` (with `changedAt` and `changedBy`).
 */
export function createPresentationClient(
  baseUrl: string,
  auth: StudentAuth,
  fetcher: typeof fetch = fetch,
) {
  const { send, json } = createRequester(baseUrl, auth, fetcher);
  return {
    getDraftPresentation: async (signal?: AbortSignal) =>
      json<Presentation>(await send('GET', '/admin/presentation', { signal })),
    saveDraftPresentation: async (input: PresentationInput, version: number) =>
      json<Presentation>(
        await send('PUT', '/admin/presentation', { body: input, ifMatch: `"${version}"` }),
      ),
    publishPresentation: async () =>
      json<Presentation>(await send('POST', '/admin/presentation/publish')),
    /**
     * `version` is optional (FR-029): when given it is sent as `If-Match`, and a stale one is
     * refused with `412 content_version_conflict`. The saved version is the response `ETag`;
     * The result carries it as `version`.
     */
    saveTeacherProfile: async (teacherId: string, input: TeacherProfileInput, version?: number) => {
      const response = await send(
        'PUT',
        `/admin/teachers/${encodeURIComponent(teacherId)}/profile`,
        { body: input, ...(version === undefined ? {} : { ifMatch: `"${version}"` }) },
      );
      const profile = await json<TeacherProfile>(response);
      const etag = response.headers.get('ETag');
      const saved = etag ? Number(etag.replace(/^W\//, '').replace(/"/g, '')) : NaN;
      return Number.isFinite(saved) ? { ...profile, version: saved } : profile;
    },
    uploadMedia: async (upload: MediaUpload) => {
      const form = new FormData();
      if (typeof Blob !== 'undefined' && upload.file instanceof Blob) {
        form.append('file', upload.file, upload.fileName ?? (upload.file as File).name ?? 'upload');
      } else {
        // React Native: an object with `uri` becomes a file part.
        form.append('file', upload.file as unknown as Blob);
      }
      form.append('altText', upload.altText);
      if (upload.altTextEn) form.append('altTextEn', upload.altTextEn);
      return json<Media>(await send('POST', '/admin/media', { formBody: form }));
    },
    /** Owner: images with no reference anywhere, newest first. */
    listUnusedMedia: async (
      query: { cursor?: string; limit?: number } = {},
      signal?: AbortSignal,
    ) => {
      const params = new URLSearchParams();
      if (query.cursor) params.set('cursor', query.cursor);
      if (query.limit !== undefined) params.set('limit', String(query.limit));
      const text = params.toString();
      return json<Page<UnusedMedia>>(
        await send('GET', `/admin/media/unused${text ? `?${text}` : ''}`, { signal }),
      );
    },
    /** Owner: 409 `media_in_use` (with `usageCount`) when anything still references it. */
    deleteMedia: async (mediaId: string) => {
      await send('DELETE', `/admin/media/${encodeURIComponent(mediaId)}`);
    },
  };
}

export type PresentationClient = ReturnType<typeof createPresentationClient>;
