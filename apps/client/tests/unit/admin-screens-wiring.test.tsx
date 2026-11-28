import { beforeAll, beforeEach, describe, expect, it, jest } from '@jest/globals';
import { PortalHost } from '@rn-primitives/portal';
import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';

// Feature 002 (T110): the admin content, offers and settings screens use the shared form,
// confirmation, and paging pieces.
type Call = Record<string, unknown>;
const mockListPages = jest.fn<(query: Call) => Promise<unknown>>();
const mockListNews = jest.fn<(query: Call) => Promise<unknown>>();
const mockListOffers = jest.fn<(query: Call) => Promise<unknown>>();
const mockListVouchers = jest.fn<(query: Call) => Promise<unknown>>();
const mockUpdateOffer = jest.fn<(id: string, changes: Call) => Promise<unknown>>();
const mockUpdateStudio = jest.fn<(changes: Call) => Promise<unknown>>();

const STUDIO = {
  name: 'Iris',
  description: 'Yoga',
  timezone: 'Europe/Paris',
  currency: 'EUR',
  location: { address: '1 rue', postalCode: '75000', city: 'Paris' },
};
const OFFER = {
  id: 'offer-1',
  name: 'Ten classes',
  sessionCount: 10,
  validityDays: 90,
  priceMinor: 12000,
  currency: 'EUR',
  status: 'published',
};

jest.mock('../../src/features/teacher/api', () => {
  const client = {
    listPages: (query: Call) => mockListPages(query),
    listNews: (query: Call) => mockListNews(query),
    listAdminPassOffers: (query: Call) => mockListOffers(query),
    listVouchers: (query: Call) => mockListVouchers(query),
    getOfferStatus: async () => ({
      passOffers: [{ offerId: 'offer-12345678', status: 'published', redemptionCount: 3 }],
      vouchers: [],
    }),
    updatePassOffer: (id: string, changes: Call) => mockUpdateOffer(id, changes),
    getAdminStudio: async () => STUDIO,
    updateStudio: (changes: Call) => mockUpdateStudio(changes),
  };
  const React = jest.requireActual<typeof import('react')>('react');
  return {
    teacherClient: () => client,
    runTeacherCommand: async (command: (c: typeof client) => Promise<unknown>) => command(client),
    useTeacherResource: (load: (c: typeof client, signal: AbortSignal) => Promise<unknown>) => {
      const [state, setState] = React.useState<unknown>({ status: 'loading' });
      React.useEffect(() => {
        load(client, new AbortController().signal).then(
          (data) => setState({ status: 'success', data }),
          (error: Error) => setState({ status: 'error', message: error.message, error }),
        );
      }, [load]);
      return { state, reload: () => undefined };
    },
  };
});
let mockRoles: string[] = ['owner'];
jest.mock('../../src/features/auth/current-user', () => ({
  useSession: () => ({ status: 'signed-in', user: { id: 'u1', roles: mockRoles } }),
}));
jest.mock('expo-router', () => ({
  useNavigation: () => null,
  useLocalSearchParams: () => ({}),
  router: {},
  Link: () => null,
}));
jest.mock('../../src/ui/page-header', () => ({
  ...jest.requireActual<object>('../../src/ui/page-header'),
  useIsWide: () => true,
}));
jest.mock('../../src/features/planning/locations-section', () => ({
  LocationsSection: () => null,
}));
jest.mock('../../src/features/finance/vat-section', () => ({ VatSection: () => null }));

import OffersScreen from '../../app/(admin)/admin/offers/index';
import StudioSettingsScreen from '../../app/(admin)/admin/settings/index';
import TeacherContentScreen from '../../app/(admin)/admin/content/index';
import { adminDrafts } from '../../src/features/admin/form';
import { initI18n } from '../../src/i18n';
import { setLanguage } from '../../src/preferences/language';
import type { KeyValueStorage } from '../../src/preferences/storage';

const memory: KeyValueStorage = { getItem: () => null, setItem: () => undefined };
const empty = { items: [], page: { nextCursor: null } };

beforeAll(async () => {
  await initI18n('fr');
  setLanguage('en', memory);
});

beforeEach(() => {
  jest.spyOn(console, 'warn').mockImplementation(() => undefined);
  for (const mock of [mockListPages, mockListNews, mockListOffers, mockListVouchers]) {
    mock.mockReset().mockResolvedValue(empty);
  }
  mockUpdateOffer.mockReset().mockResolvedValue({});
  mockUpdateStudio.mockReset().mockResolvedValue(STUDIO);
  adminDrafts.clear('/admin/settings');
  mockRoles = ['owner'];
});

