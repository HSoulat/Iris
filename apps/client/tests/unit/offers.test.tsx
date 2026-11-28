import { afterEach, beforeAll, beforeEach, describe, expect, it, jest } from '@jest/globals';
import { PortalHost } from '@rn-primitives/portal';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react-native';
import { ApiError, type Voucher } from '@iris/api-client';

// Feature 007 (US5, T066): the offers screen with its Pass offers and Vouchers tabs, the voucher
// rows, search and status filter, the form with its preview sentence and blur validation, the
// Deactivate confirmation, and the professor's read-only view. The network client, the router,
// and the session are fakes; lists, forms, and dialogs are real.
type Call = Record<string, unknown>;
const mockListVouchers = jest.fn<(query: Call) => Promise<unknown>>();
const mockCreateVoucher = jest.fn<(input: Call) => Promise<unknown>>();
const mockUpdateVoucher = jest.fn<(id: string, changes: Call) => Promise<unknown>>();
const mockDeleteVoucher = jest.fn<(id: string) => Promise<unknown>>();
const mockDeletePassOffer = jest.fn<(id: string) => Promise<unknown>>();
const mockUnlockVoucher = jest.fn<(id: string) => Promise<unknown>>();
const mockGetOfferStatus = jest.fn<() => Promise<unknown>>();
const mockListPassOffers = jest.fn<(query: Call) => Promise<unknown>>();
const mockCreatePassOffer = jest.fn<(input: Call) => Promise<unknown>>();
const mockUpdatePassOffer = jest.fn<(id: string, changes: Call) => Promise<unknown>>();
let mockRoles: string[] = ['owner'];
let mockParams: Record<string, string> = {};
let mockWide = false;

jest.mock('@iris/api-client', () => ({
  ...jest.requireActual<object>('@iris/api-client'),
  createTeacherClient: () => ({
    listVouchers: (query: Call) => mockListVouchers(query),
    createVoucher: (input: Call) => mockCreateVoucher(input),
    updateVoucher: (id: string, changes: Call) => mockUpdateVoucher(id, changes),
    unlockVoucher: (id: string) => mockUnlockVoucher(id),
    deleteVoucher: (id: string) => mockDeleteVoucher(id),
    deletePassOffer: (id: string) => mockDeletePassOffer(id),
    getOfferStatus: () => mockGetOfferStatus(),
    listAdminPassOffers: (query: Call) => mockListPassOffers(query),
    createPassOffer: (input: Call) => mockCreatePassOffer(input),
    updatePassOffer: (id: string, changes: Call) => mockUpdatePassOffer(id, changes),
  }),
}));
jest.mock('../../src/config/api-base-url', () => ({
  apiBaseUrl: () => 'https://api.example.test',
  MISSING_API_BASE_URL: 'missing',
}));
jest.mock('expo-router', () => {
  const { Text } = jest.requireActual<typeof import('react-native')>('react-native');
  return {
    useNavigation: () => null,
    useLocalSearchParams: () => mockParams,
    // A plain host element, so the test sees the props the real Link forwards to the anchor
    // (react-native-web only emits `aria-selected` for the `aria-*` prop, not accessibilityState).
    Link: ({
      href,
      children,
      accessibilityState,
      testID,
      'aria-selected': ariaSelected,
    }: {
      href: string;
      children: React.ReactNode;
      accessibilityState?: object;
      testID?: string;
      'aria-selected'?: boolean;
    }) => (
      <Text
        accessibilityHint={href}
        accessibilityState={accessibilityState}
        testID={testID}
        accessibilityLabel={`aria-selected=${String(ariaSelected)}`}
      >
        {children}
      </Text>
    ),
  };
});
jest.mock('../../src/features/auth/current-user', () => ({
  useSession: () => ({ status: 'signed-in', user: { roles: mockRoles } }),
  getCurrentSession: () => null,
  refreshSession: () => Promise.resolve(),
}));
jest.mock('../../src/ui/page-header', () => ({
  ...jest.requireActual<object>('../../src/ui/page-header'),
  useIsWide: () => mockWide,
}));

import OffersScreen from '../../app/(admin)/admin/offers/index';
import {
  describeValidity,
  parseEndOfDay,
  parseStartDate,
  voucherPreview,
  type VoucherDraft,
} from '../../src/features/commerce/voucher-text';
import { i18n, initI18n } from '../../src/i18n';
import { setLanguage } from '../../src/preferences/language';
import type { KeyValueStorage } from '../../src/preferences/storage';

const memory: KeyValueStorage = { getItem: () => null, setItem: () => undefined };

