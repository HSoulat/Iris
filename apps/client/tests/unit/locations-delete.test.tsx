import { beforeAll, beforeEach, describe, expect, it, jest } from '@jest/globals';
import { PortalHost } from '@rn-primitives/portal';
import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { ApiError } from '@iris/api-client';

import { LocationsSection } from '../../src/features/planning/locations-section';
import { initI18n } from '../../src/i18n';
import { setLanguage } from '../../src/preferences/language';
import type { KeyValueStorage } from '../../src/preferences/storage';

// Feature 007 (US8, T114, FR-060/FR-061): deleting a location from Studio settings.
const mockList = jest.fn<(...args: unknown[]) => Promise<unknown>>();
const mockDelete = jest.fn<(...args: unknown[]) => Promise<unknown>>();
const mockUpdate = jest.fn<(...args: unknown[]) => Promise<unknown>>();
jest.mock('../../src/features/teacher/api', () => ({
  teacherClient: () => ({
    listAdminLocations: (...args: unknown[]) => mockList(...args),
    deleteLocation: (...args: unknown[]) => mockDelete(...args),
    updateLocation: (...args: unknown[]) => mockUpdate(...args),
  }),
}));

const memory: KeyValueStorage = { getItem: () => null, setItem: () => undefined };
const rooms = [
  { id: 'l1', name: 'Salle 1', status: 'active', position: 1 },
  { id: 'l2', name: 'Salle test', status: 'active', position: 2 },
];

beforeAll(async () => {
  await initI18n('fr');
  setLanguage('en', memory);
});

beforeEach(() => {
  jest.clearAllMocks();
  mockList.mockResolvedValue({ items: rooms });
  mockDelete.mockResolvedValue(undefined);
  mockUpdate.mockResolvedValue(rooms[1]);
});

async function renderSection() {
  await render(
    <>
      <LocationsSection />
      <PortalHost />
    </>,
  );
  await screen.findByText('Salle test');
}

describe('Location list structure', () => {
  it('keeps the Add button out of the list', async () => {
    await renderSection();
    let node = screen.getByText('Add a location').parent;
    while (node) {
      expect(node.props.role).not.toBe('list');
      node = node.parent;
    }
  });
});

describe('Location deletion', () => {
  it('offers a Delete action on every row', async () => {
    await renderSection();
    expect(screen.getByLabelText('Delete Salle 1')).toBeTruthy();
    expect(screen.getByLabelText('Delete Salle test')).toBeTruthy();
  });

  it('asks for confirmation, deletes, and refreshes the list', async () => {
    await renderSection();
    await fireEvent.press(screen.getByLabelText('Delete Salle test'));
    expect(screen.getByTestId('confirm-destructive')).toBeTruthy();
    expect(mockDelete).not.toHaveBeenCalled();
    await fireEvent.press(screen.getByText('Delete location'));
    await waitFor(() => expect(mockDelete).toHaveBeenCalledWith('l2'));
    await waitFor(() => expect(mockList).toHaveBeenCalledTimes(2));
  });

  it('does nothing when the confirmation is cancelled', async () => {
    await renderSection();
    await fireEvent.press(screen.getByLabelText('Delete Salle test'));
    await fireEvent.press(screen.getByText('Cancel'));
    expect(mockDelete).not.toHaveBeenCalled();
  });

  it('refuses a location in use with its counts and offers Deactivate instead', async () => {
    mockDelete.mockRejectedValue(
      new ApiError('in use', 409, { code: 'location_in_use', classCount: 3, seriesCount: 1 }),
    );
    await renderSection();
    await fireEvent.press(screen.getByLabelText('Delete Salle test'));
    await fireEvent.press(screen.getByText('Delete location'));
    expect(await screen.findByText('Used by 3 classes and 1 series')).toBeTruthy();
    await fireEvent.press(screen.getByText('Deactivate instead'));
    await waitFor(() => expect(mockUpdate).toHaveBeenCalledWith('l2', { status: 'inactive' }));
    await waitFor(() => expect(mockList).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.queryByText('Deactivate instead')).toBeNull());
  });

  it('asks for a fresh multi-factor sign-in on a 403', async () => {
    mockDelete.mockRejectedValue(new ApiError('forbidden', 403));
    await renderSection();
    await fireEvent.press(screen.getByLabelText('Delete Salle test'));
    await fireEvent.press(screen.getByText('Delete location'));
    expect(await screen.findByText(/sign in again with two-factor/)).toBeTruthy();
  });
});
