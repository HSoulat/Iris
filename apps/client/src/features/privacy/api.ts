import { createPrivacyClient, type PrivacyClient } from '@iris/api-client';

import { apiBaseUrl, MISSING_API_BASE_URL } from '../../config/api-base-url';
import { studentAuth } from '../auth/session';
import { teacherTransport } from '../teacher/api';
import { onAgreementRequired } from './agreement-gate';

/** Student-side privacy client (export URL, deletion, current agreement, acceptance). */
export function privacyClient(): PrivacyClient {
  const baseUrl = apiBaseUrl();
  if (!baseUrl) throw new Error(MISSING_API_BASE_URL);
  return createPrivacyClient(baseUrl, studentAuth(), onAgreementRequired((i, init) => fetch(i, init)));
}

/** Owner-side privacy client (agreement draft and publish), with the teacher transport. */
export function adminPrivacyClient(): PrivacyClient {
  const { baseUrl, fetcher } = teacherTransport();
  return createPrivacyClient(baseUrl, studentAuth(), fetcher);
}
