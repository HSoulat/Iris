/**
 * Per-page document title and description (FR-006, research §7): "<topic> · <studio name>" in
 * the active language. Link previews (Open Graph) are studio-level and injected by the web
 * image at start-up, so crawlers that do not run JavaScript still get them.
 */
import Head from 'expo-router/head';

import { useStudioName } from '../appearance/published-appearance';
import { usePublicStudio } from './studio-context';

export function PageHead({ title, description }: { title?: string; description?: string }) {
  const { studio } = usePublicStudio();
  const name = useStudioName(studio?.name);
  return (
    <Head>
      <title>{title && name ? `${title} · ${name}` : title || name}</title>
      {description ? <meta name="description" content={description} /> : null}
    </Head>
  );
}
