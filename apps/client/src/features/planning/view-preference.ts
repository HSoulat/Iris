/**
 * The Planning layout choice (feature 004, FR-002): "week" or "list", remembered on this
 * device under `planning.layout`. Below 1024 px the list is always shown and the choice is
 * not offered. Storage failures are ignored: the choice then lasts until the page closes.
 */
import { useEffect, useState } from 'react';

import { deviceStorage, readPreference, writePreference, type KeyValueStorage } from '../../preferences/storage';
import { WIDE_LAYOUT } from '../public-catalog/public-shell';

export type PlanningLayout = 'week' | 'list';
export const LAYOUT_KEY = 'planning.layout';

/** The layout to show: the stored choice from 1024 px, otherwise always the list. */
export function effectiveLayout(stored: PlanningLayout | null, width: number): PlanningLayout {
  if (width < WIDE_LAYOUT) return 'list';
  return stored ?? 'week';
}

export function usePlanningLayout(
  width: number,
  storage: KeyValueStorage = deviceStorage(),
): [PlanningLayout, (layout: PlanningLayout) => void] {
  const [stored, setStored] = useState<PlanningLayout | null>(null);

  useEffect(() => {
    let active = true;
    void readPreference(storage, LAYOUT_KEY).then((value) => {
      if (active && (value === 'week' || value === 'list')) setStored(value);
    });
    return () => {
      active = false;
    };
  }, [storage]);

  const choose = (layout: PlanningLayout) => {
    setStored(layout);
    writePreference(storage, LAYOUT_KEY, layout);
  };
  return [effectiveLayout(stored, width), choose];
}
