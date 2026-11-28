/**
 * Studio settings → Appearance (feature 005; ui-contract § Screen layout). Owner only: the
 * section guard of `settings` applies, and the server refuses everyone else (FR-001).
 *
 * Tabs for colours, header (menu, labels, announcement), footer, home page, and logo and icon edit the shared draft, which is saved
 * automatically; the preview shows the draft in light and dark at phone and desktop widths.
 * Publish, Discard changes, Restore previous version, and Restore Iris default act on the
 * whole appearance. Publishing is disabled while a contrast check fails (FR-005).
 */
import type { HomeSectionKey } from '@iris/api-client';
import { adminAssetUrl } from '@iris/api-client';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Platform, ScrollView, useWindowDimensions, View } from 'react-native';

import { AdminPage } from '../../../../src/features/admin/page';
import { BrandTab } from '../../../../src/features/appearance/brand-tab';
import { ColoursTab } from '../../../../src/features/appearance/colours-tab';
import { FooterTab } from '../../../../src/features/appearance/footer-tab';
import { HeaderTab } from '../../../../src/features/appearance/header-tab';
import { HomeTab } from '../../../../src/features/appearance/home-tab';
import { AppearancePreview } from '../../../../src/features/appearance/preview';
import { problemKey } from '../../../../src/features/appearance/problem-messages';
import { useAppearanceEditor } from '../../../../src/features/appearance/use-appearance-editor';
import { useStudioName } from '../../../../src/features/appearance/published-appearance';
import { usePublicStudio } from '../../../../src/features/public-catalog/studio-context';
import { apiBaseUrl } from '../../../../src/config/api-base-url';
import { formatDateTime } from '../../../../src/i18n/format';
import { useLanguage } from '../../../../src/preferences/language';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '../../../../src/ui/alert-dialog';
import { Button } from '../../../../src/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '../../../../src/ui/dropdown-menu';
import { ErrorState, LoadingSkeleton } from '../../../../src/ui/states';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '../../../../src/ui/tabs';
import { Text } from '../../../../src/ui/text';
import { useToast } from '../../../../src/ui/toast';

// Editor and preview side by side only when the content area (not the window: the admin
// sidebar takes part of it) leaves the editor at least ~440 px next to the preview.
const TWO_COLUMNS = 880;
const GAP = 24;
type Confirm = 'discard' | 'default' | 'previous' | null;
type Tab = 'colours' | 'header' | 'footer' | 'home' | 'brand';

