import { describe, expect, it } from '@jest/globals';

import { createAdminClient } from '../src/admin';
import { ProfileVersionConflictError, createProfileClient, type MyProfile } from '../src/profile';
import { ApiError } from '../src/public-catalog';

const cookie = { kind: 'cookie', getCsrfToken: async () => 'csrf' } as const;

interface Sent {
  method: string;
  url: URL;
  headers: Record<string, string>;
  body: unknown;
}

function harness(response: unknown, status = 200, headers: Record<string, string> = {}) {
  const sent: Sent[] = [];
  const fetcher = (async (input: URL | string, init: RequestInit = {}) => {
    const raw = init.body;
    sent.push({
      method: init.method ?? 'GET',
      url: new URL(String(input)),
      headers: (init.headers ?? {}) as Record<string, string>,
      body: typeof raw === 'string' ? JSON.parse(raw) : raw,
    });
    const body = status === 204 || status === 202 ? null : JSON.stringify(response);
    return new Response(body, { status, headers });
  }) as unknown as typeof fetch;
  return {
    profile: createProfileClient('https://iris.test', cookie, fetcher),
    admin: createAdminClient('https://iris.test', cookie, fetcher),
    sent,
  };
}

const profile: MyProfile = {
  email: 'a@example.test',
  givenName: 'Ada',
  familyName: 'Lovelace',
  publicDisplayName: null,
  publicDisplayNameAllowed: false,
  phone: null,
  address: null,
  birthDate: null,
  pendingEmailChange: null,
  emailChangeAllowed: true,
};

describe('profile client', () => {
  it('reads the profile with its ETag', async () => {
    const { profile: client, sent } = harness(profile, 200, { ETag: '"3"' });
    const read = await client.getMyProfile();
    expect(read).toEqual({ profile, etag: '"3"' });
    expect(sent[0].method).toBe('GET');
    expect(sent[0].url.pathname).toBe('/api/v1/me/profile');
  });

  it('patches with If-Match and returns the new ETag', async () => {
    const { profile: client, sent } = harness(profile, 200, { ETag: '"4"' });
    const read = await client.updateMyProfile({ phone: null, givenName: 'Ada' }, '"3"');
    expect(read.etag).toBe('"4"');
    expect(sent[0].method).toBe('PATCH');
    expect(sent[0].headers['If-Match']).toBe('"3"');
    expect(sent[0].headers['X-CSRF-Token']).toBe('csrf');
    expect(sent[0].body).toEqual({ phone: null, givenName: 'Ada' });
  });

  it('surfaces a 412 with the current profile', async () => {
    const { profile: client } = harness(
      { code: 'profile.version_conflict', detail: 'Outdated', current: profile },
      412,
    );
    const error = await client.updateMyProfile({ phone: '1' }, '"1"').catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ProfileVersionConflictError);
    expect(error).toBeInstanceOf(ApiError);
    const conflict = error as ProfileVersionConflictError;
    expect(conflict.status).toBe(412);
    expect(conflict.code).toBe('profile.version_conflict');
    expect(conflict.current).toEqual(profile);
  });

  it('passes other error codes and fields through', async () => {
    const { profile: client } = harness({ code: 'profile.phone_invalid', field: 'phone' }, 422);
    const error = (await client.updateMyProfile({ phone: 'x' }, '"1"').catch((e) => e)) as ApiError;
    expect(error).not.toBeInstanceOf(ProfileVersionConflictError);
    expect(error.status).toBe(422);
    expect(error.code).toBe('profile.phone_invalid');
    expect(error.field).toBe('phone');
  });

  it('requests, cancels and confirms an email change', async () => {
    const { profile: client, sent } = harness(null, 202);
    await client.requestEmailChange('b@example.test');
    expect(sent[0].method).toBe('POST');
    expect(sent[0].url.pathname).toBe('/api/v1/me/email-change');
    expect(sent[0].body).toEqual({ newEmail: 'b@example.test' });
    const second = harness(null, 204);
    await second.profile.cancelEmailChange();
    expect(second.sent[0].method).toBe('DELETE');
    expect(second.sent[0].url.pathname).toBe('/api/v1/me/email-change');
    await second.profile.confirmEmailChange('tok');
    expect(second.sent[1].url.pathname).toBe('/api/v1/email-change/confirmation');
    expect(second.sent[1].body).toEqual({ token: 'tok' });
  });

  it('keeps email-change problem codes', async () => {
    const reauth = harness({ code: 'auth.reauthentication_required' }, 401);
    await expect(reauth.profile.requestEmailChange('b@example.test')).rejects.toMatchObject({
      status: 401,
      code: 'auth.reauthentication_required',
    });
    const expired = harness({ code: 'profile.email_change_expired' }, 410);
    await expect(expired.profile.confirmEmailChange('t')).rejects.toMatchObject({
      status: 410,
      code: 'profile.email_change_expired',
    });
  });
});

describe('admin additions (feature 011)', () => {
  it('reads a roster contact', async () => {
    const contact = { studentId: 's 1', phone: null, address: null, birthDate: null };
    const { admin, sent } = harness(contact);
    expect(await admin.getRosterStudentContact('c1', 's 1')).toEqual(contact);
    expect(sent[0].url.pathname).toBe('/api/v1/classes/c1/roster/s%201/contact');
  });

  it('geocodes with an encoded query and language', async () => {
    const { admin, sent } = harness({ items: [{ label: 'Rue', lat: 1, lon: 2 }] });
    const result = await admin.geocodeAddress('12 rue & co', 'fr');
    expect(result.items).toHaveLength(1);
    expect(sent[0].url.pathname).toBe('/api/v1/admin/geocode');
    expect(sent[0].url.searchParams.get('q')).toBe('12 rue & co');
    expect(sent[0].url.searchParams.get('lang')).toBe('fr');
  });

  it('passes geocode problem codes through', async () => {
    const { admin } = harness({ code: 'geocode.rate_limited' }, 429);
    await expect(admin.geocodeAddress('abc', 'en')).rejects.toMatchObject({
      status: 429,
      code: 'geocode.rate_limited',
    });
  });
});