describe('Content screen', () => {
  it('asks the server for pages of 50 and sends the search and status filter', async () => {
    await render(<TeacherContentScreen />);
    await waitFor(() => expect(mockListPages).toHaveBeenCalled());
    expect(mockListPages).toHaveBeenLastCalledWith(
      expect.objectContaining({ limit: 50, cursor: undefined }),
    );
    expect(mockListNews).toHaveBeenLastCalledWith(expect.objectContaining({ limit: 50 }));

    await fireEvent.press(screen.getByLabelText('Published'));
    await waitFor(() =>
      expect(mockListPages).toHaveBeenLastCalledWith(
        expect.objectContaining({ status: 'published', limit: 50 }),
      ),
    );
    await fireEvent.changeText(screen.getByLabelText('Search by title'), 'yoga');
    await waitFor(() =>
      expect(mockListNews).toHaveBeenLastCalledWith(
        expect.objectContaining({ q: 'yoga', status: 'published' }),
      ),
    );
  });
});

describe('Offers screen', () => {
  it('asks before archiving an offer and says what happens', async () => {
    mockListOffers.mockResolvedValue({ items: [OFFER], page: { nextCursor: null } });
    await render(
      <>
        <OffersScreen />
        <PortalHost />
      </>,
    );
    await waitFor(() => expect(screen.getByText('Ten classes')).toBeTruthy());
    await fireEvent.press(screen.getByTestId('pass-offer-onsale-offer-1'));
    expect(screen.getByText('The offer is no longer sold to students.')).toBeTruthy();
    expect(mockUpdateOffer).not.toHaveBeenCalled();
    await fireEvent.press(screen.getByText('Archive'));
    await waitFor(() =>
      expect(mockUpdateOffer).toHaveBeenCalledWith('offer-1', { status: 'archived' }),
    );
  });

  it('shows a professor the offers read-only: no controls and no management request', async () => {
    mockRoles = ['professor'];
    await render(<OffersScreen />);
    await waitFor(() => expect(screen.getByTestId('offer-status')).toBeTruthy());
    expect(
      screen.getByText('Offers are managed by the studio owner. Current status:'),
    ).toBeTruthy();
    expect(screen.getByText('Pass offer offer-12: Published · 3 sold')).toBeTruthy();
    expect(screen.queryByText('Create offer')).toBeNull();
    expect(screen.queryByText('Create voucher')).toBeNull();
    expect(screen.queryByText('Archive')).toBeNull();
    expect(screen.queryByText('Publish')).toBeNull();
    // The professor lists vouchers read-only (FR-041) but never reaches the offer management list.
    expect(mockListOffers).not.toHaveBeenCalled();
    expect(screen.queryByText('New voucher')).toBeNull();
    expect(screen.queryByText('New pass offer')).toBeNull();
  });

  it('validates the new offer on blur', async () => {
    await render(<OffersScreen />);
    await fireEvent.press(await screen.findByText('New pass offer'));
    await waitFor(() => expect(screen.getByLabelText('Price')).toBeTruthy());
    await fireEvent(screen.getByLabelText('Price'), 'blur');
    expect(screen.getByText('Enter a price such as 120 or 120.50.')).toBeTruthy();
  });
});

describe('Studio settings screen', () => {
  it('blocks a save with an invalid time zone and shows the error by the field', async () => {
    await render(<StudioSettingsScreen />);
    await waitFor(() => expect(screen.getByLabelText('Studio name')).toBeTruthy());
    await fireEvent.changeText(screen.getByLabelText(/^Time zone/), 'Nowhere/City');
    await fireEvent.press(screen.getByText('Save changes'));
    expect(screen.getByText('Enter a valid time zone, for example Europe/Paris.')).toBeTruthy();
    expect(mockUpdateStudio).not.toHaveBeenCalled();
  });

  it('sends only the changed fields and keeps a draft until then', async () => {
    await render(<StudioSettingsScreen />);
    await waitFor(() => expect(screen.getByLabelText('Studio name')).toBeTruthy());
    await fireEvent.changeText(screen.getByLabelText('Studio name'), 'Iris Yoga');
    expect(adminDrafts.read('/admin/settings')).toEqual(
      expect.objectContaining({ name: 'Iris Yoga' }),
    );
    await fireEvent.press(screen.getByText('Save changes'));
    await waitFor(() => expect(mockUpdateStudio).toHaveBeenCalledWith({ name: 'Iris Yoga' }));
    await waitFor(() => expect(adminDrafts.read('/admin/settings')).toBeNull());
  });
});
