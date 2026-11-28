import { beforeAll, beforeEach, describe, expect, it, jest } from '@jest/globals';
import { PortalHost } from '@rn-primitives/portal';
import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';

// Feature 002 (T092): Finance & reports and Adjustments. The finance client is an in-memory fake.
const mockSummary = jest.fn<(period: unknown) => Promise<unknown>>();
const mockVat = jest.fn<() => Promise<unknown>>();
const mockList = jest.fn<(period: unknown) => Promise<unknown>>();
const mockRecord = jest.fn<(input: unknown, key: string) => Promise<unknown>>();

jest.mock('../../src/features/teacher/api', () => ({
  financeClient: () => ({
    getFinanceSummary: mockSummary,
    getVatSetting: mockVat,
    listFinanceAdjustmentsPage: mockList,
    recordFinanceAdjustment: mockRecord,
  }),
  teacherTransport: () => ({ fetcher: jest.fn() }),
}));
jest.mock('expo-router', () => {
  const { Text } = jest.requireActual<typeof import('react-native')>('react-native');
  return {
    Link: ({ children }: { children: unknown }) => <Text>{children as string}</Text>,
  };
});

import { AdjustmentsScreen } from '../../src/features/finance/adjustments-screen';
import { FinanceScreen } from '../../src/features/finance/finance-screen';
import { initI18n } from '../../src/i18n';
import { setLanguage } from '../../src/preferences/language';
import type { KeyValueStorage } from '../../src/preferences/storage';

const memory: KeyValueStorage = { getItem: () => null, setItem: () => undefined };
const PAYMENT_ID = '0b1c3c3e-6c1a-4a53-9a43-5a3a3c6f2d11';

const SUMMARY = {
  currency: 'EUR',
  grossMinor: 125000,
  discountsMinor: 2000,
  refundsMinor: 5000,
  adjustmentsMinor: -1000,
  netMinor: 117000,
  vatCollectedMinor: 0,
  paymentCount: 10,
  refundCount: 1,
  passesSold: 6,
  passSessionsUsed: 2,
  vouchersRedeemed: 3,
};
const ADJUSTMENT = {
  reference: 'ADJ-20261019-AAAA',
  paymentReference: 'PAY-20261001-BBBB',
  amountMinor: -1000,
  currency: 'EUR',
  reason: 'Duplicate charge',
  recordedAt: '2026-10-19T10:00:00Z',
  localDate: '2026-10-19',
};

beforeAll(async () => {
  await initI18n('fr');
  setLanguage('en', memory);
});

beforeEach(() => {
  jest.spyOn(console, 'warn').mockImplementation(() => undefined);
  mockSummary.mockReset().mockResolvedValue(SUMMARY);
  mockVat
    .mockReset()
    .mockResolvedValue({ current: { status: 'exempt', effectiveFrom: '2026-01-01' } });
  mockList.mockReset().mockResolvedValue({ items: [ADJUSTMENT], page: { nextCursor: null } });
  mockRecord.mockReset().mockResolvedValue(ADJUSTMENT);
});

describe('Finance & reports', () => {
  it('shows the period totals and hides VAT while the studio is exempt', async () => {
    await render(<FinanceScreen />);
    await waitFor(() => expect(screen.getByTestId('finance-net')).toBeTruthy());
    expect(screen.getByTestId('finance-gross').props.children).toBeTruthy();
    expect(screen.getByText('Gross revenue')).toBeTruthy();
    expect(screen.getByTestId('finance-adjustments')).toBeTruthy();
    expect(screen.queryByTestId('finance-vat')).toBeNull();
    expect(screen.getByText('Vouchers redeemed')).toBeTruthy();
  });

  it('shows VAT collected when the studio is registered', async () => {
    mockVat.mockResolvedValue({
      current: { status: 'registered', rateBp: 2000, effectiveFrom: '2026-01-01' },
    });
    await render(<FinanceScreen />);
    await waitFor(() => expect(screen.getByTestId('finance-vat')).toBeTruthy());
  });
});

describe('Adjustments', () => {
  it('lists the period’s adjustments with no edit or delete control', async () => {
    await render(
      <>
        <AdjustmentsScreen />
        <PortalHost />
      </>,
    );
    await waitFor(() => expect(screen.getByTestId('adjustment-row')).toBeTruthy());
    expect(screen.getByText('Duplicate charge')).toBeTruthy();
    expect(screen.queryByText(/^(Edit|Delete)/)).toBeNull();
  });

  it('requires the payment, a non-zero amount, and a reason before recording', async () => {
    await render(
      <>
        <AdjustmentsScreen />
        <PortalHost />
      </>,
    );
    await waitFor(() => expect(screen.getByTestId('adjustment-row')).toBeTruthy());
    await fireEvent.press(screen.getByText('Record an adjustment'));
    expect(screen.getByText(/moves no money/)).toBeTruthy();
    await fireEvent.press(screen.getByText('Record adjustment'));
    expect(screen.getByText('A reason is required.')).toBeTruthy();
    expect(screen.getByText(/Enter the identifier/)).toBeTruthy();
    expect(mockRecord).not.toHaveBeenCalled();
  });

  it('sends the signed amount in minor units with an idempotency key and reloads the list', async () => {
    await render(
      <>
        <AdjustmentsScreen />
        <PortalHost />
      </>,
    );
    await waitFor(() => expect(screen.getByTestId('adjustment-row')).toBeTruthy());
    await fireEvent.press(screen.getByText('Record an adjustment'));
    await fireEvent.changeText(screen.getByLabelText('Original payment'), PAYMENT_ID);
    await fireEvent.changeText(screen.getByLabelText(/^Signed amount/), '-12,50');
    await fireEvent.changeText(screen.getByLabelText('Reason'), ' Wrong price ');
    await fireEvent.press(screen.getByText('Record adjustment'));
    await waitFor(() => expect(mockRecord).toHaveBeenCalledTimes(1));
    const [input, key] = mockRecord.mock.calls[0];
    expect(input).toEqual({ paymentId: PAYMENT_ID, amountMinor: -1250, reason: 'Wrong price' });
    expect(key.length).toBeGreaterThan(0);
    await waitFor(() => expect(mockList).toHaveBeenCalledTimes(2));
  });
});
