/**
 * Own-profile editing and email change (feature 011). Identity owns every route here
 * (`/me/profile`, `/me/email-change`, `/email-change/confirmation`).
 */
import { ApiError } from './public-catalog';
import { createRequester, type StudentAuth } from './student';

export interface PostalAddress {
  line1: string;
  line2: string | null;
  postcode: string;
  city: string;
  country: string;
}

export interface PendingEmailChange {
  newEmail: string;
  expiresAt: string;
}

export interface MyProfile {
  email: string;
  givenName: string;
  /** May be empty for legacy one-word names. */
  familyName: string;
  /** Only meaningful for owners and professors. */
  publicDisplayName: string | null;
  publicDisplayNameAllowed: boolean;
  phone: string | null;
  address: PostalAddress | null;
  /** `YYYY-MM-DD`. */
  birthDate: string | null;
  pendingEmailChange: PendingEmailChange | null;
  emailChangeAllowed: boolean;
}

/** Fields of `PATCH /me/profile`; only the keys present change, `null` clears an optional one. */
export type MyProfileUpdate = Partial<
  Omit<
    MyProfile,
    'email' | 'pendingEmailChange' | 'publicDisplayNameAllowed' | 'emailChangeAllowed'
  >
>;

/** A profile with the `ETag` to send back as `If-Match` on the next save. */
export interface MyProfileRead {
  profile: MyProfile;
  etag: string;
}

/** Problem codes of the profile endpoints (`ApiError.code`), when the server sets one. */
export const PROFILE_PROBLEM_CODES = [
  'profile.version_conflict',
  'profile.version_required',
  'profile.public_name_not_allowed',
  'profile.email_change_not_allowed',
  'profile.email_unavailable',
  'profile.email_invalid',
  'profile.email_unchanged',
  'profile.email_change_unavailable',
  'profile.email_change_expired',
  'auth.reauthentication_required',
] as const;
export type ProfileProblemCode = (typeof PROFILE_PROBLEM_CODES)[number];

/** A 412 on `updateMyProfile`: `current` is the stored profile and `etag` its new version. */
export class ProfileVersionConflictError extends ApiError {
  constructor(
    source: ApiError,
    readonly current: MyProfile | null,
  ) {
    super(source.message, source.status, { code: source.code, field: source.field });
    this.name = 'ProfileVersionConflictError';
  }
}

export function createProfileClient(
  baseUrl: string,
  auth: StudentAuth,
  fetcher: typeof fetch = fetch,
) {
  const { send, json } = createRequester(baseUrl, auth, fetcher);
  const readProfile = async (response: Response): Promise<MyProfileRead> => ({
    etag: response.headers.get('ETag') ?? '',
    profile: await json<MyProfile>(response),
  });
  return {
    getMyProfile: async (signal?: AbortSignal) =>
      readProfile(await send('GET', '/me/profile', { signal })),
    /**
     * `etag` is the value of the last read or save. A stale one rejects with
     * `ProfileVersionConflictError` (412), carrying the stored profile.
     */
    updateMyProfile: async (input: MyProfileUpdate, etag: string) => {
      try {
        return await readProfile(
          await send('PATCH', '/me/profile', { body: input, ifMatch: etag }),
        );
      } catch (error) {
        if (error instanceof ApiError && error.status === 412) {
          const current = error.current;
          throw new ProfileVersionConflictError(error, current ? (current as MyProfile) : null);
        }
        throw error;
      }
    },
    /** 202 sends the confirmation link; 401 `auth.reauthentication_required` without a recent sign-in. */
    requestEmailChange: async (newEmail: string) => {
      await send('POST', '/me/email-change', { body: { newEmail } });
    },
    /** Idempotent: 204 even when nothing is pending. */
    cancelEmailChange: async () => {
      await send('DELETE', '/me/email-change');
    },
    /** Public; 410 `profile.email_change_expired` for an unknown, expired or used token. */
    confirmEmailChange: async (token: string) => {
      await send('POST', '/email-change/confirmation', { body: { token } });
    },
  };
}

export type ProfileClient = ReturnType<typeof createProfileClient>;