function voucher(id: string, code: string, extra: Partial<Voucher> = {}): Voucher {
  return {
    id,
    code,
    displayStatus: 'active',
    redemptionCount: 0,
    remainingRedemptions: 50,
    discountType: 'percentage',
    discountValue: 1500,
    currency: null,
    status: 'active',
    eligibility: 'class_booking',
    validFrom: '2026-02-28T23:00:00.000Z',
    validUntil: '2026-03-31T21:59:59.000Z',
    redemptionLimit: 50,
    perStudentLimit: 1,
    ...extra,
  };
}

const SPRING = voucher('v1', 'SPRING15');
const FIVE: Voucher[] = [
  SPRING,
  voucher('v2', 'LATER', { displayStatus: 'not_yet_valid', validFrom: '2099-01-01T00:00:00.000Z' }),
  voucher('v3', 'OLD', { displayStatus: 'expired', status: 'expired' }),
  voucher('v4', 'GONE', {
    displayStatus: 'used_up',
    redemptionCount: 50,
    remainingRedemptions: 0,
    discountType: 'fixed',
    discountValue: 1000,
    currency: 'EUR',
    eligibility: 'session_pass',
    validUntil: null,
  }),
  voucher('v5', 'STOPPED', { displayStatus: 'deactivated', status: 'inactive' }),
];

function text(testID: string): string {
  const flat = (node: unknown): string =>
    Array.isArray(node) ? node.map(flat).join('') : typeof node === 'string' ? node : '';
  return flat(screen.getByTestId(testID).props.children);
}

beforeAll(async () => {
  await initI18n('fr');
});

beforeEach(async () => {
  jest.spyOn(console, 'warn').mockImplementation(() => undefined);
  mockListVouchers.mockReset().mockResolvedValue({ items: FIVE, page: { nextCursor: null } });
  mockCreateVoucher.mockReset().mockResolvedValue({});
  mockUpdateVoucher.mockReset().mockResolvedValue({});
  mockUnlockVoucher.mockReset().mockResolvedValue({});
  mockDeleteVoucher.mockReset().mockResolvedValue(undefined);
  mockDeletePassOffer.mockReset().mockResolvedValue(undefined);
  mockGetOfferStatus.mockReset().mockResolvedValue({
    passOffers: [{ offerId: 'offer-0001-xxxx', status: 'published', redemptionCount: 7 }],
    vouchers: [],
  });
  mockListPassOffers.mockReset().mockResolvedValue({
    items: [
      {
        id: 'o1',
        name: 'Ten classes',
        sessionCount: 10,
        validityDays: 90,
        priceMinor: 12000,
        currency: 'EUR',
        status: 'draft',
      },
      {
        id: 'o2',
        name: 'Five classes',
        sessionCount: 5,
        validityDays: 60,
        priceMinor: 7000,
        currency: 'EUR',
        status: 'published',
      },
    ],
    page: { nextCursor: null },
  });
  mockCreatePassOffer.mockReset().mockResolvedValue({});
  mockUpdatePassOffer.mockReset().mockResolvedValue({});
  mockRoles = ['owner'];
  mockParams = {};
  mockWide = true;
  await speak('en');
});

afterEach(() => jest.useRealTimers());

async function speak(language: 'en' | 'fr') {
  await setLanguage(language, memory);
  await i18n.changeLanguage(language);
}

async function renderOffers() {
  await render(
    <>
      <OffersScreen />
      <PortalHost />
    </>,
  );
}

async function renderVouchers() {
  mockParams = { tab: 'vouchers' };
  await renderOffers();
  await screen.findByTestId('voucher-code-v1');
}

