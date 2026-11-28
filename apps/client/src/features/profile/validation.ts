/**
 * Client-side mirror of the profile rules (feature 011, research R9, FR-004): immediate feedback
 * only; identity stays authoritative. An error is the code suffix of `profile.errors.<code>`.
 */
import type { MyProfile, MyProfileUpdate, PostalAddress } from '@iris/api-client';

export const MINIMUM_AGE = 16;

export interface ProfileForm {
  givenName: string;
  familyName: string;
  publicDisplayName: string;
  phone: string;
  line1: string;
  line2: string;
  postcode: string;
  city: string;
  country: string;
  birthDate: string;
}

/** Fields errors attach to (`address` covers the five address inputs). */
export type ProfileField =
  | 'givenName'
  | 'familyName'
  | 'publicDisplayName'
  | 'phone'
  | 'address'
  | 'birthDate';
export type ProfileFormErrors = Partial<Record<ProfileField, string>>;

/** Display order, used to focus the first error. */
export const FIELD_ORDER: ProfileField[] = [
  'givenName',
  'familyName',
  'publicDisplayName',
  'phone',
  'address',
  'birthDate',
];

const NAME_PATTERN = /^[\p{L}\p{M} '’.-]+$/u;
const PHONE_PATTERN = /^\+?[0-9 ().-]{6,24}$/;
const ADDRESS_LIMITS = { line1: 120, line2: 120, postcode: 20, city: 80, country: 60 } as const;

export function formFromProfile(profile: MyProfile): ProfileForm {
  return {
    givenName: profile.givenName,
    familyName: profile.familyName,
    publicDisplayName: profile.publicDisplayName ?? '',
    phone: profile.phone ?? '',
    line1: profile.address?.line1 ?? '',
    line2: profile.address?.line2 ?? '',
    postcode: profile.address?.postcode ?? '',
    city: profile.address?.city ?? '',
    country: profile.address?.country ?? '',
    birthDate: profile.birthDate ?? '',
  };
}

/** Today in the studio time zone (`YYYY-MM-DD`). */
export function todayInParis(now: Date = new Date()): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Europe/Paris',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(now);
}

function validateName(value: string): string | undefined {
  const name = value.trim();
  if (!name) return 'name_required';
  if (name.length > 80) return 'name_too_long';
  if (!NAME_PATTERN.test(name)) return 'name_invalid';
  return undefined;
}

function validatePublicName(value: string): string | undefined {
  const name = value.trim();
  if (!name) return undefined;
  if (name.length > 60) return 'public_name_too_long';
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f-\u009f]/.test(name)) return 'public_name_invalid';
  return undefined;
}

function validatePhone(value: string): string | undefined {
  const phone = value.trim();
  if (!phone) return undefined;
  const digits = phone.replace(/\D/g, '').length;
  if (!PHONE_PATTERN.test(phone) || digits < 6 || digits > 15) return 'phone_invalid';
  return undefined;
}

function addressBlank(values: ProfileForm): boolean {
  return [values.line1, values.line2, values.postcode, values.city, values.country].every(
    (v) => !v.trim(),
  );
}

function validateAddress(values: ProfileForm): string | undefined {
  if (addressBlank(values)) return undefined;
  const required = [values.line1, values.postcode, values.city, values.country];
  if (required.some((v) => !v.trim())) return 'address_incomplete';
  for (const key of Object.keys(ADDRESS_LIMITS) as Array<keyof typeof ADDRESS_LIMITS>) {
    if (values[key].trim().length > ADDRESS_LIMITS[key]) return 'address_too_long';
  }
  return undefined;
}

