/**
 * Class details for a list of bookings. The booking API returns class IDs only, so titles and
 * times come from the public class read; a class that is no longer public (cancelled) maps to
 * null and the screen says "Class cancelled" rather than failing.
 */
import { ApiError, type ClassSession } from '@iris/api-client';

import { publicCatalogClient } from '../public-catalog/use-catalog-resource';

export async function classesById(
  ids: string[],
  signal?: AbortSignal,
): Promise<Map<string, ClassSession | null>> {
  const client = publicCatalogClient();
  const result = new Map<string, ClassSession | null>();
  if (!client) return result;
  await Promise.all(
    [...new Set(ids)].map(async (id) => {
      try {
        result.set(id, await client.getClass(id, signal));
      } catch (error) {
        if (error instanceof ApiError && error.status === 404) result.set(id, null);
        else throw error;
      }
    }),
  );
  return result;
}