describe('tabs', () => {
  it('shows the Pass offers tab by default and links both tabs', async () => {
    await renderOffers();
    await screen.findByText('Ten classes');
    const pass = screen.getByTestId('offers-tab-pass');
    const vouchers = screen.getByTestId('offers-tab-vouchers');
    expect(pass.props.accessibilityState).toEqual(expect.objectContaining({ selected: true }));
    expect(vouchers.props.accessibilityState).toEqual(expect.objectContaining({ selected: false }));
    expect(pass.props.accessibilityLabel).toBe('aria-selected=true');
    expect(vouchers.props.accessibilityLabel).toBe('aria-selected=false');
    expect(pass.props.accessibilityHint).toBe('/admin/offers');
    expect(vouchers.props.accessibilityHint).toBe('/admin/offers?tab=vouchers');
    expect(screen.queryByTestId('voucher-code-v1')).toBeNull();
  });

  it('opens on the Vouchers tab for ?tab=vouchers', async () => {
    await renderVouchers();
    expect(screen.getByTestId('offers-tab-vouchers').props.accessibilityState).toEqual(
      expect.objectContaining({ selected: true }),
    );
    expect(screen.queryByText('Ten classes')).toBeNull();
  });

  it('puts the New button before the list, and the form is closed until asked', async () => {
    await renderVouchers();
    const json = JSON.stringify(screen.toJSON());
    expect(json.indexOf('new-voucher-button')).toBeLessThan(json.indexOf('voucher-code-v1'));
    expect(screen.queryByTestId('voucher-form')).toBeNull();
  });

  it('opens the form in a side panel on wide screens', async () => {
    await renderVouchers();
    await fireEvent.press(screen.getByTestId('new-voucher-button'));
    expect(screen.getByTestId('side-panel')).toBeTruthy();
    expect(screen.getByTestId('voucher-form')).toBeTruthy();
  });

  it('opens the form in a dialog on phones', async () => {
    mockWide = false;
    await renderVouchers();
    await fireEvent.press(screen.getByTestId('new-voucher-button'));
    expect(screen.queryByTestId('side-panel')).toBeNull();
    expect(await screen.findByTestId('voucher-form')).toBeTruthy();
  });
});

describe('voucher rows', () => {
  it('shows the full code, the discount in words, eligibility, validity, uses, and status', async () => {
    await renderVouchers();
    expect(text('voucher-code-v1')).toBe('SPRING15');
    expect(text('voucher-discount-v1')).toBe('15% off');
    expect(text('voucher-eligibility-v1')).toBe('Class bookings');
    expect(text('voucher-validity-v1')).toBe('from 1 to 31 March');
    expect(text('voucher-uses-v1')).toBe('0 / 50');
    expect(screen.getByTestId('voucher-status-v1')).toBeTruthy();
    expect(within(screen.getByTestId('voucher-status-v1')).getByText('Active')).toBeTruthy();
    // A fixed amount goes through the money helper; no end date reads "from".
    expect(text('voucher-discount-v4')).toBe('€10.00 off');
    expect(text('voucher-validity-v4')).toBe('from 1 March');
    expect(text('voucher-uses-v4')).toBe('50 / 50');
  });

  it('shows one of the five statuses, translated', async () => {
    await renderVouchers();
    const expected = ['Active', 'Not yet valid', 'Expired', 'Used up', 'Archived'];
    expected.forEach((label, index) => {
      const badge = screen.getByTestId(`voucher-status-v${index + 1}`);
      expect(within(badge).getByText(label)).toBeTruthy();
    });
  });

  it('translates the rows into French', async () => {
    await speak('fr');
    await renderVouchers();
    expect(text('voucher-discount-v1')).toBe('15\u00a0% de réduction');
    expect(text('voucher-discount-v4')).toBe('10,00\u00a0€ de réduction');
    expect(text('voucher-validity-v1')).toBe('du 1 au 31 mars');
    expect(text('voucher-eligibility-v4')).toBe('Cartes de séances');
    expect(within(screen.getByTestId('voucher-status-v5')).getByText('Archivé')).toBeTruthy();
    expect(
      within(screen.getByTestId('voucher-status-v2')).getByText('Pas encore valide'),
    ).toBeTruthy();
  });

  it.each(['en', 'fr'] as const)('shows no raw value in %s', async (language) => {
    await speak(language);
    await renderVouchers();
    const everything = JSON.stringify(screen.toJSON());
    for (const raw of ['not_yet_valid', 'used_up', 'class_booking', 'session_pass', 'percentage']) {
      // Test IDs and accessibility hints may carry identifiers; only rendered text counts.
      const rendered = everything.replace(/"(testID|accessibilityHint)":"[^"]*"/g, '');
      expect(rendered).not.toContain(raw);
    }
    expect(screen.queryByText(/admin\.(offers|vouchers007|offersTabs)/)).toBeNull();
  });
});

describe('list controls', () => {
  it('searches by code and filters by display status through the server', async () => {
    await renderVouchers();
    mockListVouchers.mockClear();
    jest.useFakeTimers();
    await fireEvent.changeText(screen.getByLabelText('Search vouchers by code'), 'ring');
    await act(async () => {
      jest.advanceTimersByTime(400);
    });
    jest.useRealTimers();
    await waitFor(() =>
      expect(mockListVouchers).toHaveBeenCalledWith(expect.objectContaining({ q: 'ring' })),
    );
    await fireEvent.press(screen.getByLabelText('Used up'));
    await waitFor(() =>
      expect(mockListVouchers).toHaveBeenCalledWith(
        expect.objectContaining({ displayStatus: 'used_up' }),
      ),
    );
  });

  it('offers the five statuses in the filter', async () => {
    await renderVouchers();
    for (const label of ['Active', 'Not yet valid', 'Expired', 'Used up', 'Archived']) {
      expect(screen.getByLabelText(label)).toBeTruthy();
    }
  });
});

