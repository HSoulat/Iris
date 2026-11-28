/** Studio news (FR-007): published posts, newest first, in the interface language (FR-052). */
import { useCallback, useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { Platform, View } from 'react-native';
import type { PublicCatalogClient } from '@iris/api-client';

import { PageHead } from '../../src/features/public-catalog/page-head';
import { RichText } from '../../src/features/public-catalog/rich-text';
import { usePublicStudio } from '../../src/features/public-catalog/studio-context';
import { usePublicPageLoading } from '../../src/features/public-catalog/page-loading';
import { useCatalogResource } from '../../src/features/public-catalog/use-catalog-resource';
import { formatDate } from '../../src/i18n/format';
import { LocalizedText } from '../../src/i18n/localized-text';
import { useLanguage } from '../../src/preferences/language';
import { Band } from '../../src/ui/band';
import { PageHeader } from '../../src/ui/page-header';
import { EmptyState, ErrorState, LoadingSkeleton } from '../../src/ui/states';
import { Text } from '../../src/ui/text';

/**
 * Home news cards link to /news#post-<id>. After the posts load, the web page scrolls to the
 * element named by the hash (no smooth scroll under reduced motion); native has no hash.
 */
function useScrollToHash(loaded: boolean) {
  useEffect(() => {
    if (!loaded || Platform.OS !== 'web' || typeof window === 'undefined') return;
    const id = decodeURIComponent(window.location.hash.replace(/^#/, ''));
    if (!id) return;
    const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;
    document.getElementById(id)?.scrollIntoView({
      behavior: reduced ? 'auto' : 'smooth',
      block: 'start',
    });
  }, [loaded]);
}

export default function NewsScreen() {
  const { t } = useTranslation();
  const language = useLanguage();
  const { timeZone } = usePublicStudio();
  const load = useCallback(
    (client: PublicCatalogClient, signal: AbortSignal) => client.getNews(signal),
    [],
  );
  const news = useCatalogResource(load, []);
  usePublicPageLoading(news.status === 'loading');
  useScrollToHash(news.status === 'success');
  return (
    <>
      <PageHead title={t('news.title')} description={t('news.description')} />
      <Band tone="header" className="pt-8 pb-6 md:pt-8 md:pb-6">
        <PageHeader variant="public" title={t('news.title')} description={t('news.description')} />
      </Band>
      <Band tone="surface" className="py-6 md:py-8">
        {news.status === 'loading' ? (
          <LoadingSkeleton count={3} shape="card" />
        ) : news.status === 'error' ? (
          <ErrorState error={news.error} onRetry={news.reload} />
        ) : news.data.items.length === 0 ? (
          <EmptyState titleVariant="h2" title={t('news.empty')} />
        ) : (
          <View className="gap-4">
            {news.data.items.map((post) => (
              <View
                key={post.id}
                nativeID={`post-${post.id}`}
                role="article"
                testID="news-article"
                className="bg-card-highlight border-divider gap-3 rounded-card border p-4 md:p-6"
              >
                {post.publishedAt ? (
                  <Text numeric variant="muted">
                    {formatDate(post.publishedAt, language, timeZone)}
                  </Text>
                ) : null}
                <LocalizedText
                  value={post.title}
                  variant="h2"
                  className="border-b-0 pb-0 text-xl"
                />
                <View testID="news-article-body" className="max-w-prose">
                  <RichText value={post.body} />
                </View>
              </View>
            ))}
          </View>
        )}
      </Band>
    </>
  );
}
