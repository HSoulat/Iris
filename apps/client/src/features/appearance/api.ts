/** The owner's Appearance client, on the same signed-in transport as other teacher screens. */
import { createAppearanceClient, type AppearanceClient } from '@iris/api-client';

import { studentAuth } from '../auth/session';
import { teacherTransport } from '../teacher/api';

export function appearanceClient(): AppearanceClient {
  const { baseUrl, fetcher } = teacherTransport();
  return createAppearanceClient(baseUrl, studentAuth(), fetcher);
}