describe('voucherPreview', () => {
  const base: VoucherDraft = {
    code: 'SPRING15',
    type: 'percentage',
    value: '15',
    eligibility: 'class_booking',
    from: '2026-03-01',
    until: '2026-03-31',
    limit: '50',
    perStudent: '',
  };
  const preview = (language: 'fr' | 'en', draft: Partial<VoucherDraft> = {}) =>
    voucherPreview({ ...base, ...draft }, i18n.getFixedT(language), language, 'Europe/Paris');

  it('builds the four-part sentence in French and English', () => {
    expect(preview('fr')).toBe(
      '15\u00a0% de réduction sur les cours, du 1 au 31 mars, 50 utilisations',
    );
    expect(preview('en')).toBe('15% off on classes, from 1 to 31 March, 50 uses');
  });

  it.each([
    ['class_booking', 'sur les cours', 'on classes'],
    ['session_pass', 'sur les cartes', 'on passes'],
    ['all', 'sur tout', 'on everything'],
  ] as const)('describes the %s eligibility', (eligibility, fr, en) => {
    expect(preview('fr', { eligibility })).toContain(fr);
    expect(preview('en', { eligibility })).toContain(en);
  });

  it('describes a fixed amount with the money helper', () => {
    expect(preview('fr', { type: 'fixed', value: '10' })).toMatch(/^10,00\u00a0€ de réduction/);
    expect(preview('en', { type: 'fixed', value: '10' })).toMatch(/^€10\.00 off/);
  });

  it('describes validity with and without an end date', () => {
    expect(preview('fr', { until: '' })).toContain('à partir du 1 mars');
    expect(preview('en', { until: '' })).toContain('from 1 March');
    expect(preview('en', { until: '2026-04-05' })).toContain('from 1 March to 5 April');
  });

  it('adds the per-student limit to the limit part', () => {
    expect(preview('fr', { perStudent: '1' })).toMatch(/50 utilisations, 1 par élève$/);
    expect(preview('en', { perStudent: '1' })).toMatch(/50 uses, 1 per student$/);
    expect(preview('en', { limit: '1' })).toMatch(/1 use$/);
  });

  it('leaves out a part whose field is empty or invalid', () => {
    expect(preview('en', { value: '' })).toBe('on classes, from 1 to 31 March, 50 uses');
    expect(preview('en', { value: '150' })).toBe('on classes, from 1 to 31 March, 50 uses');
    expect(preview('en', { from: '', until: '' })).toBe('15% off on classes, 50 uses');
    expect(preview('en', { until: 'soon' })).toBe('15% off on classes, 50 uses');
    expect(preview('en', { limit: '' })).toBe('15% off on classes, from 1 to 31 March');
    expect(preview('en', { limit: '0', perStudent: '1' })).toBe(
      '15% off on classes, from 1 to 31 March',
    );
  });
});

