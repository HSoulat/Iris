/**
 * Loads Leaflet on demand (feature 011, FR-034, R16): the dynamic `import()` makes Metro split
 * the library into its own chunk, fetched only when the editor opens the location map, together
 * with the few styles it needs. Kept in its own module so tests can replace the boundary
 * (Jest does not run dynamic imports).
 */
import type * as Leaflet from 'leaflet';

import { ensureLeafletStyles } from './leaflet-styles';

export type LeafletLibrary = typeof Leaflet;

export async function loadLeaflet(): Promise<LeafletLibrary> {
  const module = await import('leaflet');
  ensureLeafletStyles();
  return ((module as { default?: LeafletLibrary }).default ?? module) as LeafletLibrary;
}
