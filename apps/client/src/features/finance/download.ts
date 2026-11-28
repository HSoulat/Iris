/**
 * Download a finance report (feature 002, T092; FR-033, FR-034). The server records the download
 * before it sends the file, so a failure (for example 503 when the audit log is unavailable)
 * means nothing was delivered. The web session cookie authenticates the request; native apps
 * have no file-saving path here, so the screen only offers downloads on the web.
 */
import type { FinanceReportQuery } from '@iris/api-client';

import { financeClient, teacherTransport } from '../teacher/api';
import { reportFileName } from './logic';

export async function downloadFinanceReport(query: FinanceReportQuery): Promise<void> {
  const url = financeClient().financeReportUrl(query);
  const response = await teacherTransport().fetcher(url, { credentials: 'include' });
  if (!response.ok) throw new Error(`Report download failed (${response.status}).`);
  const blob = await response.blob();
  const href = URL.createObjectURL(blob);
  try {
    const link = document.createElement('a');
    link.href = href;
    link.download = reportFileName(query.fromDate, query.toDate, query.format);
    document.body.appendChild(link);
    link.click();
    link.remove();
  } finally {
    URL.revokeObjectURL(href);
  }
}