describe('voucher form', () => {
  async function openForm() {
    await renderVouchers();
    await fireEvent.press(screen.getByTestId('new-voucher-button'));
    await screen.findByTestId('voucher-form');
  }

  it('shows the preview sentence as the owner types', async () => {
    await openForm();
    await fireEvent.changeText(screen.getByLabelText('Voucher code'), 'spring15');
    await fireEvent.changeText(screen.getByLabelText('Discount percentage'), '15');
    await fireEvent.changeText(
      screen.getByLabelText('Valid from (YYYY-MM-DD, optional)'),
      '2026-03-01',
    );
    await fireEvent.changeText(
      screen.getByLabelText('Valid until (YYYY-MM-DD, optional)'),
      '2026-03-31',
    );
    await fireEvent.changeText(screen.getByLabelText('Total number of uses'), '50');
    await fireEvent.press(screen.getByLabelText('Class bookings'));
    expect(text('voucher-preview')).toBe('15% off on classes, from 1 to 31 March, 50 uses');
  });

  it('validates a field when it is left, with the message next to it, and clears it when fixed', async () => {
    await openForm();
    const percentage = screen.getByLabelText('Discount percentage');
    await fireEvent.changeText(percentage, '150');
    expect(screen.queryByText('A percentage cannot be more than 100.')).toBeNull();
    await fireEvent(percentage, 'blur');
    expect(screen.getByText('A percentage cannot be more than 100.')).toBeTruthy();
    await fireEvent.changeText(percentage, '15');
    expect(screen.queryByText('A percentage cannot be more than 100.')).toBeNull();

    const from = screen.getByLabelText('Valid from (YYYY-MM-DD, optional)');
    const until = screen.getByLabelText('Valid until (YYYY-MM-DD, optional)');
    await fireEvent.changeText(from, '2026-03-31');
    await fireEvent.changeText(until, '2026-03-01');
    await fireEvent(until, 'blur');
    expect(screen.getByText('The end date cannot be before the start date.')).toBeTruthy();
  });

  it('validates every field again on save and does not send an invalid form', async () => {
    await openForm();
    await fireEvent.press(screen.getByTestId('voucher-submit'));
    expect(mockCreateVoucher).not.toHaveBeenCalled();
    expect(screen.getAllByRole('alert').length).toBeGreaterThan(0);
  });

  it('sends a valid voucher and closes the form', async () => {
    await openForm();
    await fireEvent.changeText(screen.getByLabelText('Voucher code'), 'SPRING15');
    await fireEvent.changeText(screen.getByLabelText('Discount percentage'), '15');
    await fireEvent.changeText(
      screen.getByLabelText('Valid from (YYYY-MM-DD, optional)'),
      '2026-03-01',
    );
    await fireEvent.changeText(
      screen.getByLabelText('Valid until (YYYY-MM-DD, optional)'),
      '2026-03-31',
    );
    await fireEvent.changeText(screen.getByLabelText('Total number of uses'), '50');
    await fireEvent.press(screen.getByTestId('voucher-submit'));
    await waitFor(() => expect(mockCreateVoucher).toHaveBeenCalledTimes(1));
    expect(mockCreateVoucher.mock.calls[0]![0]).toEqual(
      expect.objectContaining({
        code: 'SPRING15',
        discountType: 'percentage',
        discountValue: 1500,
        redemptionLimit: 50,
        validFrom: '2026-02-28T23:00:00.000Z',
        validUntil: '2026-03-31T21:59:59.000Z',
      }),
    );
    await waitFor(() => expect(screen.queryByTestId('voucher-form')).toBeNull());
  });

  it('shows a taken code next to the code field', async () => {
    mockCreateVoucher.mockRejectedValue(
      new ApiError('Conflict', 409, { code: 'voucher_code_taken', field: 'code' }),
    );
    await openForm();
    await fireEvent.changeText(screen.getByLabelText('Voucher code'), 'SPRING15');
    await fireEvent.changeText(screen.getByLabelText('Discount percentage'), '15');
    await fireEvent.changeText(screen.getByLabelText('Total number of uses'), '50');
    await fireEvent.press(screen.getByTestId('voucher-submit'));
    expect(await screen.findByText('This code is already used by another voucher.')).toBeTruthy();
    expect(screen.queryByText('voucher_code_taken')).toBeNull();
    // Editing the code clears the message.
    await fireEvent.changeText(screen.getByLabelText('Voucher code'), 'SPRING16');
    expect(screen.queryByText('This code is already used by another voucher.')).toBeNull();
  });
});

describe('deactivate', () => {
  it('asks for confirmation with its consequences before deactivating', async () => {
    await renderVouchers();
    await fireEvent.press(screen.getByTestId('voucher-deactivate-v1'));
    expect(screen.getByText('Archive the voucher SPRING15?')).toBeTruthy();
    expect(screen.getByText('Purchases already made with it are not changed.')).toBeTruthy();
    expect(mockUpdateVoucher).not.toHaveBeenCalled();
    await fireEvent.press(within(screen.getByTestId('confirm-destructive')).getByText('Archive'));
    await waitFor(() =>
      expect(mockUpdateVoucher).toHaveBeenCalledWith('v1', { status: 'inactive' }),
    );
  });

  it('offers Archive only on active vouchers', async () => {
    await renderVouchers();
    expect(screen.getByTestId('voucher-deactivate-v1')).toBeTruthy();
    expect(screen.queryByTestId('voucher-deactivate-v5')).toBeNull();
  });
});

