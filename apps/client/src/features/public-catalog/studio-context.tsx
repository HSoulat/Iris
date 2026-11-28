/**
 * Studio-wide public data shared by the header, footer, and every public screen: the studio
 * (name, time zone, currency), its published information pages (navigation order, FR-007), and
 * the published presentation (tagline and practical information, FR-009). Loaded once per
 * visit (`loaded` flips once all three requests finished); each part fails independently so a missing presentation never hides the schedule.
 * The published appearance (feature 005: menu order, home sections, logo) is loaded before the
 * first render by `features/appearance/published-appearance.ts` and exposed here too.
 */
import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import type { ContentPage, Presentation, PublishedAppearance, Studio } from '@iris/api-client';

import { usePublishedAppearance } from '../appearance/published-appearance';
import { publicCatalogClient } from './use-catalog-resource';

export interface PublicStudio {
  studio: Studio | null;
  pages: ContentPage[];
  presentation: Presentation | null;
  /** The studio time zone; every public date and time is shown in it (FR-049). */
  timeZone: string;
  currency: string;
  /** The published appearance; null until loaded, or when it could not be (FR-019). */
  appearance: PublishedAppearance | null;
  /** The appearance request has finished, so menus can render without a hidden entry flashing. */
  appearanceSettled: boolean;
  /**
   * The studio, pages, and presentation requests have all finished (each possibly with null on
   * failure). Screens that stack content above others wait for it so nothing shifts (FR-081).
   */
  loaded: boolean;
}

type StudioData = Omit<PublicStudio, 'appearance' | 'appearanceSettled'>;

const FALLBACK: StudioData = {
  studio: null,
  pages: [],
  presentation: null,
  timeZone: 'Europe/Paris',
  currency: 'EUR',
  loaded: false,
};

const StudioContext = createContext<PublicStudio>({
  ...FALLBACK,
  appearance: null,
  appearanceSettled: false,
});

export function StudioProvider({ children }: { children: ReactNode }) {
  const [data, setData] = useState<StudioData>(FALLBACK);
  const { appearance, settled } = usePublishedAppearance();

  useEffect(() => {
    const client = publicCatalogClient();
    if (!client) {
      setData((current) => ({ ...current, loaded: true }));
      return;
    }
    const controller = new AbortController();
    const settle = <T,>(promise: Promise<T>) =>
      promise.then(
        (data) => data,
        (error: unknown) => {
          if (!controller.signal.aborted) console.warn('[iris] studio data unavailable', error);
          return null;
        },
      );
    void Promise.all([
      settle(client.getStudio(controller.signal)),
      settle(client.getPages(controller.signal)),
      settle(client.getPresentation(controller.signal)),
    ]).then(([studio, pages, presentation]) => {
      if (controller.signal.aborted) return;
      setData({
        studio,
        pages: pages?.items ?? [],
        presentation,
        timeZone: studio?.timezone ?? FALLBACK.timeZone,
        currency: studio?.currency ?? FALLBACK.currency,
        loaded: true,
      });
    });
    return () => controller.abort();
  }, []);

  const value = useMemo(
    () => ({ ...data, appearance, appearanceSettled: settled }),
    [data, appearance, settled],
  );
  return <StudioContext.Provider value={value}>{children}</StudioContext.Provider>;
}

export function usePublicStudio(): PublicStudio {
  return useContext(StudioContext);
}

/** Show `children` with a draft presentation in place of the published one (admin preview). */
export function PreviewStudioProvider({
  presentation,
  children,
}: {
  presentation: Presentation;
  children: ReactNode;
}) {
  const base = useContext(StudioContext);
  const value = useMemo(() => ({ ...base, presentation, loaded: true }), [base, presentation]);
  return <StudioContext.Provider value={value}>{children}</StudioContext.Provider>;
}
