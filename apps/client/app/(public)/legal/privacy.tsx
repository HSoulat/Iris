import { LegalDocument } from '../../../src/features/privacy/legal-document';
import { MapsSection } from '../../../src/features/privacy/maps-section';

export default function PrivacyScreen() {
  return (
    <>
      <LegalDocument part="privacy" />
      <MapsSection />
    </>
  );
}
