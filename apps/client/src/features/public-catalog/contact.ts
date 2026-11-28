/**
 * Shared by the footer and the home page: whether the studio's contact details are shown, and how
 * an external address (`https:`, `mailto:`, `tel:`) is opened.
 */
import * as Linking from 'expo-linking';
import { Platform } from 'react-native';

/**
 * The footer's contact rule: with a published footer its `showContact` switch decides; without
 * one the profile's contact details show as before.
 */
export function showFooterContact(
  appearance: { footer?: { showContact?: boolean } | null } | null | undefined,
): boolean {
  const config = appearance?.footer ?? null;
  return config ? !!config.showContact : true;
}

/** The owner's contact link: the email (`mailto:`), else the phone (`tel:`), else none. */
export function contactHref(
  info: { email?: string; phone?: string } | null | undefined,
): string | null {
  const email = info?.email?.trim();
  if (email) return `mailto:${email}`;
  const phone = info?.phone?.trim();
  if (phone) return `tel:${phone.replace(/[^\d+]/g, '')}`;
  return null;
}

/** Opens an external address in a new tab (web) or the system handler (native). */
export function openExternal(url: string): void {
  if (Platform.OS === 'web' && typeof window !== 'undefined') {
    window.open(url, '_blank', 'noopener,noreferrer');
  } else {
    void Linking.openURL(url);
  }
}

type FooterSwitches = { showAddress?: boolean; showContact?: boolean; showHours?: boolean };

/**
 * The footer's studio-info switches with the public footer's rule: without a published footer the
 * address and contact show and the hours do not; with one, an absent switch is off.
 */
export function footerSwitches(
  footer: FooterSwitches | null | undefined,
): Required<FooterSwitches> {
  if (!footer) return { showAddress: true, showContact: true, showHours: false };
  return {
    showAddress: !!footer.showAddress,
    showContact: !!footer.showContact,
    showHours: !!footer.showHours,
  };
}