export default function AppearanceScreen() {
  const { t } = useTranslation();
  const language = useLanguage();
  const toast = useToast();
  const { width } = useWindowDimensions();
  const [contentWidth, setContentWidth] = useState(0);
  const { studio, timeZone } = usePublicStudio();
  const studioName = useStudioName(studio?.name);
  const state = useAppearanceEditor();
  const [tab, setTab] = useState<Tab>('colours');
  const [confirm, setConfirm] = useState<Confirm>(null);
  const { editor, edits, preview } = state;

  // Leaving within the autosave delay flushes the save on unmount; closing or reloading the
  // browser tab cannot wait for it, so the browser asks first while a save is not done.
  const unsaved = state.saveStatus === 'saving' || state.saveStatus === 'error';
  useEffect(() => {
    if (Platform.OS !== 'web' || !unsaved) return undefined;
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault();
    };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [unsaved]);

  if (state.stepUp && !editor) {
    return (
      <View className="p-4">
        <Text role="alert">{t('branding.stepUp')}</Text>
      </View>
    );
  }
  if (state.loadFailed) {
    return (
      <ErrorState error={new Error('appearance editor')} onRetry={() => void state.reload()} />
    );
  }
  if (!editor || !edits) return <LoadingSkeleton count={3} shape="row" />;

  const passes = preview?.passes ?? editor.draft.contrastPasses;
  const tokens = preview?.tokens ?? editor.draft.tokens;
  const baseUrl = apiBaseUrl();
  const logoUrl =
    editor.draft.logo && baseUrl ? adminAssetUrl(baseUrl, editor.draft.logo.id) : null;
  const pages = edits.menu.flatMap((entry) =>
    entry.kind === 'page' && entry.page ? [{ id: entry.page.id, label: entry.page.label }] : [],
  );
  const sections: HomeSectionKey[] = edits.homeSections.filter((s) => s.visible).map((s) => s.key);
  // Until the first layout pass, size from the window minus the screen padding.
  const available = contentWidth || width - 32;
  const wide = available >= TWO_COLUMNS;

  const report = (code: string | null, success?: string) => {
    if (code === null) {
      if (success) toast.show({ title: t(success), tone: 'success' });
    } else if (code !== 'appearance.version_conflict') {
      toast.show({ title: t(problemKey(code)), tone: 'danger' });
    }
  };

  const confirmed = async () => {
    const action = confirm;
    setConfirm(null);
    if (action === 'discard') report(await state.discard(), 'branding.actions.discarded');
    if (action === 'default')
      report(await state.restoreDefault(), 'branding.actions.defaultRestored');
    if (action === 'previous')
      report(await state.restorePrevious(), 'branding.actions.previousRestored');
  };

  const status = editor.published
    ? t('branding.status.published', {
        date: formatDateTime(editor.published.publishedAt, language, timeZone),
      })
    : t('branding.status.default');

  const previewPanel = (
    <View className="gap-2">
      <Text variant="h3">{t('branding.preview.title')}</Text>
      <AppearancePreview
        tokens={tokens}
        menu={edits.menu}
        footer={edits.footer}
        sections={sections}
        logoUrl={logoUrl}
        studioName={studioName}
        availableWidth={
          wide ? Math.min(560, Math.floor((available - GAP) * 0.45)) : Math.min(available, 640)
        }
      />
    </View>
  );

  return (
    <ScrollView contentContainerClassName="gap-6 p-4">
      <AdminPage
        title={t('branding.title')}
        description={status}
        actions={
          <View className="flex-row flex-wrap items-center gap-2">
            <Button
              disabled={!passes || state.busy || state.conflict}
              aria-describedby={!passes ? 'publish-blocked' : undefined}
              onPress={async () => report(await state.publish(), 'branding.actions.published')}
            >
              <Text>{t('branding.actions.publish')}</Text>
            </Button>
            <Button
              variant="outline"
              disabled={state.busy || !editor.hasUnpublishedChanges}
              onPress={() => setConfirm('discard')}
            >
              <Text>{t('branding.actions.discard')}</Text>
            </Button>
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button variant="ghost" disabled={state.busy}>
                  <Text>{t('branding.actions.more')}</Text>
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                <DropdownMenuItem
                  disabled={!editor.hasPrevious}
                  onPress={() => setConfirm('previous')}
                >
                  <Text>{t('branding.actions.restorePrevious')}</Text>
                </DropdownMenuItem>
                <DropdownMenuItem onPress={() => setConfirm('default')}>
                  <Text>{t('branding.actions.restoreDefault')}</Text>
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </View>
        }
      >
        <Text className="text-muted text-sm" aria-live="polite">
          {t(`branding.save.${state.saveStatus}`)}
        </Text>
      </AdminPage>

      {!passes ? (
        <Text nativeID="publish-blocked" className="text-danger">
          {t('branding.contrast.blocked')}
        </Text>
      ) : null}
      {state.stepUp ? <Text role="alert">{t('branding.stepUp')}</Text> : null}
      {editor.hasUnpublishedChanges ? (
        <View className="bg-card border-warning rounded-card border-l-4 p-3" role="status">
          <Text>{t('branding.unpublished')}</Text>
        </View>
      ) : null}

      <View
        className={wide ? 'flex-row items-start gap-6' : 'gap-6'}
        onLayout={(event) => setContentWidth(Math.round(event.nativeEvent.layout.width))}
      >
        <View className={wide ? 'min-w-0 flex-1' : undefined}>
          <Tabs value={tab} onValueChange={(value) => setTab(value as Tab)} className="gap-4">
            <TabsList className="flex-row flex-wrap self-start">
              {(['colours', 'header', 'footer', 'home', 'brand'] as const).map((value) => (
                <TabsTrigger key={value} value={value}>
                  <Text>{t(`branding.tabs.${value}`)}</Text>
                </TabsTrigger>
              ))}
            </TabsList>
            <TabsContent value="colours">
              <ColoursTab
                palette={edits.palette}
                colours={edits.colours}
                presets={editor.presets}
                preview={preview}
                onChange={state.setPalette}
                onColoursChange={state.setColours}
              />
            </TabsContent>
            <TabsContent value="header">
              <HeaderTab
                menu={edits.menu}
                onMenuChange={state.setMenu}
                announcement={edits.announcement}
                onAnnouncementChange={state.setAnnouncement}
                problem={state.problem}
              />
            </TabsContent>
            <TabsContent value="footer">
              <FooterTab
                footer={edits.footer}
                pages={pages}
                onChange={state.setFooter}
                problem={state.problem}
              />
            </TabsContent>
            <TabsContent value="home">
              <HomeTab sections={edits.homeSections} onChange={state.setHomeSections} />
            </TabsContent>
            <TabsContent value="brand">
              <BrandTab
                logo={editor.draft.logo}
                icon={editor.draft.icon}
                busy={state.busy}
                upload={state.uploadImage}
                remove={state.removeImage}
              />
            </TabsContent>
          </Tabs>
        </View>
        {previewPanel}
      </View>

      <AlertDialog open={confirm !== null} onOpenChange={(open) => !open && setConfirm(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {confirm ? t(`branding.confirm.${confirm}.title`) : ''}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {confirm ? t(`branding.confirm.${confirm}.body`) : ''}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>
              <Text>{t('branding.confirm.cancel')}</Text>
            </AlertDialogCancel>
            <AlertDialogAction onPress={() => void confirmed()}>
              <Text>{t('branding.confirm.ok')}</Text>
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog open={state.conflict}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t('branding.conflict.title')}</AlertDialogTitle>
            <AlertDialogDescription>{t('branding.conflict.body')}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogAction onPress={() => void state.reload()}>
              <Text>{t('branding.conflict.reload')}</Text>
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </ScrollView>
  );
}
