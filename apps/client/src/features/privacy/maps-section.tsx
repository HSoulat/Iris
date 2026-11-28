/**
 * The "Maps" section of the privacy page (feature 011, FR-026/FR-029): why loading a map reaches
 * OpenStreetMap, a link to its policy, the device's current choice and a button to withdraw it.
 * The section carries the `maps` anchor that the map block's privacy link points at.
 */
import { useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { Platform } from 'react-native';

import { useMapsConsent, withdrawMapsConsent } from '../../preferences/maps-consent';
import { Band } from '../../ui/band';
import { Button } from '../../ui/button';
import { Text } from '../../ui/text';
import { openExternal } from '../public-catalog/contact';

const POLICY_URL = 'https://osmfoundation.org/wiki/Privacy_Policy';

export function MapsSection() {
  const { t } = useTranslation();
  const granted = useMapsConsent();
  useEffect(() => {
    // The router does not scroll to a hash, so a visit to `/legal/privacy#maps` does it here.
    if (Platform.OS !== 'web' || globalThis.location?.hash !== '#maps') return;
    globalThis.document?.getElementById('maps')?.scrollIntoView?.();
  }, []);
  return (
    <Band tone="surface" className="pb-8 md:pb-10" innerClassName="max-w-3xl gap-3">
      <Text role="heading" aria-level={2} nativeID="maps" className="font-sans-semibold text-xl">
        {t('legal.maps.title')}
      </Text>
      <Text>{t('legal.maps.body')}</Text>
      <Text
        role="link"
        accessibilityLabel={t('legal.maps.policy')}
        className="min-h-11 text-primary underline"
        onPress={() => openExternal(POLICY_URL)}
      >
        {t('legal.maps.policy')}
      </Text>
      <Text variant="muted">{granted ? t('legal.maps.stateOn') : t('legal.maps.stateOff')}</Text>
      <Button
        variant="outline"
        disabled={!granted}
        accessibilityLabel={t('legal.maps.stop')}
        onPress={() => withdrawMapsConsent()}
      >
        <Text>{t('legal.maps.stop')}</Text>
      </Button>
    </Band>
  );
}
