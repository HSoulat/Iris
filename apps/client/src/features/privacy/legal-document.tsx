/**
 * The current end-user agreement, terms or privacy part, in the interface language (FR-063).
 * Until the studio publishes an agreement the page says so plainly instead of failing.
 */
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { LocalizedText } from '@iris/api-client';

import { apiBaseUrl } from '../../config/api-base-url';
import { PageHead } from '../public-catalog/page-head';
import { usePublicPageLoading } from '../public-catalog/page-loading';
import { RichText } from '../public-catalog/rich-text';
import { Band } from '../../ui/band';
import { PageHeader } from '../../ui/page-header';
import { EmptyState, LoadingSkeleton } from '../../ui/states';
import { Text } from '../../ui/text';

type Agreement = { version: number; terms: LocalizedText; privacy: LocalizedText };

export function LegalDocument({ part }: { part: 'terms' | 'privacy' }) {
  const { t } = useTranslation();
  const [state, setState] = useState<'loading' | 'missing' | Agreement>('loading');
  usePublicPageLoading(state === 'loading');
  useEffect(() => {
    const baseUrl = apiBaseUrl();
    if (!baseUrl) {
      setState('missing');
      return;
    }
    const controller = new AbortController();
    fetch(new URL('/api/v1/agreement/current', baseUrl), { signal: controller.signal })
      .then(async (response) => (response.ok ? ((await response.json()) as Agreement) : 'missing'))
      .then((value) => !controller.signal.aborted && setState(value as Agreement | 'missing'))
      .catch(() => !controller.signal.aborted && setState('missing'));
    return () => controller.abort();
  }, []);
  const title = part === 'terms' ? t('legal.termsTitle') : t('legal.privacyTitle');
  const description = t(part === 'terms' ? 'legal.termsDescription' : 'legal.privacyDescription');
  return (
    <>
      <PageHead title={title} description={description} />
      <Band tone="header" className="pt-8 pb-6 md:pt-8 md:pb-6" innerClassName="max-w-3xl">
        <PageHeader variant="public" title={title} description={description} />
      </Band>
      <Band tone="surface" className="py-6 md:py-8" innerClassName="max-w-3xl gap-4">
        {state === 'loading' ? (
          <LoadingSkeleton count={5} shape="line" />
        ) : state === 'missing' ? (
          <EmptyState title={t('legal.notPublished')} />
        ) : (
          <>
            <Text variant="muted">{t('legal.version', { version: state.version })}</Text>
            <RichText value={state[part]} />
          </>
        )}
      </Band>
    </>
  );
}
