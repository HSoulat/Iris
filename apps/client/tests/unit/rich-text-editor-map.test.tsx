import { beforeAll, beforeEach, describe, expect, it, jest } from '@jest/globals';
import { PortalHost } from '@rn-primitives/portal';
import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { useState } from 'react';
import { ApiError } from '@iris/api-client';

// Feature 011 (T038, US4): the map toolbar button, the map dialog and the French/English sync.
// The geocoder client is a fake; the converter, commands and editor are real.
const mockGeocode = jest.fn<(q: string, lang: string) => Promise<unknown>>();

jest.mock('../../src/features/teacher/api', () => ({
  adminClient: () => ({ geocodeAddress: mockGeocode }),
}));
jest.mock('../../src/i18n/content-languages', () => ({ useContentLanguages: () => ['fr', 'en'] }));
jest.mock('../../src/ui/page-header', () => ({ useIsWide: () => true }));
jest.mock('../../src/features/admin/form', () => ({ useUnsavedChangesGuard: () => undefined }));
jest.mock('../../src/features/public-catalog/studio-context', () => ({
  usePublicStudio: () => ({ timeZone: 'Europe/Paris', currency: 'EUR' }),
}));
jest.mock('expo-clipboard', () => ({ setStringAsync: async () => true }));

jest.mock('expo-router', () => ({ router: { push: jest.fn() } }));

import { RichTextEditor, type RichTextValue } from '../../src/features/rich-text/editor';
import { searchProblem } from '../../src/features/rich-text/map-dialog';
import {
  insertedMapRank,
  mapAtOffset,
  removeMap,
  replaceMap,
  syncMapLocation,
} from '../../src/features/rich-text/map-commands';
import { makeMapBlock } from '../../src/features/rich-text/convert';
import { initI18n } from '../../src/i18n';

beforeAll(async () => {
  await initI18n('fr');
});
beforeEach(() => mockGeocode.mockReset());

let last: RichTextValue = { fr: '', en: '' };
function Harness({ initial, allowMap = true }: { initial: RichTextValue; allowMap?: boolean }) {
  const [value, setValue] = useState(initial);
  last = value;
  return (
    <>
      <RichTextEditor
        value={value}
        onChange={(next) => {
          last = next;
          setValue(next);
        }}
        allowMap={allowMap}
      />
      <PortalHost />
    </>
  );
}
const area = (lang: 'fr' | 'en') => screen.getByTestId(`body-${lang}`);
const type = (id: string, text: string) => fireEvent.changeText(screen.getByTestId(id), text);

const FR_MAP = '::map{lat=1 lon=2 zoom=12 label="Studio" address="Rue A"}';
const EN_MAP = '::map{lat=9 lon=8 zoom=11 label="Studio EN" address="Street A"}';

describe('map commands', () => {
  it('finds the map under the caret and its rank', () => {
    const text = `${FR_MAP}\n\ntext\n\n${EN_MAP}`;
    expect(mapAtOffset(text, 5)?.n).toBe(0);
    expect(mapAtOffset(text, text.length)?.n).toBe(1);
    expect(mapAtOffset(text, FR_MAP.length + 3)).toBeNull();
  });

  it('ranks an inserted map', () => {
    const before = `${FR_MAP}\n\ntext`;
    expect(insertedMapRank(before, `${FR_MAP}\n\ntext\n\n${EN_MAP}`)).toBe(1);
    expect(insertedMapRank(before, `${EN_MAP}\n\n${before}`)).toBe(0);
  });

  it('replaces and removes the n-th map', () => {
    const text = `a\n\n${FR_MAP}\n\nb\n\n${EN_MAP}`;
    const block = makeMapBlock({ lat: '3', lon: '4', zoom: '13' })!;
    expect(replaceMap(text, 1, block)).toContain('::map{lat=3 lon=4 zoom=13}');
    expect(removeMap(text, 0)).toBe(`a\n\nb\n\n${EN_MAP}`);
    expect(removeMap(FR_MAP, 0)).toBe('');
  });

  it('syncs location and zoom but keeps label and address, or adds an empty one', () => {
    const block = makeMapBlock({ lat: '5', lon: '6', zoom: '14', label: 'x' })!;
    expect(syncMapLocation(EN_MAP, 0, block)).toBe(
      '::map{lat=5 lon=6 zoom=14 label="Studio EN" address="Street A"}',
    );
    expect(syncMapLocation('Hello', 0, block)).toBe('Hello\n\n::map{lat=5 lon=6 zoom=14}');
  });
});

describe('searchProblem', () => {
  it('tells a rate limit from any other failure', () => {
    expect(searchProblem(new ApiError('x', 429, { code: 'geocode.rate_limited' } as never))).toBe(
      'geocode_rate_limited',
    );
    expect(searchProblem(new Error('boom'))).toBe('geocode_unavailable');
  });
});

