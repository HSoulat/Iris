/**
 * Map panel of the rich-text editor (feature 011, FR-021/FR-022, ui-contract § Map block:
 * editor). Finds a place by address (only when "Search" is pressed, never while typing: the
 * geocoder's policy forbids autocomplete), or takes latitude and longitude typed by hand, sets
 * the zoom with steppers, and edits the label and address text of the language being written.
 * Like the image panel it renders inline above the text and takes focus to the address field.
 */
import { ApiError, type GeocodeResult } from '@iris/api-client';
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Pressable, View } from 'react-native';

import { Button } from '../../ui/button';
import { Input } from '../../ui/input';
import { Label } from '../../ui/label';
import { Text } from '../../ui/text';
import { adminClient } from '../teacher/api';
import {
  MAP_ADDRESS_MAX,
  MAP_LABEL_MAX,
  MAP_ZOOM_MAX,
  MAP_ZOOM_MIN,
  makeMapBlock,
  type MapBlock,
} from './convert';
import { MapLocationPicker } from './map-location-picker';

export const DEFAULT_ZOOM = 16;
const MIN_QUERY = 3;

/** The message key (under `mapBlock.errors`) for a refused address search. */
export function searchProblem(error: unknown): 'geocode_rate_limited' | 'geocode_unavailable' {
  return error instanceof ApiError && error.code === 'geocode.rate_limited'
    ? 'geocode_rate_limited'
    : 'geocode_unavailable';
}

type Focusable = { focus?: () => void } | null;

