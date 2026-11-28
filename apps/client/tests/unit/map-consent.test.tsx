import { afterEach, beforeAll, beforeEach, describe, expect, it, jest } from '@jest/globals';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import { Platform } from 'react-native';

// Feature 011 (T041, US5, FR-025/FR-026): on web the map loads only after the visitor agrees.
const mockOpenExternal = jest.fn<(url: string) => void>();
jest.mock('../../src/features/public-catalog/contact', () => ({
  openExternal: (url: string) => mockOpenExternal(url),
}));
const mockPush = jest.fn();
jest.mock('expo-router', () => ({
  router: { push: (href: string) => mockPush(href) },
}));

import { mapBbox, MapBlockView } from '../../src/features/public-catalog/map-block';
import { initI18n } from '../../src/i18n';
import {
  getMapsConsent,
  grantMapsConsent,
  loadMapsConsent,
  withdrawMapsConsent,
} from '../../src/preferences/maps-consent';
import type { KeyValueStorage } from '../../src/preferences/storage';

const block = {
  t: 'map' as const,
  lat: 48.8566,
  lon: 2.3522,
  zoom: 15,
  label: 'Studio Iris',
  address: '12 rue des Lilas, Paris',
};

function memoryStorage(initial: Record<string, string> = {}) {
  const data = new Map(Object.entries(initial));
  const storage: KeyValueStorage = {
    getItem: (key) => data.get(key) ?? null,
    setItem: (key, value) => void data.set(key, value),
  };
  return { storage, data };
}

function measure() {
  fireEvent(screen.getByTestId('map-box'), 'layout', {
    nativeEvent: { layout: { width: 600, height: 320 } },
  });
}

beforeAll(async () => {
  await initI18n('en');
});
beforeEach(() => {
  jest.useFakeTimers();
  Platform.OS = 'web';
  withdrawMapsConsent(memoryStorage().storage);
});
afterEach(() => {
  jest.useRealTimers();
  mockPush.mockReset();
  Platform.OS = 'web';
});

describe('mapBbox', () => {
  it('centres the box on the point with Web Mercator degrees per pixel', () => {
    // zoom 15: 360 / (256 * 2^15) = 0.000042915 degrees per pixel
    const dpp = 360 / (256 * 2 ** 15);
    const lonHalf = (600 * dpp) / 2;
    const latHalf = (320 * dpp * Math.cos((48.8566 * Math.PI) / 180)) / 2;
    expect(mapBbox(48.8566, 2.3522, 15, 600)).toBe(
      [2.3522 - lonHalf, 48.8566 - latHalf, 2.3522 + lonHalf, 48.8566 + latHalf]
        .map((n) => n.toFixed(6))
        .join(','),
    );
  });

  it('clamps to valid coordinates', () => {
    const [minLon, minLat, maxLon, maxLat] = mapBbox(89.9, 179.99, 10, 2000).split(',').map(Number);
    expect(minLon).toBeGreaterThanOrEqual(-180);
    expect(maxLon).toBeLessThanOrEqual(180);
    expect(minLat).toBeGreaterThanOrEqual(-90);
    expect(maxLat).toBeLessThanOrEqual(90);
  });
});

describe('maps consent store', () => {
  it('persists the grant and the withdrawal', async () => {
    const { storage, data } = memoryStorage();
    grantMapsConsent(storage);
    expect(getMapsConsent()).toBe(true);
    expect(data.get('iris.mapsConsent')).toBe('granted');
    withdrawMapsConsent(storage);
    expect(getMapsConsent()).toBe(false);
    expect(data.get('iris.mapsConsent')).not.toBe('granted');
  });

  it('loads a stored grant', async () => {
    expect(await loadMapsConsent(memoryStorage({ 'iris.mapsConsent': 'granted' }).storage)).toBe(
      true,
    );
  });
});

