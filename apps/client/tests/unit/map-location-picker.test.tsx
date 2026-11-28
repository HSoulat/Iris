import { afterEach, beforeAll, beforeEach, describe, expect, it, jest } from '@jest/globals';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { Platform } from 'react-native';

// Leaflet is replaced at the boundary of the loader module (Jest cannot run dynamic imports).
// Feature 011 (T055, US4, FR-034): the location map of the map dialog. Leaflet is replaced at
// the module boundary by a fake that records the handlers, so the tests can fire click,
// dragend and zoomend; the dialog and the picker are real.
type Handler = (event?: unknown) => void;
const mockState = {
  loaded: 0,
  handlers: {} as Record<string, Handler>,
  pinHandlers: {} as Record<string, Handler>,
  map: {
    on: jest.fn((name: string, fn: Handler) => {
      mockState.handlers[name] = fn;
    }),
    setView: jest.fn(),
    setZoom: jest.fn(),
    getZoom: jest.fn(() => 16),
    getCenter: jest.fn(() => ({ lat: 45.123456789, lng: 4.987654321 })),
    remove: jest.fn(),
  },
  pin: {
    on: jest.fn((name: string, fn: Handler) => {
      mockState.pinHandlers[name] = fn;
    }),
    addTo: jest.fn(),
    setLatLng: jest.fn(),
    getLatLng: jest.fn(() => ({ lat: 0, lng: 0 })),
  },
  tileOptions: undefined as Record<string, unknown> | undefined,
  tileUrl: '',
  mapOptions: undefined as Record<string, unknown> | undefined,
  markerOptions: undefined as Record<string, unknown> | undefined,
};

jest.mock('../../src/features/rich-text/leaflet-loader', () => {
  const loadLeaflet = async () => {
    mockState.loaded += 1;
    return library;
  };
  const tile = { addTo: jest.fn() };
  const library = {
    map: (_el: unknown, options: Record<string, unknown>) => {
      mockState.mapOptions = options;
      return mockState.map;
    },
    tileLayer: (url: string, options: Record<string, unknown>) => {
      mockState.tileUrl = url;
      mockState.tileOptions = options;
      return tile;
    },
    marker: (_at: unknown, options: Record<string, unknown>) => {
      mockState.markerOptions = options;
      return mockState.pin;
    },
    divIcon: (options: unknown) => options,
  };
  return { loadLeaflet };
});

const mockGeocode = jest.fn<(q: string, lang: string) => Promise<unknown>>();
jest.mock('../../src/features/teacher/api', () => ({
  adminClient: () => ({ geocodeAddress: mockGeocode }),
}));
jest.mock('expo-router', () => ({ router: { push: jest.fn() } }));

import { MapDialog } from '../../src/features/rich-text/map-dialog';
import { initI18n } from '../../src/i18n';

const block = { t: 'map' as const, lat: 48.8566, lon: 2.3522, zoom: 15, label: '', address: '' };

async function openMap(initial: typeof block | null = block) {
  const onApply = jest.fn();
  await render(<MapDialog initial={initial} lang="en" onApply={onApply} onCancel={() => {}} />);
  await fireEvent.press(screen.getByText('Open the map'));
  await waitFor(() => expect(mockState.map.on).toHaveBeenCalled());
  return onApply;
}

beforeAll(async () => {
  await initI18n('en');
});
beforeEach(() => {
  Platform.OS = 'web';
  mockState.handlers = {};
  mockState.pinHandlers = {};
  mockState.map.on.mockClear();
  mockState.map.setView.mockClear();
  mockState.map.setZoom.mockClear();
  mockState.map.remove.mockClear();
  mockState.pin.setLatLng.mockClear();
  mockState.pin.getLatLng.mockReturnValue({ lat: 0, lng: 0 });
  mockState.map.getZoom.mockReturnValue(16);
  mockGeocode.mockReset();
});
afterEach(() => {
  Platform.OS = 'web';
});

