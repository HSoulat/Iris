/** An information page (FR-007) in the interface language, French-only fallback tagged (FR-052). */
import { router, useLocalSearchParams } from 'expo-router';
import { useCallback, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { ApiError, type PublicCatalogClient } from '@iris/api-client';

import { PageHead } from '../../../src/features/public-catalog/page-head';
import { htmlParagraphs, RichText } from '../../../src/features/public-catalog/rich-text';
import { usePublicPageLoading } from '../../../src/features/public-catalog/page-loading';
import { useCatalogResource } from '../../../src/features/public-catalog/use-catalog-resource';
import { useLocalized } from '../../../src/i18n/localized-text';
import { Band } from '../../../src/ui/band';
import { PageHeader } from '../../../src/ui/page-header';
import { EmptyState, ErrorState, LoadingSkeleton } from '../../../src/ui/states';

export default function ContentPageScreen() {
  const { t } = useTranslation();
  const { slug } = useLocalSearchParams<{ slug: string }>();
  const load = useCallback(
    (client: PublicCatalogClient, signal: AbortSignal) => client.getPage(slug, signal),
    [slug],
  );
  const page = useCatalogResource(load, [slug]);
  usePublicPageLoading(page.status === 'loading');
  const title = useLocalized(page.status === 'success' ? page.data.title : { fr: '', en: null });
  const body = useLocalized(page.status === 'success' ? page.data.body : { fr: '', en: null });
  const excerpt = htmlParagraphs(body.text).join(' ').slice(0, 160).trim();
  const narrow = 'max-w-3xl';
  const headBand = (heading: string) => (
    <Band tone="header" className="pt-8 pb-6 md:pt-8 md:pb-6" innerClassName={narrow}>
      <PageHeader variant="public" title={heading} />
    </Band>
  );
  const bodyBand = (children: ReactNode) => (
    <Band tone="surface" className="py-6 md:py-8" innerClassName={`${narrow} gap-4`}>
      {children}
    </Band>
  );
  if (page.status === 'loading') return bodyBand(<LoadingSkeleton count={4} shape="line" />);
  if (page.status === 'error') {
    if (page.error instanceof ApiError && page.error.status === 404) {
      return (
        <>
          {headBand(t('pages.notFound'))}
          {bodyBand(
            <EmptyState
              title={t('pages.notFound')}
              actionLabel={t('nav.home')}
              onAction={() => router.replace('/')}
            />,
          )}
        </>
      );
    }
    return (
      <>
        {headBand(t('rework.public.pageUnavailableTitle'))}
        {bodyBand(<ErrorState error={page.error} onRetry={page.reload} />)}
      </>
    );
  }
  return (
    <>
      <PageHead title={title.text} description={excerpt || t('pages.description')} />
      {headBand(title.text)}
      {bodyBand(<RichText value={page.data.body} />)}
    </>
  );
}