describe('professor', () => {
  beforeEach(() => {
    mockRoles = ['professor'];
  });

  it('shows the same voucher rows with no actions and no New button', async () => {
    await renderOffers();
    await screen.findByTestId('voucher-code-v1');
    expect(text('voucher-code-v1')).toBe('SPRING15');
    expect(text('voucher-discount-v1')).toBe('15% off');
    expect(text('voucher-uses-v1')).toBe('0 / 50');
    expect(screen.queryByTestId('voucher-deactivate-v1')).toBeNull();
    expect(screen.queryByTestId('new-voucher-button')).toBeNull();
    expect(screen.queryByTestId('new-pass-offer-button')).toBeNull();
    expect(mockListPassOffers).not.toHaveBeenCalled();
  });

  it('shows each pass offer with its sales count', async () => {
    await renderOffers();
    expect(await screen.findByText(/Pass offer offer-00: Published · 7 sold/)).toBeTruthy();
  });
});

describe('pass offer on/off and delete', () => {
  const archivedOffer = {
    id: 'o3',
    name: 'Old card',
    sessionCount: 3,
    validityDays: 30,
    priceMinor: 3000,
    currency: 'EUR',
    status: 'archived',
  };
  beforeEach(() => {
    mockListPassOffers.mockResolvedValue({
      items: [
        {
          id: 'o2',
          name: 'Five classes',
          sessionCount: 5,
          validityDays: 60,
          priceMinor: 7000,
          currency: 'EUR',
          status: 'published',
        },
        archivedOffer,
      ],
      page: { nextCursor: null },
    });
  });

  it('republishes an archived card with the switch and reloads', async () => {
    await renderOffers();
    await screen.findByText('Old card');
    mockListPassOffers.mockClear();
    await fireEvent.press(screen.getByLabelText('On sale: Old card'));
    await waitFor(() =>
      expect(mockUpdatePassOffer).toHaveBeenCalledWith('o3', { status: 'published' }),
    );
    await waitFor(() => expect(mockListPassOffers).toHaveBeenCalled());
  });

  it('deletes after confirmation and reloads', async () => {
    await renderOffers();
    await screen.findByText('Old card');
    await fireEvent.press(screen.getByLabelText('Delete Old card'));
    expect(screen.getByText('Delete the offer “Old card”?')).toBeTruthy();
    expect(mockDeletePassOffer).not.toHaveBeenCalled();
    mockListPassOffers.mockClear();
    await fireEvent.press(within(screen.getByTestId('confirm-destructive')).getByText('Delete'));
    await waitFor(() => expect(mockDeletePassOffer).toHaveBeenCalledWith('o3'));
    await waitFor(() => expect(mockListPassOffers).toHaveBeenCalled());
  });

  it('explains the 409 pass_offer_in_use refusal in both languages', async () => {
    mockDeletePassOffer.mockRejectedValue(
      new ApiError('Conflict', 409, { code: 'pass_offer_in_use' }),
    );
    await renderOffers();
    await screen.findByText('Old card');
    await fireEvent.press(screen.getByLabelText('Delete Old card'));
    await fireEvent.press(within(screen.getByTestId('confirm-destructive')).getByText('Delete'));
    expect(
      await screen.findByText('This pass has already been bought: archive it instead.'),
    ).toBeTruthy();
    await speak('fr');
    expect(i18n.t('admin.offers.deleteOfferInUse')).toBe(
      'Cette carte a déjà été achetée : archivez-la plutôt.',
    );
    expect(i18n.t('admin.offers.deleteVoucherInUse')).toBe(
      'Ce bon a déjà été utilisé : archivez-le plutôt.',
    );
  });
});

