import type { Page } from './public-catalog';
import { createRequester, type StudentAuth } from './student';

/** Owner-only totals for a studio-local period (FR-032, FR-067). All amounts in minor units. */
export interface FinanceSummary {
  currency: string;
  grossMinor: number;
  discountsMinor: number;
  refundsMinor: number;
  adjustmentsMinor: number;
  netMinor: number;
  vatCollectedMinor: number;
  paymentCount: number;
  refundCount: number;
  passesSold: number;
  passSessionsUsed: number;
  vouchersRedeemed: number;
}

export interface VatSetting {
  status: 'exempt' | 'registered';
  /** Rate in basis points; null when exempt. */
  rateBp?: number | null;
  effectiveFrom: string;
}

export interface FinanceAdjustment {
  reference: string;
  paymentReference: string;
  /** Signed, never 0. */
  amountMinor: number;
  currency: string;
  reason: string;
  recordedAt: string;
  localDate: string;
}

export interface FinanceAdjustmentInput {
  paymentId: string;
  amountMinor: number;
  reason: string;
}

export interface FinanceReportQuery {
  fromDate: string;
  toDate: string;
  format: 'csv' | 'pdf';
  lang: 'fr' | 'en';
}

/** Absolute URL of the on-demand finance report; the download is logged server-side. */
export function financeReportUrl(baseUrl: string, query: FinanceReportQuery): string {
  const root = new URL(baseUrl);
  const basePath = root.pathname.replace(/\/+$/, '');
  const params = new URLSearchParams({
    fromDate: query.fromDate,
    toDate: query.toDate,
    format: query.format,
    lang: query.lang,
  });
  return new URL(`${basePath}/api/v1/admin/finance/report?${params}`, root.origin).toString();
}

export function createFinanceClient(
  baseUrl: string,
  auth: StudentAuth,
  fetcher: typeof fetch = fetch,
) {
  const { send, json } = createRequester(baseUrl, auth, fetcher);
  const periodQuery = (period: { fromDate: string; toDate: string }) =>
    new URLSearchParams({ fromDate: period.fromDate, toDate: period.toDate });
  const adjustmentsPage = async (
    period: { fromDate: string; toDate: string },
    query: { q?: string; cursor?: string; limit?: number },
    signal?: AbortSignal,
  ) => {
    const params = periodQuery(period);
    for (const [key, value] of Object.entries(query)) {
      if (value !== undefined) params.set(key, String(value));
    }
    return json<Page<FinanceAdjustment>>(
      await send('GET', `/admin/finance/adjustments?${params}`, { signal }),
    );
  };

  return {
    getFinanceSummary: async (period: { fromDate: string; toDate: string }, signal?: AbortSignal) =>
      json<FinanceSummary>(
        await send('GET', `/admin/finance/summary?${periodQuery(period)}`, { signal }),
      ),
    financeReportUrl: (query: FinanceReportQuery) => financeReportUrl(baseUrl, query),
    getVatSetting: async (signal?: AbortSignal) =>
      json<{ current: VatSetting; history: VatSetting[] }>(
        await send('GET', '/admin/vat-setting', { signal }),
      ),
    setVatSetting: async (input: { status: 'exempt' | 'registered'; rateBp?: number }) =>
      json<VatSetting>(await send('PUT', '/admin/vat-setting', { body: input })),
    /** Immutable bookkeeping correction: moves no money (FR-067). */
    recordFinanceAdjustment: async (input: FinanceAdjustmentInput, idempotencyKey: string) =>
      json<FinanceAdjustment>(
        await send('POST', '/admin/finance/adjustments', { body: input, idempotencyKey }),
      ),
    /** One page of adjustments, newest first; follow `page.nextCursor` (FR-028). */
    listFinanceAdjustmentsPage: (
      period: { fromDate: string; toDate: string },
      query: { q?: string; cursor?: string; limit?: number } = {},
      signal?: AbortSignal,
    ) => adjustmentsPage(period, query, signal),
    /** Every adjustment of the period: follows all pages (use the Page variant for lists). */
    listFinanceAdjustments: async (
      period: { fromDate: string; toDate: string },
      signal?: AbortSignal,
    ) => {
      const items: FinanceAdjustment[] = [];
      let cursor: string | undefined;
      do {
        const page = await adjustmentsPage(period, { cursor }, signal);
        items.push(...page.items);
        // An older server answers without `page`: that was the whole list.
        const info = page.page as Page<unknown>['page'] | undefined;
        cursor = info?.nextCursor ?? undefined;
      } while (cursor);
      return items;
    },
    /** Partial refund (FR-066); 202 means requested, the status follows through refund events. */
    refundPaymentPartially: async (
      paymentId: string,
      input: { amountMinor: number; reason: string },
      idempotencyKey: string,
    ) => {
      await send('POST', `/admin/payments/${encodeURIComponent(paymentId)}/refunds`, {
        body: input,
        idempotencyKey,
      });
    },
  };
}

export type FinanceClient = ReturnType<typeof createFinanceClient>;
