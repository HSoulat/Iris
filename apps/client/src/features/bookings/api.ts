import { createStudentClient, type StudentClient } from '@iris/api-client';
import { studentAuth } from '../auth/session';
import { onAgreementRequired } from '../privacy/agreement-gate';
import { apiBaseUrl, MISSING_API_BASE_URL } from '../../config/api-base-url';

/** Build the authenticated student client, or throw when the API origin is missing. */
export function studentClient(): StudentClient {
  const baseUrl = apiBaseUrl();
  if (!baseUrl) {
    throw new Error(MISSING_API_BASE_URL);
  }
  return createStudentClient(
    baseUrl,
    studentAuth(),
    onAgreementRequired((input, init) => fetch(input, init)),
  );
}