describe('voucher archive, delete, and locked', () => {
  it('shows archived vouchers with Reactivate, which sends active', async () => {
    await renderVouchers();
    expect(screen.getByLabelText('Reactivate STOPPED')).toBeTruthy();
    await fireEvent.press(screen.getByTestId('voucher-activate-v5'));
    await waitFor(() => expect(mockUpdateVoucher).toHaveBeenCalledWith('v5', { status: 'active' }));
  });

  it('keeps a locked voucher distinct and unlockable', async () => {
    mockListVouchers.mockResolvedValue({
      items: [voucher('v6', 'LOCKED1', { displayStatus: 'deactivated', status: 'locked' })],
      page: { nextCursor: null },
    });
    mockParams = { tab: 'vouchers' };
    await renderOffers();
    const badge = await screen.findByTestId('voucher-status-v6');
    expect(within(badge).getByText('Locked')).toBeTruthy();
    expect(screen.queryByTestId('voucher-deactivate-v6')).toBeNull();
    await fireEvent.press(screen.getByLabelText('Unlock LOCKED1'));
    await waitFor(() => expect(mockUnlockVoucher).toHaveBeenCalledWith('v6'));
  });

  it('deletes after confirmation', async () => {
    await renderVouchers();
    await fireEvent.press(screen.getByLabelText('Delete SPRING15'));
    expect(screen.getByText('Delete the voucher SPRING15?')).toBeTruthy();
    await fireEvent.press(within(screen.getByTestId('confirm-destructive')).getByText('Delete'));
    await waitFor(() => expect(mockDeleteVoucher).toHaveBeenCalledWith('v1'));
  });

  it('explains the 409 voucher_in_use refusal', async () => {
    mockDeleteVoucher.mockRejectedValue(new ApiError('Conflict', 409, { code: 'voucher_in_use' }));
    await renderVouchers();
    await fireEvent.press(screen.getByLabelText('Delete SPRING15'));
    await fireEvent.press(within(screen.getByTestId('confirm-destructive')).getByText('Delete'));
    expect(
      await screen.findByText('This voucher has already been used: archive it instead.'),
    ).toBeTruthy();
  });

  it('shows no delete or archive action to a professor', async () => {
    mockRoles = ['professor'];
    await renderOffers();
    await screen.findByTestId('voucher-code-v1');
    expect(screen.queryByTestId('voucher-delete-v1')).toBeNull();
    expect(screen.queryByLabelText('Delete SPRING15')).toBeNull();
    expect(screen.queryByTestId('voucher-activate-v5')).toBeNull();
  });
});

describe('pass offers', () => {
  it('describes each offer in plain words', async () => {
    await renderOffers();
    await screen.findByText('Ten classes');
    expect(text('pass-offer-o1')).toBe('10 classes · valid 90 days · €120.00');
  });

  it('keeps publish for drafts and archive with confirmation for published offers', async () => {
    await renderOffers();
    await screen.findByText('Ten classes');
    await fireEvent.press(screen.getByLabelText('Publish Ten classes'));
    await waitFor(() =>
      expect(mockUpdatePassOffer).toHaveBeenCalledWith('o1', { status: 'published' }),
    );
    await fireEvent.press(screen.getByLabelText('On sale: Five classes'));
    expect(screen.getByText('Archive the offer “Five classes”?')).toBeTruthy();
    expect(mockUpdatePassOffer).toHaveBeenCalledTimes(1);
    await fireEvent.press(within(screen.getByTestId('confirm-destructive')).getByText('Archive'));
    await waitFor(() =>
      expect(mockUpdatePassOffer).toHaveBeenCalledWith('o2', { status: 'archived' }),
    );
  });

  it('keeps the search and the status filter', async () => {
    await renderOffers();
    await screen.findByText('Ten classes');
    expect(screen.getByLabelText('Search offers by name')).toBeTruthy();
    mockListPassOffers.mockClear();
    await fireEvent.press(screen.getByLabelText('Draft'));
    await waitFor(() =>
      expect(mockListPassOffers).toHaveBeenCalledWith(expect.objectContaining({ status: 'draft' })),
    );
  });

  it('puts the New button before the list', async () => {
    await renderOffers();
    await screen.findByText('Ten classes');
    const json = JSON.stringify(screen.toJSON());
    expect(json.indexOf('new-pass-offer-button')).toBeLessThan(json.indexOf('pass-offer-o1'));
  });

  it('opens the pass offer form from the New button', async () => {
    await renderOffers();
    await screen.findByText('Ten classes');
    await fireEvent.press(screen.getByTestId('new-pass-offer-button'));
    expect(await screen.findByTestId('pass-offer-form')).toBeTruthy();
  });
});

