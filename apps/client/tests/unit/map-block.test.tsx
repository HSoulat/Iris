import { afterEach, beforeAll, describe, expect, it, jest } from '@jest/globals';
import { fireEvent, render, screen } from '@testing-library/react-native';
import { Platform } from 'react-native';

// Feature 011 (T037, US4): the public map block without the web embed (consent is US5).
const mockOpenExternal = jest.fn<(url: string) => void>();
jest.mock('../../src/features/public-catalog/contact', () => ({
  openExternal: (url: string) => mockOpenExternal(url),
}));

jest.mock('expo-router', () => ({ router: { push: jest.fn() } }));

import { MapBlockView } from '../../src/features/public-catalog/map-block';
import { initI18n } from '../../src/i18n';

const block = {
  t: 'map' as const,
  lat: 48.8566,
  lon: 2.3522,
  zoom: 15,
  label: 'Studio Iris',
  address: '12 rue des Lilas, Paris',
};
const osm = 'https://www.openstreetmap.org/?mlat=48.8566&mlon=2.3522#map=15/48.8566/2.3522';

beforeAll(async () => {
  await initI18n('en');
});
afterEach(() => {
  mockOpenExternal.mockReset();
  Platform.OS = 'web';
});

describe('MapBlockView', () => {
  it('shows the label, the address and the attribution', async () => {
    await render(<MapBlockView block={block} />);
    expect(screen.getByRole('heading', { name: 'Studio Iris' })).toBeTruthy();
    expect(screen.getByText('12 rue des Lilas, Paris')).toBeTruthy();
    expect(screen.getByText('© OpenStreetMap contributors')).toBeTruthy();
  });

  it('opens the OpenStreetMap link', async () => {
    Platform.OS = 'web';
    await render(<MapBlockView block={block} />);
    await fireEvent.press(screen.getByText('Open in OpenStreetMap'));
    expect(mockOpenExternal).toHaveBeenCalledWith(osm);
    expect(screen.queryByText('Open in maps')).toBeNull();
  });

  it('omits the heading when the label is empty', async () => {
    await render(<MapBlockView block={{ ...block, label: '' }} />);
    expect(screen.queryByRole('heading')).toBeNull();
    expect(screen.getByText('12 rue des Lilas, Paris')).toBeTruthy();
  });

  it('offers a geo: link on Android next to the OpenStreetMap fallback', async () => {
    Platform.OS = 'android';
    await render(<MapBlockView block={block} />);
    await fireEvent.press(screen.getByText('Open in maps'));
    expect(mockOpenExternal).toHaveBeenCalledWith(
      `geo:48.8566,2.3522?q=48.8566,2.3522(${encodeURIComponent('Studio Iris')})`,
    );
    await fireEvent.press(screen.getByText('Open in OpenStreetMap'));
    expect(mockOpenExternal).toHaveBeenLastCalledWith(osm);
  });
});
