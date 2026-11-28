/**
 * The public map block of a content page (feature 011, FR-027/FR-028): the label, the address,
 * the OpenStreetMap attribution and a link to the place. On Android an "Open in maps" link uses a
 * `geo:` URI and the OpenStreetMap link stays as the fallback.
 *
 * On web (US5, FR-025) the interactive map is an OpenStreetMap embed that loads only after the
 * visitor agrees: until then a placeholder of the same 320 px box explains the privacy cost, so no
 * request goes to OpenStreetMap and nothing shifts when the map appears. A transparent overlay
 * keeps page scrolling from being captured by the map until it is used, and a map that does not
 * fire `load` within 10 seconds gives way to an error message.
 */
import { router } from 'expo-router';
import { createElement, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { type LayoutChangeEvent, Platform, Pressable, View } from 'react-native';

import { grantMapsConsent, useMapsConsent } from '../../preferences/maps-consent';
import type { MapBlock } from '../rich-text/convert';
import { Button } from '../../ui/button';
import { Text } from '../../ui/text';
import { openExternal } from './contact';

/** The openstreetmap.org link to the place at the block's zoom. */
export function osmUrl({ lat, lon, zoom }: Pick<MapBlock, 'lat' | 'lon' | 'zoom'>): string {
  return `https://www.openstreetmap.org/?mlat=${lat}&mlon=${lon}#map=${zoom}/${lat}/${lon}`;
}

/** The `geo:` URI that Android hands to the installed maps application. */
export function geoUrl({ lat, lon, label }: Pick<MapBlock, 'lat' | 'lon' | 'label'>): string {
  const place = label ? `(${encodeURIComponent(label)})` : '';
  return `geo:${lat},${lon}?q=${lat},${lon}${place}`;
}

function openPrivacyMaps() {
  router.push('/legal/privacy#maps' as never);
}

const BOX_HEIGHT = 320;
const LOAD_TIMEOUT_MS = 10_000;
const FALLBACK_LAT_LIMIT = 85.0511;

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));

/**
 * The `minLon,minLat,maxLon,maxLat` box of the embed around the point: Web Mercator with 256 px
 * tiles, so one pixel is `360 / (256 * 2^zoom)` degrees of longitude and that times `cos(lat)`
 * of latitude, for a box `widthPx` wide and 320 px high.
 */
export function mapBbox(lat: number, lon: number, zoom: number, widthPx: number): string {
  const degreesPerPx = 360 / (256 * 2 ** zoom);
  const lonHalf = (widthPx * degreesPerPx) / 2;
  const latHalf = (BOX_HEIGHT * degreesPerPx * Math.cos((lat * Math.PI) / 180)) / 2;
  return [
    clamp(lon - lonHalf, -180, 180),
    clamp(lat - latHalf, -FALLBACK_LAT_LIMIT, FALLBACK_LAT_LIMIT),
    clamp(lon + lonHalf, -180, 180),
    clamp(lat + latHalf, -FALLBACK_LAT_LIMIT, FALLBACK_LAT_LIMIT),
  ]
    .map((n) => n.toFixed(6))
    .join(',');
}

/** The OpenStreetMap embed URL for the block at the measured width. */
export function embedUrl(block: MapBlock, widthPx: number): string {
  const bbox = mapBbox(block.lat, block.lon, block.zoom, widthPx);
  const marker = encodeURIComponent(`${block.lat},${block.lon}`);
  return `https://www.openstreetmap.org/export/embed.html?bbox=${bbox}&layer=mapnik&marker=${marker}`;
}

function ExternalLink({ label, url }: { label: string; url: string }) {
  return (
    <Text
      role="link"
      accessibilityLabel={label}
      className="text-primary underline"
      onPress={() => openExternal(url)}
    >
      {label}
    </Text>
  );
}