describe('validity in the studio time zone', () => {
  const fr = () => i18n.getFixedT('fr');
  const en = () => i18n.getFixedT('en');

  it('sends the start of the day and the end of the day in the studio zone', () => {
    // Paris is UTC+1 in winter and UTC+2 in summer time (from 29 March 2026).
    expect(parseStartDate('2026-03-01', 'Europe/Paris')).toBe('2026-02-28T23:00:00.000Z');
    expect(parseEndOfDay('2026-03-31', 'Europe/Paris')).toBe('2026-03-31T21:59:59.000Z');
    expect(parseEndOfDay('2026-01-15', 'Europe/Paris')).toBe('2026-01-15T22:59:59.000Z');
    expect(parseStartDate('2026-03-01', 'America/Los_Angeles')).toBe('2026-03-01T08:00:00.000Z');
    expect(parseEndOfDay('2026-03-01', 'Pacific/Auckland')).toBe('2026-03-01T10:59:59.000Z');
    expect(parseStartDate('2026-02-30', 'Europe/Paris')).toBeNull();
    expect(parseEndOfDay('soon', 'Europe/Paris')).toBeNull();
  });

  it('shows the typed days back without a day shift, near midnight', () => {
    const from = parseStartDate('2026-03-01', 'Europe/Paris');
    const until = parseEndOfDay('2026-03-31', 'Europe/Paris');
    expect(describeValidity(from, until, en(), 'en', 'Europe/Paris')).toBe('from 1 to 31 March');
    expect(describeValidity(from, until, fr(), 'fr', 'Europe/Paris')).toBe('du 1 au 31 mars');
    // The same instants read in UTC would be 28 February and 31 March (a shifted start).
    expect(describeValidity(from, until, en(), 'en', 'UTC')).toBe('from 28 February to 31 March');
  });

  it('round-trips a day in a zone behind UTC', () => {
    const from = parseStartDate('2026-03-01', 'America/Los_Angeles');
    const until = parseEndOfDay('2026-03-05', 'America/Los_Angeles');
    expect(describeValidity(from, until, en(), 'en', 'America/Los_Angeles')).toBe(
      'from 1 to 5 March',
    );
  });

  it('shows a start at 00:30 studio time on its own day', async () => {
    mockListVouchers.mockResolvedValue({
      items: [
        voucher('v9', 'NIGHT', {
          validFrom: '2026-04-30T22:30:00.000Z',
          validUntil: '2026-05-31T21:59:59.000Z',
        }),
      ],
      page: { nextCursor: null },
    });
    mockParams = { tab: 'vouchers' };
    await renderOffers();
    await screen.findByTestId('voucher-code-v9');
    expect(text('voucher-validity-v9')).toBe('from 1 to 31 May');
  });
});

describe("editing a voucher's limits", () => {
  async function openLimits(id = 'v1') {
    await renderVouchers();
    await fireEvent.press(screen.getByTestId(`voucher-edit-limits-${id}`));
    await screen.findByTestId('voucher-limits-form');
  }

  it('offers the action to the owner on every voucher, named with the code', async () => {
    await renderVouchers();
    for (const id of ['v1', 'v2', 'v3', 'v4', 'v5']) {
      expect(screen.getByTestId(`voucher-edit-limits-${id}`)).toBeTruthy();
    }
    expect(screen.getByLabelText('Edit limits of SPRING15')).toBeTruthy();
  });

  it('saves both limits and reloads the list', async () => {
    await openLimits();
    expect(screen.getByLabelText('Total number of uses').props.value).toBe('50');
    expect(screen.getByLabelText('Uses per student').props.value).toBe('1');
    await fireEvent.changeText(screen.getByLabelText('Total number of uses'), '80');
    await fireEvent.changeText(screen.getByLabelText('Uses per student'), '2');
    const loads = mockListVouchers.mock.calls.length;
    await fireEvent.press(screen.getByTestId('voucher-limits-submit'));
    await waitFor(() => expect(mockUpdateVoucher).toHaveBeenCalledTimes(1));
    expect(mockUpdateVoucher).toHaveBeenCalledWith('v1', {
      redemptionLimit: 80,
      perStudentLimit: 2,
    });
    await waitFor(() => expect(screen.queryByTestId('voucher-limits-form')).toBeNull());
    await waitFor(() => expect(mockListVouchers.mock.calls.length).toBeGreaterThan(loads));
  });

  it('checks a field when it is left and does not save invalid limits', async () => {
    await openLimits();
    const total = screen.getByLabelText('Total number of uses');
    await fireEvent.changeText(total, '0');
    await fireEvent(total, 'blur');
    expect(await screen.findByText('Enter a whole number of at least 1.')).toBeTruthy();
    await fireEvent.changeText(total, '5');
    await fireEvent.changeText(screen.getByLabelText('Uses per student'), '9');
    await fireEvent.press(screen.getByTestId('voucher-limits-submit'));
    expect(
      await screen.findByText('Enter a whole number from 1 up to the total number of uses.'),
    ).toBeTruthy();
    expect(mockUpdateVoucher).not.toHaveBeenCalled();
  });

  it('closes without saving on cancel', async () => {
    await openLimits();
    await fireEvent.press(screen.getByText('Cancel'));
    await waitFor(() => expect(screen.queryByTestId('voucher-limits-form')).toBeNull());
    expect(mockUpdateVoucher).not.toHaveBeenCalled();
  });

  it('is not offered to a professor', async () => {
    mockRoles = ['professor'];
    await renderOffers();
    await screen.findByTestId('voucher-code-v1');
    expect(screen.queryByTestId('voucher-edit-limits-v1')).toBeNull();
  });
});