describe('MapLocationPicker', () => {
  it('shows the notice and the open button, and does not load Leaflet before the click', async () => {
    const loadedBefore = mockState.loaded;
    await render(<MapDialog initial={block} lang="en" onApply={() => {}} onCancel={() => {}} />);
    expect(
      screen.getByText('Opening the map loads map images from OpenStreetMap.'),
    ).toBeTruthy();
    expect(screen.getByText('Open the map')).toBeTruthy();
    expect(mockState.loaded).toBe(loadedBefore);
    expect(mockState.map.on).not.toHaveBeenCalled();
  });

  it('creates an OSM map within the supported zoom range, with attribution', async () => {
    await openMap();
    expect(mockState.tileUrl).toBe('https://tile.openstreetmap.org/{z}/{x}/{y}.png');
    expect(mockState.tileOptions).toMatchObject({ minZoom: 10, maxZoom: 19 });
    expect(String(mockState.tileOptions?.attribution)).toContain('OpenStreetMap contributors');
    expect(String(mockState.tileOptions?.attribution)).toContain(
      'https://www.openstreetmap.org/copyright',
    );
    expect(mockState.markerOptions).toMatchObject({ draggable: true });
  });

  it('writes the coordinates (6 decimals) on a map click', async () => {
    await openMap();
    await act(async () => mockState.handlers.click({ latlng: { lat: 48.85661234567, lng: 2.35229999 } }));
    expect(screen.getByTestId('map-latitude').props.value).toBe('48.856612');
    expect(screen.getByTestId('map-longitude').props.value).toBe('2.3523');
    expect(mockState.pin.setLatLng).toHaveBeenCalled();
  });

  it('writes the coordinates at the end of a pin drag', async () => {
    await openMap();
    mockState.pin.getLatLng.mockReturnValue({ lat: 43.2965432109, lng: 5.3698765432 });
    await act(async () => mockState.pinHandlers.dragend());
    expect(screen.getByTestId('map-latitude').props.value).toBe('43.296543');
    expect(screen.getByTestId('map-longitude').props.value).toBe('5.369877');
  });

  it('writes the zoom on zoomend', async () => {
    await openMap();
    mockState.map.getZoom.mockReturnValue(12);
    await act(async () => mockState.handlers.zoomend());
    expect(screen.getByTestId('map-zoom-value').props.children).toBe(12);
  });

  it('moves the pin when the fields are edited', async () => {
    await openMap();
    mockState.pin.setLatLng.mockClear();
    await fireEvent.changeText(screen.getByTestId('map-latitude'), '44.5');
    await waitFor(() => expect(mockState.pin.setLatLng).toHaveBeenCalledWith([44.5, 2.3522]));
    expect(mockState.map.setView).toHaveBeenCalled();
  });

  it('moves the pin when a search result is chosen', async () => {
    mockGeocode.mockResolvedValue({ items: [{ lat: 45.75, lon: 4.85, label: 'Lyon' }] });
    await openMap();
    mockState.pin.setLatLng.mockClear();
    await fireEvent.changeText(screen.getByTestId('map-query'), 'Lyon');
    await fireEvent.press(screen.getByTestId('map-search'));
    await fireEvent.press(await screen.findByTestId('map-result-0'));
    await waitFor(() => expect(mockState.pin.setLatLng).toHaveBeenCalledWith([45.75, 4.85]));
  });

  it('puts the pin at the map centre from the button', async () => {
    await openMap();
    await fireEvent.press(screen.getByText('Put the pin at the map centre'));
    expect(screen.getByTestId('map-latitude').props.value).toBe('45.123457');
    expect(screen.getByTestId('map-longitude').props.value).toBe('4.987654');
  });

  it('still refuses coordinates outside the ranges', async () => {
    const onApply = await openMap();
    await act(async () => mockState.handlers.click({ latlng: { lat: 91.5, lng: 2 } }));
    await fireEvent.press(screen.getByTestId('map-apply'));
    expect(onApply).not.toHaveBeenCalled();
    expect(screen.getByTestId('map-invalid')).toBeTruthy();
  });

  it('removes the map when the dialog closes', async () => {
    await openMap();
    await screen.unmount();
    expect(mockState.map.remove).toHaveBeenCalled();
  });

  it('is absent on Android', async () => {
    Platform.OS = 'android';
    await render(<MapDialog initial={block} lang="en" onApply={() => {}} onCancel={() => {}} />);
    expect(screen.queryByText('Open the map')).toBeNull();
    expect(screen.queryByText('Opening the map loads map images from OpenStreetMap.')).toBeNull();
  });
});