function validateBirthDate(value: string, today: string): string | undefined {
  const date = value.trim();
  if (!date) return undefined;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || Number.isNaN(Date.parse(date))) {
    return 'birth_date_invalid';
  }
  if (date > today) return 'birth_date_future';
  const [y, m, d] = today.split('-').map(Number);
  const cutoff = `${String(y - MINIMUM_AGE).padStart(4, '0')}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
  return date > cutoff ? 'birth_date_under_minimum' : undefined;
}

/**
 * Errors of `values`. A name is checked only when it differs from `saved`, so a legacy
 * one-word name (`familyName === ""`) does not block saving another field.
 */
export function validateProfile(
  values: ProfileForm,
  saved: ProfileForm,
  today: string = todayInParis(),
): ProfileFormErrors {
  const errors: ProfileFormErrors = {};
  if (values.givenName !== saved.givenName) errors.givenName = validateName(values.givenName);
  if (values.familyName !== saved.familyName) errors.familyName = validateName(values.familyName);
  if (values.publicDisplayName !== saved.publicDisplayName) {
    errors.publicDisplayName = validatePublicName(values.publicDisplayName);
  }
  errors.phone = validatePhone(values.phone);
  errors.address = validateAddress(values);
  errors.birthDate = validateBirthDate(values.birthDate, today);
  for (const key of FIELD_ORDER) if (!errors[key]) delete errors[key];
  return errors;
}

function addressOf(values: ProfileForm): PostalAddress | null {
  if (addressBlank(values)) return null;
  return {
    line1: values.line1.trim(),
    line2: values.line2.trim() || null,
    postcode: values.postcode.trim(),
    city: values.city.trim(),
    country: values.country.trim(),
  };
}

/**
 * The `PATCH` body: only what differs from `saved`. `publicDisplayName` is sent only when the
 * person may set one (`publicDisplayNameAllowed`); an empty value clears it (`null`).
 */
export function buildUpdate(
  values: ProfileForm,
  saved: ProfileForm,
  publicDisplayNameAllowed = false,
): MyProfileUpdate {
  const update: MyProfileUpdate = {};
  if (values.givenName !== saved.givenName) update.givenName = values.givenName.trim();
  if (values.familyName !== saved.familyName) update.familyName = values.familyName.trim();
  if (publicDisplayNameAllowed && values.publicDisplayName !== saved.publicDisplayName) {
    update.publicDisplayName = values.publicDisplayName.trim() || null;
  }
  if (values.phone !== saved.phone) update.phone = values.phone.trim() || null;
  const addressKeys = ['line1', 'line2', 'postcode', 'city', 'country'] as const;
  if (addressKeys.some((key) => values[key] !== saved[key])) update.address = addressOf(values);
  if (values.birthDate !== saved.birthDate) update.birthDate = values.birthDate.trim() || null;
  return update;
}

/** Form fields (as `ProfileField`s) whose value differs between two forms, for the 412 dialog. */
export function differingFields(a: ProfileForm, b: ProfileForm): ProfileField[] {
  const out: ProfileField[] = [];
  if (a.givenName !== b.givenName) out.push('givenName');
  if (a.familyName !== b.familyName) out.push('familyName');
  if (a.publicDisplayName !== b.publicDisplayName) out.push('publicDisplayName');
  if (a.phone !== b.phone) out.push('phone');
  const addressKeys = ['line1', 'line2', 'postcode', 'city', 'country'] as const;
  if (addressKeys.some((key) => a[key] !== b[key])) out.push('address');
  if (a.birthDate !== b.birthDate) out.push('birthDate');
  return out;
}

/** `YYYY-MM-DD` from the local parts of a date (no UTC shift). */
export function toLocalIsoDate(date: Date): string {
  const pad = (n: number, width = 2) => String(n).padStart(width, '0');
  return `${pad(date.getFullYear(), 4)}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/** A local-midnight `Date` for a `YYYY-MM-DD` string. */
export function fromIsoDate(value: string): Date {
  const [y, m, d] = value.split('-').map(Number);
  return new Date(y!, m! - 1, d!);
}

/** The latest birth date that is old enough (today minus the minimum age, studio time zone). */
export function latestBirthDate(today: string = todayInParis()): string {
  const [y, m, d] = today.split('-').map(Number);
  return `${String(y! - MINIMUM_AGE).padStart(4, '0')}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}
