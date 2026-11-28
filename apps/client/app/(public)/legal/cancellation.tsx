/**
 * The cancellation policy linked from the footer (FR-008). The rule is the same for every class
 * (feature 001: free cancellation until 24 hours before), so it is interface text, not content.
 */
import { useTranslation } from 'react-i18next';

import { PageHead } from '../../../src/features/public-catalog/page-head';
import { Band } from '../../../src/ui/band';
import { PageHeader } from '../../../src/ui/page-header';
import { Text } from '../../../src/ui/text';
import { usePublicPageLoading } from '../../../src/features/public-catalog/page-loading';

export default function CancellationPolicyScreen() {
  usePublicPageLoading(false);
  const { t } = useTranslation();
  const title = t('legal.cancellationTitle');
  return (
    <>
      <PageHead title={title} description={t('legal.cancellationDescription')} />
      <Band tone="header" className="pt-8 pb-6 md:pt-8 md:pb-6" innerClassName="max-w-3xl">
        <PageHeader
          variant="public"
          title={title}
          description={t('legal.cancellationDescription')}
        />
      </Band>
      <Band tone="surface" className="py-6 md:py-8" innerClassName="max-w-3xl gap-4">
        <Text>{t('class.policyBody')}</Text>
      </Band>
    </>
  );
}
