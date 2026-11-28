/**
 * Location map of the map dialog (feature 011, FR-034, research R16). Web only: a Leaflet map
 * with OpenStreetMap tiles and a draggable pin. It is closed by default and nothing is fetched
 * from OpenStreetMap, nor is Leaflet loaded, until the editor presses "Open the map". The
 * dialog's latitude, longitude and zoom fields stay the source of truth: the map writes into
 * them (click, end of drag, `zoomend`), and when they change the pin and the view follow.
 */
import type * as Leaflet from 'leaflet';
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Platform, View } from 'react-native';

import { Button } from '../../ui/button';
import { Text } from '../../ui/text';
import { MAP_ZOOM_MAX, MAP_ZOOM_MIN } from './convert';
import { loadLeaflet, type LeafletLibrary } from './leaflet-loader';

const TILES = 'https://tile.openstreetmap.org/{z}/{x}/{y}.png';
const ATTRIBUTION =
  '<a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener noreferrer">' +
  '© OpenStreetMap contributors</a>';
const FALLBACK_VIEW: [number, number] = [46.6, 2.5];
const MAP_HEIGHT = 288;
const SAME = 1e-7;

type Library = LeafletLibrary;

function parse(value: string): number | null {
  const text = value.trim().replace(',', '.');
  if (!text) return null;
  const number = Number(text);
  return Number.isFinite(number) ? number : null;
}

export function MapLocationPicker({
  lat,
  lon,
  zoom,
  onMove,
  onZoom,
}: {
  /** The dialog's latitude and longitude fields, as typed. */
  lat: string;
  lon: string;
  zoom: number;
  /** The pin was placed by the map: write these (already rounded) into the fields. */
  onMove: (lat: number, lon: number) => void;
  onZoom: (zoom: number) => void;
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const [ready, setReady] = useState(false);
  const container = useRef<unknown>(null);
  const lib = useRef<Library | null>(null);
  const map = useRef<Leaflet.Map | null>(null);
  const pin = useRef<Leaflet.Marker | null>(null);
  // The map's handlers are bound once, so they read the latest callbacks from here.
  const callbacks = useRef({ onMove, onZoom });
  callbacks.current = { onMove, onZoom };
  const latest = useRef({ lat, lon, zoom });
  latest.current = { lat, lon, zoom };

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    void loadLeaflet().then((L) => {
      if (cancelled || !container.current) return;
      const current = latest.current;
      const la = parse(current.lat);
      const lo = parse(current.lon);
      const start: [number, number] = la !== null && lo !== null ? [la, lo] : FALLBACK_VIEW;
      const instance = L.map(container.current as HTMLElement, {
        center: start,
        zoom: current.zoom,
        minZoom: MAP_ZOOM_MIN,
        maxZoom: MAP_ZOOM_MAX,
      });
      L.tileLayer(TILES, {
        minZoom: MAP_ZOOM_MIN,
        maxZoom: MAP_ZOOM_MAX,
        attribution: ATTRIBUTION,
      }).addTo(instance);
      lib.current = L;
      map.current = instance;
      if (la !== null && lo !== null) placePin(start);
      instance.on('click', (event: Leaflet.LeafletMouseEvent) => {
        placePin([event.latlng.lat, event.latlng.lng]);
        report(event.latlng.lat, event.latlng.lng);
      });
      instance.on('zoomend', () => callbacks.current.onZoom(instance.getZoom()));
      setReady(true);
    });
    return () => {
      cancelled = true;
    };
    // Opening happens once; later changes of the fields go through the effect below.
  }, [open]);

  useEffect(
    () => () => {
      map.current?.remove();
      map.current = null;
      pin.current = null;
    },
    [],
  );

  // The fields moved (typed, or a search result was chosen): follow with the pin and the view.
  useEffect(() => {
    const instance = map.current;
    if (!ready || !instance) return;
    const la = parse(lat);
    const lo = parse(lon);
    if (la !== null && lo !== null && Math.abs(la) <= 90 && Math.abs(lo) <= 180) {
      const at = pin.current?.getLatLng();
      if (!at || Math.abs(at.lat - la) > SAME || Math.abs(at.lng - lo) > SAME) {
        placePin([la, lo]);
        instance.setView([la, lo], instance.getZoom());
      }
    }
    if (instance.getZoom() !== zoom) instance.setZoom(zoom);
  }, [ready, lat, lon, zoom]);

  function report(la: number, lo: number) {
    callbacks.current.onMove(Number(la.toFixed(6)), Number(lo.toFixed(6)));
  }

  function placePin(at: [number, number]) {
    const L = lib.current;
    const instance = map.current;
    if (!L || !instance) return;
    if (pin.current) {
      pin.current.setLatLng(at);
      return;
    }
    const marker = L.marker(at, {
      draggable: true,
      keyboard: true,
      icon: L.divIcon({
        className: 'iris-map-pin',
        html: '<span></span>',
        iconSize: [26, 26],
        iconAnchor: [4, 26],
      }),
    });
    marker.addTo(instance);
    marker.on('dragend', () => {
      const dropped = marker.getLatLng();
      report(dropped.lat, dropped.lng);
    });
    pin.current = marker;
  }

  const centrePin = () => {
    const instance = map.current;
    if (!instance) return;
    const centre = instance.getCenter();
    placePin([centre.lat, centre.lng]);
    report(centre.lat, centre.lng);
  };

  if (Platform.OS !== 'web') return null;

  return (
    <View testID="map-location" className="gap-2">
      {open ? (
        <>
          <View
            ref={(node) => {
              container.current = node;
            }}
            testID="map-location-canvas"
            role="application"
            accessibilityLabel={t('mapBlock.dialog.mapLabel')}
            style={{ height: MAP_HEIGHT }}
          />
          <View className="flex-row">
            <Button variant="outline" onPress={centrePin} testID="map-pin-centre">
              <Text>{t('mapBlock.dialog.pinAtCentre')}</Text>
            </Button>
          </View>
        </>
      ) : (
        <>
          <Text variant="muted">{t('mapBlock.dialog.mapNotice')}</Text>
          <View className="flex-row">
            <Button variant="outline" onPress={() => setOpen(true)} testID="map-open">
              <Text>{t('mapBlock.dialog.openMap')}</Text>
            </Button>
          </View>
        </>
      )}
    </View>
  );
}
