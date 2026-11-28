/** The presentation client, on the same signed-in transport as other teacher screens. */
import { createPresentationClient, type PresentationClient } from '@iris/api-client';

import { studentAuth } from '../auth/session';
import { teacherTransport } from '../teacher/api';

export function presentationClient(): PresentationClient {
  const { baseUrl, fetcher } = teacherTransport();
  return createPresentationClient(baseUrl, studentAuth(), fetcher);
}
