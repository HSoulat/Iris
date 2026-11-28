import { createProfileClient, type ProfileClient } from '@iris/api-client';

import { apiBaseUrl, MISSING_API_BASE_URL } from '../../config/api-base-url';
import { studentAuth } from '../auth/session';
import { onAgreementRequired } from '../privacy/agreement-gate';

/** The authenticated own-profile client (feature 011), or a throw when the API origin is missing. */
export function profileClient(): ProfileClient {
  const baseUrl = apiBaseUrl();
  if (!baseUrl) throw new Error(MISSING_API_BASE_URL);
  return createProfileClient(
    baseUrl,
    studentAuth(),
    onAgreementRequired((input, init) => fetch(input, init)),
  );
}
