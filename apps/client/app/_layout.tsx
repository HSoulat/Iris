import '../global.css';

import { PortalHost } from '@rn-primitives/portal';
import { loadAsync, useFonts } from 'expo-font';
import { SplashScreen, Stack } from 'expo-router';
import Head from 'expo-router/head';
import { StatusBar } from 'expo-status-bar';
import { useEffect, useState } from 'react';
import { Platform } from 'react-native';
import { I18nextProvider, useTranslation } from 'react-i18next';

import cormorantSemiBold from '../assets/fonts/CormorantGaramond-SemiBold.ttf';
import sourceSansRegular from '../assets/fonts/SourceSans3-Regular.ttf';
import sourceSansSemiBold from '../assets/fonts/SourceSans3-SemiBold.ttf';
import { waitForFonts } from '../src/features/appearance/boot-fonts';
import { dismissStartScreen } from '../src/features/appearance/start-screen';
import { loadSession } from '../src/features/auth/current-user';
import { ReverifyDialogHost } from '../src/features/auth/reverify-dialog';
import {
  loadPublishedAppearance,
  watchForeground,
  useStudioName,
} from '../src/features/appearance/published-appearance';
import { StudioProvider, usePublicStudio } from '../src/features/public-catalog/studio-context';
import { i18n } from '../src/i18n';
import { loadAppearance, useAppearance } from '../src/preferences/appearance';
import { loadLanguage, useLanguage } from '../src/preferences/language';
import { ToastProvider } from '../src/ui/toast';

// Bundled fonts (no CDN, plan Constraints). Family names match `--font-*` in global.css.
// The gate below waits for them (3 s budget) so the first text frame uses the final fonts.
const FONTS = {
  'CormorantGaramond-SemiBold': cormorantSemiBold,
  'SourceSans3-Regular': sourceSansRegular,
  'SourceSans3-SemiBold': sourceSansSemiBold,
};

// Android keeps the native splash until the fonts and the appearance are ready or 3 s have
// passed (FR-080); `hideAsync` runs once the gate opens.
if (Platform.OS !== 'web') void SplashScreen.preventAutoHideAsync().catch(() => undefined);

// Default document metadata; each public screen sets its own title and description (FR-006).
function DefaultHead() {
  const language = useLanguage();
  const { studio, presentation } = usePublicStudio();
  const name = useStudioName(studio?.name);
  const tagline = presentation
    ? (language === 'en' && presentation.tagline.en) || presentation.tagline.fr
    : null;
  return (
    <Head>
      <title>{name}</title>
      {tagline ? <meta name="description" content={tagline} /> : null}
      <html lang={language} />
    </Head>
  );
}

function AppStack() {
  const { t } = useTranslation();
  const appearance = useAppearance();
  return (
    <ToastProvider closeLabel={t('common.close')}>
      <DefaultHead />
      <StatusBar
        style={appearance === 'system' ? 'auto' : appearance === 'dark' ? 'light' : 'dark'}
      />
      <Stack>
        <Stack.Screen name="(public)" options={{ headerShown: false }} />
        <Stack.Screen name="(auth)" options={{ headerShown: false }} />
        <Stack.Screen name="(student)" options={{ headerShown: false }} />
        <Stack.Screen name="(admin)" options={{ headerShown: false }} />
      </Stack>
      <ReverifyDialogHost />
      <PortalHost />
    </ToastProvider>
  );
}

const PROTECTED_PATH = /^\/(admin|bookings|book|waitlist|passes|vouchers|account|agreement)(\/|$)/;

export default function RootLayout() {
  useFonts(FONTS);
  // Wait for the stored language before the first render so English visitors never see a
  // French frame. On web this is one microtask: the theme and `lang` are already set by
  // public/theme-boot.js before the bundle runs (FR-039).
  const [ready, setReady] = useState(false);
  useEffect(() => {
    // Signed-in areas learn who is signed in before their layout first renders, so a deep link
    // opens the page or goes straight to sign-in without a loading frame; public pages are never
    // held up by it. (Keeping the route is the layouts' job: they render inside a `Navigator`.)
    const protectedStart =
      typeof window !== 'undefined' && PROTECTED_PATH.test(window.location?.pathname ?? '');
    // The published studio appearance (feature 005) is applied before the first render too, so
    // native screens never show the Iris colours first; the fonts and the appearance share one
    // 3 s budget from navigation start (FR-075, FR-080, research R9).
    void Promise.all([
      loadLanguage(),
      loadAppearance(),
      loadPublishedAppearance(),
      waitForFonts(Platform.OS === 'web' ? undefined : () => loadAsync(FONTS)),
      protectedStart ? loadSession() : null,
    ]).finally(() => {
      setReady(true);
      // The web start screen sits outside #root, so it stays up while this renders nothing.
      if (Platform.OS === 'web') dismissStartScreen();
      else void SplashScreen.hideAsync().catch(() => undefined);
    });
    watchForeground();
  }, []);
  if (!ready) return null;
  return (
    <I18nextProvider i18n={i18n}>
      <StudioProvider>
        <AppStack />
      </StudioProvider>
    </I18nextProvider>
  );
}