describe('Map button and dialog', () => {
  it('shows the button only when maps are allowed', async () => {
    await render(<Harness initial={{ fr: '', en: '' }} allowMap={false} />);
    expect(screen.queryByTestId('toolbar-map')).toBeNull();
  });

  it('inserts a map from typed coordinates and adds an empty one to the other body', async () => {
    await render(<Harness initial={{ fr: '<p>Bonjour</p>', en: '<p>Hello</p>' }} />);
    await fireEvent.press(screen.getByTestId('toolbar-map'));
    await type('map-latitude', '48.85661');
    await type('map-longitude', '2,35222');
    await type('map-label', 'Studio');
    await fireEvent.press(screen.getByTestId('map-zoom-in'));
    await fireEvent.press(screen.getByTestId('map-apply'));
    expect(area('fr').props.value).toContain(
      '::map{lat=48.85661 lon=2.35222 zoom=17 label="Studio"}',
    );
    expect(area('en').props.value).toContain('::map{lat=48.85661 lon=2.35222 zoom=17}');
    expect(last.fr).toContain('data-iris-map');
    expect(last.en).toContain('data-lat="48.85661"');
    expect(screen.queryByTestId('map-dialog')).toBeNull();
  });

  it('refuses invalid coordinates', async () => {
    await render(<Harness initial={{ fr: '', en: '' }} />);
    await fireEvent.press(screen.getByTestId('toolbar-map'));
    await type('map-latitude', '95');
    await type('map-longitude', '2');
    await fireEvent.press(screen.getByTestId('map-apply'));
    expect(screen.getByTestId('map-invalid')).toBeTruthy();
    expect(area('fr').props.value).toBe('');
  });

  it('searches on demand only and picks a result', async () => {
    mockGeocode.mockResolvedValue({ items: [{ label: '12 rue de la Paix', lat: 48.8, lon: 2.3 }] });
    await render(<Harness initial={{ fr: '', en: '' }} />);
    await fireEvent.press(screen.getByTestId('toolbar-map'));
    await type('map-query', '12 rue de la Paix');
    expect(mockGeocode).not.toHaveBeenCalled();
    await fireEvent.press(screen.getByTestId('map-search'));
    await waitFor(() => expect(screen.getByTestId('map-result-0')).toBeTruthy());
    expect(mockGeocode).toHaveBeenCalledWith('12 rue de la Paix', 'fr');
    await fireEvent.press(screen.getByTestId('map-result-0'));
    expect(screen.getByTestId('map-latitude').props.value).toBe('48.8');
    expect(screen.getByTestId('map-address').props.value).toBe('12 rue de la Paix');
  });

  it('says so when nothing is found, and shows a failure', async () => {
    mockGeocode.mockResolvedValueOnce({ items: [] });
    await render(<Harness initial={{ fr: '', en: '' }} />);
    await fireEvent.press(screen.getByTestId('toolbar-map'));
    await type('map-query', 'nowhere');
    await fireEvent.press(screen.getByTestId('map-search'));
    await waitFor(() => expect(screen.getByTestId('map-no-result')).toBeTruthy());
    mockGeocode.mockRejectedValueOnce(new Error('down'));
    await fireEvent.press(screen.getByTestId('map-search'));
    await waitFor(() => expect(screen.getByTestId('map-search-error')).toBeTruthy());
  });

  it('reopens an existing map, syncs the other body and removes both', async () => {
    const initial = {
      fr: '<div data-iris-map="" data-lat="1" data-lon="2" data-zoom="12" data-label="A"></div>',
      en: '<div data-iris-map="" data-lat="9" data-lon="8" data-zoom="11" data-label="B"></div>',
    };
    await render(<Harness initial={initial} />);
    await fireEvent(area('fr'), 'selectionChange', {
      nativeEvent: { selection: { start: 3, end: 3 } },
    });
    await fireEvent.press(screen.getByTestId('toolbar-map'));
    expect(screen.getByTestId('map-latitude').props.value).toBe('1');
    await type('map-latitude', '7');
    await fireEvent.press(screen.getByTestId('map-apply'));
    expect(area('fr').props.value).toBe('::map{lat=7 lon=2 zoom=12 label="A"}');
    expect(area('en').props.value).toBe('::map{lat=7 lon=2 zoom=12 label="B"}');

    await fireEvent(area('fr'), 'selectionChange', {
      nativeEvent: { selection: { start: 3, end: 3 } },
    });
    await fireEvent.press(screen.getByTestId('toolbar-map'));
    await fireEvent.press(screen.getByTestId('map-remove'));
    expect(area('fr').props.value).toBe('');
    expect(area('en').props.value).toBe('');
  });
});
