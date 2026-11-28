import { beforeAll, describe, expect, it, jest } from '@jest/globals';
import i18n from 'i18next';
import { render, screen } from '@testing-library/react-native';
import type { ReactElement } from 'react';

// Feature 007 T034/T047 (FR-037): the owner-only notice offers a way back that is a link to the
// Overview (it navigates), not a button that runs a handler.
jest.mock('expo-router', () => {
  const { cloneElement } = jest.requireActual<typeof import('react')>('react');
  return {
    // Like the real Link, pass `href` to the child.
    Link: ({ href, children }: { href: string; children: ReactElement }) =>
      cloneElement(children, { href } as never),
    usePathname: () => '/admin/finance',
  };
});

import { ReservedForOwner } from '../../src/features/admin/guard';
import { initI18n } from '../../src/i18n';

beforeAll(async () => {
  await initI18n('en');
});

describe('ReservedForOwner', () => {
  it('offers the way back to the Overview as a link', async () => {
    await render(<ReservedForOwner />);
    const back = screen.getByRole('link', { name: i18n.t('admin.reserved.back') });
    expect(back.props.href).toBe('/admin');
    expect(screen.queryByRole('button')).toBeNull();
  });
});
