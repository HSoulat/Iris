/**
 * Section guard (FR-023): a professor who opens an owner-only address sees a polite
 * explanation with a way back to Overview. The section itself is not rendered, so none of its
 * API calls are made. The server would refuse them anyway; this keeps the screen honest.
 */
import { Link, usePathname } from 'expo-router';
import Lock from 'lucide-react-native/icons/lock';
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { View } from 'react-native';

import { Button } from '../../ui/button';
import { Icon } from '../../ui/icon';
import { Text } from '../../ui/text';
import { isRouteAllowed, type AdminRole } from './menu';

export function ReservedForOwner() {
  const { t } = useTranslation();
  return (
    <View
      className="bg-card border-divider mx-auto w-full max-w-xl items-center gap-4 rounded-card border p-8"
      role="status"
    >
      <Icon as={Lock} className="text-muted size-8" />
      <Text variant="h3" className="text-center">
        {t('admin.reserved.title')}
      </Text>
      <Text className="text-muted text-center">{t('admin.reserved.body')}</Text>
      {/* A link: it navigates, and the address bar and assistive technology say so. */}
      <Link href="/admin" replace asChild>
        <Button role="link">
          <Text>{t('admin.reserved.back')}</Text>
        </Button>
      </Link>
    </View>
  );
}

export function SectionGuard({ role, children }: { role: AdminRole; children: ReactNode }) {
  const pathname = usePathname();
  return isRouteAllowed(pathname, role) ? <>{children}</> : <ReservedForOwner />;
}
