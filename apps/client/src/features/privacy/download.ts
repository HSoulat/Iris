/**
 * Download the caller's personal-data export (FR-059). The web session cookie authenticates the
 * request; a refusal (429 rate limit, 503 unavailable) comes back as an `ApiError` carrying the
 * problem's stable code, so the screen can show a translated message.
 */
import { ApiError, type DataExportFormat } from '@iris/api-client';

import { onAgreementRequired } from './agreement-gate';
import { privacyClient } from './api';

export async function downloadDataExport(format: DataExportFormat): Promise<void> {
  const url = privacyClient().dataExportUrl(format);
  const response = await onAgreementRequired((i, init) => fetch(i, init))(url, {
    credentials: 'include',
  });
  if (!response.ok) {
    let code: string | undefined;
    try {
      const body = (await response.json()) as { code?: unknown };
      code = typeof body.code === 'string' ? body.code : undefined;
    } catch {
      /* no problem body */
    }
    throw new ApiError(`Export failed (${response.status}).`, response.status, { code });
  }
  const blob = await response.blob();
  const href = URL.createObjectURL(blob);
  try {
    const link = document.createElement('a');
    link.href = href;
    link.download = `iris-data.${format}`;
    document.body.appendChild(link);
    link.click();
    link.remove();
  } finally {
    URL.revokeObjectURL(href);
  }
}
