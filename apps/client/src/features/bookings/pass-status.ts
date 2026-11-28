import type { StudentPass } from '@iris/api-client';

/** Badge tone per pass status; the label always comes from `passes.status.<status>` (FR-041). */
export const PASS_STATUS_TONE: Record<
  StudentPass['status'],
  'success' | 'warning' | 'danger' | 'info'
> = {
  active: 'success',
  exhausted: 'info',
  expired: 'warning',
  refunded: 'info',
  revoked: 'danger',
};