function Placeholder({ describedBy, error }: { describedBy: string; error: boolean }) {
  const { t } = useTranslation();
  const describedProps = { 'aria-describedby': describedBy } as object;
  return (
    <View className="flex-1 items-start justify-center gap-3 bg-surface p-4">
      <Text nativeID={describedBy}>{error ? t('mapBlock.loadError') : t('mapBlock.notice')}</Text>
      {error ? null : (
        <>
          <Button variant="link" onPress={openPrivacyMaps}>
            <Text>{t('mapBlock.privacyLink')}</Text>
          </Button>
          <Button {...describedProps} onPress={() => grantMapsConsent()}>
            <Text>{t('mapBlock.load')}</Text>
          </Button>
        </>
      )}
    </View>
  );
}

function MapFrame({
  block,
  width,
  onFailed,
}: {
  block: MapBlock;
  width: number;
  onFailed: () => void;
}) {
  const { t } = useTranslation();
  const [loaded, setLoaded] = useState(false);
  const [active, setActive] = useState(false);
  useEffect(() => {
    if (loaded) return;
    const timer = setTimeout(onFailed, LOAD_TIMEOUT_MS);
    return () => clearTimeout(timer);
  }, [loaded, onFailed]);
  return (
    <>
      {createElement('iframe', {
        'data-testid': 'map-frame',
        testID: 'map-frame',
        src: embedUrl(block, width),
        title: t('mapBlock.frameTitle', { label: block.label }),
        loading: 'lazy',
        referrerPolicy: 'no-referrer',
        sandbox: 'allow-scripts allow-same-origin allow-popups',
        style: { width: '100%', height: '100%', border: 0 },
        onLoad: () => setLoaded(true),
        onError: onFailed,
      })}
      {active ? null : (
        <Pressable
          role="button"
          accessibilityLabel={t('mapBlock.use')}
          aria-label={t('mapBlock.use')}
          onPress={() => setActive(true)}
          onFocus={() => setActive(true)}
          className="absolute inset-0"
        />
      )}
    </>
  );
}

/** The fixed-height web box: placeholder, embed or error, always the same size. */
function WebMap({ block }: { block: MapBlock }) {
  const consent = useMapsConsent();
  const [width, setWidth] = useState<number | null>(null);
  const [failed, setFailed] = useState(false);
  const onFailed = useRef(() => setFailed(true)).current;
  useEffect(() => {
    if (!consent) setFailed(false);
  }, [consent]);
  const onLayout = (event: LayoutChangeEvent) => setWidth(event.nativeEvent.layout.width);
  let content = null;
  if (!consent || failed) {
    content = <Placeholder describedBy="map-notice" error={consent && failed} />;
  } else if (width !== null) {
    content = <MapFrame block={block} width={width} onFailed={onFailed} />;
  }
  return (
    <View
      testID="map-box"
      onLayout={onLayout}
      style={{ height: BOX_HEIGHT, width: '100%' }}
      className="relative overflow-hidden rounded-md border border-divider"
    >
      {content}
    </View>
  );
}

export function MapBlockView({ block }: { block: MapBlock }) {
  const { t } = useTranslation();
  const attributionRef = useRef<{ focus?: () => void } | null>(null);
  const web = Platform.OS === 'web';
  return (
    <View className="gap-1 rounded-lg border border-divider p-4">
      {block.label ? (
        <Text role="heading" aria-level={3} className="font-sans-semibold text-lg">
          {block.label}
        </Text>
      ) : null}
      {block.address ? <Text>{block.address}</Text> : null}
      {web ? (
        <Text
          role="link"
          accessibilityLabel={t('mapBlock.skip')}
          className="min-h-11 text-primary underline"
          onPress={() => attributionRef.current?.focus?.()}
        >
          {t('mapBlock.skip')}
        </Text>
      ) : null}
      {web ? <WebMap block={block} /> : null}
      <View className="flex-row flex-wrap gap-4">
        {!web ? <ExternalLink label={t('mapBlock.openInMaps')} url={geoUrl(block)} /> : null}
        <ExternalLink label={t('mapBlock.openInOsm')} url={osmUrl(block)} />
      </View>
      <Text ref={attributionRef as never} tabIndex={-1} className="text-xs text-muted">
        {t('mapBlock.attribution')}
      </Text>
    </View>
  );
}
