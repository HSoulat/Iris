/**
 * The public About page, linked from the footer (feature 006). Version, license, and the
 * source-code offer come from build-time values; no API call is made (FR-010).
 */
import { useTranslation } from 'react-i18next';

import { AboutContent } from '../../src/features/about/about-content';
import { PageHead } from '../../src/features/public-catalog/page-head';
import { Band } from '../../src/ui/band';
import { PageHeader } from '../../src/ui/page-header';
import { usePublicPageLoading } from '../../src/features/public-catalog/page-loading';

export default function AboutScreen() {
  usePublicPageLoading(false);
  const { t } = useTranslation();
  return (
    <>
      <PageHead title={t('about.title')} description={t('about.description')} />
      <Band tone="header" className="pt-8 pb-6 md:pt-8 md:pb-6" innerClassName="max-w-3xl">
        <PageHeader
          variant="public"
          title={t('about.title')}
          description={t('about.description')}
        />
      </Band>
      <Band tone="surface" className="py-6 md:py-8" innerClassName="max-w-3xl">
        <AboutContent />
      </Band>
    </>
  );
}