describe('MapBlockView with consent on web', () => {
  it('shows the placeholder and no iframe before consent', async () => {
    await render(<MapBlockView block={block} />);
    await act(async () => measure());
    expect(screen.queryByTestId('map-frame')).toBeNull();
    expect(screen.getByText(/sends your IP address/)).toBeTruthy();
    expect(screen.getByText('Load the map')).toBeTruthy();
    expect(screen.getByText('Skip the map')).toBeTruthy();
    await fireEvent.press(screen.getByText('Learn more about privacy'));
    expect(mockPush).toHaveBeenCalledWith('/legal/privacy#maps');
  });

  it('loads the iframe after the visitor agrees and keeps the box size', async () => {
    await render(<MapBlockView block={block} />);
    await act(async () => measure());
    await fireEvent.press(screen.getByText('Load the map'));
    expect(getMapsConsent()).toBe(true);
    const frame = screen.getByTestId('map-frame');
    expect(frame.props.src).toBe(
      'https://www.openstreetmap.org/export/embed.html?bbox=' +
        `${mapBbox(48.8566, 2.3522, 15, 600)}&layer=mapnik&marker=48.8566%2C2.3522`,
    );
    expect(frame.props.title).toBe('Map: Studio Iris');
    expect(frame.props.referrerPolicy).toBe('no-referrer');
    expect(frame.props.sandbox).toBe('allow-scripts allow-same-origin allow-popups');
    expect(screen.getByTestId('map-box').props.style).toEqual(
      expect.objectContaining({ height: 320 }),
    );
    expect(screen.queryByText('Load the map')).toBeNull();
  });

  it('covers the iframe with an interaction overlay until it is used', async () => {
    grantMapsConsent(memoryStorage().storage);
    await render(<MapBlockView block={block} />);
    await act(async () => measure());
    expect(screen.getByText('Skip the map')).toBeTruthy();
    await fireEvent.press(screen.getByRole('button', { name: 'Use the map' }));
    expect(screen.queryByRole('button', { name: 'Use the map' })).toBeNull();
  });

  it('does not render the iframe before the width is measured', async () => {
    grantMapsConsent(memoryStorage().storage);
    await render(<MapBlockView block={block} />);
    expect(screen.queryByTestId('map-frame')).toBeNull();
    expect(screen.getByTestId('map-box')).toBeTruthy();
  });

  it('shows an error when the iframe does not load within 10 seconds', async () => {
    grantMapsConsent(memoryStorage().storage);
    await render(<MapBlockView block={block} />);
    await act(async () => measure());
    await act(async () => void jest.advanceTimersByTime(9_999));
    expect(screen.queryByText('The map could not be loaded.')).toBeNull();
    await act(async () => void jest.advanceTimersByTime(1));
    expect(screen.getByText('The map could not be loaded.')).toBeTruthy();
    expect(screen.queryByTestId('map-frame')).toBeNull();
    expect(screen.getByText('12 rue des Lilas, Paris')).toBeTruthy();
    expect(screen.getByText('Open in OpenStreetMap')).toBeTruthy();
  });

  it('does not show an error when the iframe loads in time', async () => {
    grantMapsConsent(memoryStorage().storage);
    await render(<MapBlockView block={block} />);
    await act(async () => measure());
    await fireEvent(screen.getByTestId('map-frame'), 'load');
    await act(async () => void jest.advanceTimersByTime(20_000));
    expect(screen.queryByText('The map could not be loaded.')).toBeNull();
    expect(screen.getByTestId('map-frame')).toBeTruthy();
  });

  it('returns to the placeholder when consent is withdrawn', async () => {
    grantMapsConsent(memoryStorage().storage);
    await render(<MapBlockView block={block} />);
    await act(async () => measure());
    expect(screen.getByTestId('map-frame')).toBeTruthy();
    await act(async () => withdrawMapsConsent(memoryStorage().storage));
    expect(screen.queryByTestId('map-frame')).toBeNull();
    expect(screen.getByText('Load the map')).toBeTruthy();
  });

  it('renders no iframe on Android even with consent', async () => {
    Platform.OS = 'android';
    grantMapsConsent(memoryStorage().storage);
    await render(<MapBlockView block={block} />);
    expect(screen.queryByTestId('map-frame')).toBeNull();
    expect(screen.queryByTestId('map-box')).toBeNull();
    expect(screen.queryByText('Load the map')).toBeNull();
  });
});