export function MapDialog({
  initial,
  lang,
  onApply,
  onRemove,
  onCancel,
}: {
  /** The map being edited, or null for a new one. */
  initial: MapBlock | null;
  /** The language of the text the label and address are written for. */
  lang: 'fr' | 'en';
  onApply: (block: MapBlock) => void;
  onRemove?: () => void;
  onCancel: () => void;
}) {
  const { t } = useTranslation();
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<GeocodeResult[] | null>(null);
  const [searching, setSearching] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [lat, setLat] = useState(initial ? String(initial.lat) : '');
  const [lon, setLon] = useState(initial ? String(initial.lon) : '');
  const [zoom, setZoom] = useState(initial?.zoom ?? DEFAULT_ZOOM);
  const [label, setLabel] = useState(initial?.label ?? '');
  const [address, setAddress] = useState(initial?.address ?? '');
  const [invalid, setInvalid] = useState(false);
  const first = useRef<Focusable>(null);

  useEffect(() => {
    first.current?.focus?.();
  }, []);

  const search = async () => {
    const q = query.trim();
    if (q.length < MIN_QUERY || searching) return;
    setSearching(true);
    setSearchError(null);
    try {
      const found = await adminClient().geocodeAddress(q, lang);
      setResults(found.items.slice(0, 5));
    } catch (failure: unknown) {
      setResults(null);
      setSearchError(searchProblem(failure));
    } finally {
      setSearching(false);
    }
  };

  const choose = (place: GeocodeResult) => {
    setLat(String(place.lat));
    setLon(String(place.lon));
    if (!address.trim()) setAddress(place.label.slice(0, MAP_ADDRESS_MAX));
    setResults(null);
    setInvalid(false);
  };

  const block = makeMapBlock({
    lat: lat.replace(',', '.'),
    lon: lon.replace(',', '.'),
    zoom: String(zoom),
    label,
    address,
  });

  const apply = () => {
    if (!block) {
      setInvalid(true);
      return;
    }
    onApply(block);
  };

  const coordinate = (id: 'latitude' | 'longitude', value: string, set: (next: string) => void) => (
    <View className="min-w-32 flex-1 gap-2">
      <Label nativeID={`map-${id}-label`}>{t(`mapBlock.dialog.${id}`)}</Label>
      <Input
        testID={`map-${id}`}
        aria-labelledby={`map-${id}-label`}
        accessibilityLabel={t(`mapBlock.dialog.${id}`)}
        aria-invalid={invalid}
        keyboardType="numbers-and-punctuation"
        autoCapitalize="none"
        autoCorrect={false}
        value={value}
        onChangeText={(next) => {
          set(next);
          setInvalid(false);
        }}
      />
    </View>
  );

  return (
    <View
      testID="map-dialog"
      role="dialog"
      aria-labelledby="rich-text-map-title"
      accessibilityLabel={t('mapBlock.dialog.title')}
      className="bg-card border-divider gap-3 rounded-card border p-4"
    >
      <Text nativeID="rich-text-map-title" className="font-sans-semibold">
        {t('mapBlock.dialog.title')}
      </Text>

      <View className="gap-2">
        <Label nativeID="map-search-label">{t('mapBlock.dialog.address')}</Label>
        <View className="flex-row flex-wrap items-center gap-2">
          <View className="min-w-48 flex-1">
            <Input
              ref={(node) => {
                first.current = node as unknown as Focusable;
              }}
              testID="map-query"
              aria-labelledby="map-search-label"
              accessibilityLabel={t('mapBlock.dialog.address')}
              maxLength={200}
              value={query}
              onChangeText={setQuery}
              onSubmitEditing={() => void search()}
              returnKeyType="search"
            />
          </View>
          <Button
            variant="outline"
            disabled={searching || query.trim().length < MIN_QUERY}
            onPress={() => void search()}
            testID="map-search"
          >
            <Text>{t('mapBlock.dialog.search')}</Text>
          </Button>
        </View>
        {searchError ? (
          <Text role="alert" className="text-danger" testID="map-search-error">
            {t(`mapBlock.errors.${searchError}`)}
          </Text>
        ) : null}
        {results && results.length === 0 ? (
          <Text role="status" variant="muted" testID="map-no-result">
            {t('mapBlock.dialog.noResult')}
          </Text>
        ) : null}
        {results && results.length > 0 ? (
          <View testID="map-results" className="gap-1">
            {results.map((place, index) => (
              <Pressable
                key={`${place.lat},${place.lon},${index}`}
                role="button"
                testID={`map-result-${index}`}
                accessibilityLabel={place.label}
                onPress={() => choose(place)}
                className="border-input-border min-h-9 justify-center rounded-md border px-3 py-2"
              >
                <Text>{place.label}</Text>
              </Pressable>
            ))}
          </View>
        ) : null}
      </View>

      <MapLocationPicker
        lat={lat}
        lon={lon}
        zoom={zoom}
        onMove={(la, lo) => {
          setLat(String(la));
          setLon(String(lo));
          setInvalid(false);
        }}
        onZoom={setZoom}
      />

      <View className="flex-row flex-wrap gap-3">
        {coordinate('latitude', lat, setLat)}
        {coordinate('longitude', lon, setLon)}
      </View>
      {invalid ? (
        <Text role="alert" className="text-danger" testID="map-invalid">
          {t('mapBlock.errors.map_invalid')}
        </Text>
      ) : null}

      <View className="gap-2">
        <Text className="font-sans-medium">{t('mapBlock.dialog.zoom')}</Text>
        <View className="flex-row flex-wrap items-center gap-2">
          <Button
            variant="outline"
            size="sm"
            disabled={zoom <= MAP_ZOOM_MIN}
            accessibilityLabel={t('mapBlock.dialog.zoomOut')}
            onPress={() => setZoom((z) => Math.max(MAP_ZOOM_MIN, z - 1))}
            testID="map-zoom-out"
          >
            <Text>-</Text>
          </Button>
          <Text testID="map-zoom-value" role="status">
            {zoom}
          </Text>
          <Button
            variant="outline"
            size="sm"
            disabled={zoom >= MAP_ZOOM_MAX}
            accessibilityLabel={t('mapBlock.dialog.zoomIn')}
            onPress={() => setZoom((z) => Math.min(MAP_ZOOM_MAX, z + 1))}
            testID="map-zoom-in"
          >
            <Text>+</Text>
          </Button>
          <Text variant="muted">
            {t('mapBlock.dialog.zoomCity')} {MAP_ZOOM_MIN} - {MAP_ZOOM_MAX}{' '}
            {t('mapBlock.dialog.zoomStreet')}
          </Text>
        </View>
      </View>

      <View className="gap-2">
        <Label nativeID="map-label-label">{t('mapBlock.dialog.label', { lang })}</Label>
        <Input
          testID="map-label"
          aria-labelledby="map-label-label"
          accessibilityLabel={t('mapBlock.dialog.label', { lang })}
          maxLength={MAP_LABEL_MAX}
          value={label}
          onChangeText={setLabel}
        />
      </View>
      <View className="gap-2">
        <Label nativeID="map-address-label">{t('mapBlock.dialog.addressText', { lang })}</Label>
        <Input
          testID="map-address"
          aria-labelledby="map-address-label"
          accessibilityLabel={t('mapBlock.dialog.addressText', { lang })}
          maxLength={MAP_ADDRESS_MAX}
          value={address}
          onChangeText={setAddress}
        />
      </View>

      <View testID="map-preview" className="border-divider gap-1 rounded-card border p-3">
        <Text className="font-sans-semibold">{t('mapBlock.dialog.preview')}</Text>
        {block ? (
          <>
            {block.label ? <Text>{block.label}</Text> : null}
            {block.address ? <Text variant="muted">{block.address}</Text> : null}
            <Text variant="muted">
              {block.lat}, {block.lon} (zoom {block.zoom})
            </Text>
          </>
        ) : (
          <Text variant="muted">-</Text>
        )}
      </View>

      <View className="flex-row flex-wrap gap-2">
        <Button onPress={apply} testID="map-apply">
          <Text>{t('mapBlock.dialog.apply')}</Text>
        </Button>
        {onRemove ? (
          <Button variant="outline" onPress={onRemove} testID="map-remove">
            <Text>{t('mapBlock.dialog.remove')}</Text>
          </Button>
        ) : null}
        <Button variant="outline" onPress={onCancel} testID="map-cancel">
          <Text>{t('richText.cancel')}</Text>
        </Button>
      </View>
    </View>
  );
}
