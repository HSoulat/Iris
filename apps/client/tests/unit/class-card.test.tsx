import { beforeAll, describe, expect, it, jest } from '@jest/globals';
import { render, screen } from '@testing-library/react-native';
import type { ClassSession } from '@iris/api-client';

// Feature 010 FR-013 (T026): quiet metadata on ClassCard. Availability is muted inline text
// after the other details, separated by "·"; only a cancelled class keeps a badge.
jest.mock('expo-router', () => {
  const { cloneElement } = jest.requireActual<typeof import('react')>('react');
  return {
    Link: ({ children }: { children: React.ReactElement }) => cloneElement(children),
  };
});
jest.mock('../../src/features/public-catalog/studio-context', () => ({
  usePublicStudio: () => ({ timeZone: 'Europe/Paris' }),
}));

import { ClassCard } from '../../src/features/public-catalog/class-card';
import { initI18n } from '../../src/i18n';

beforeAll(async () => {
  await initI18n('en');
});

function klass(over: Partial<ClassSession>): ClassSession {
  return {
    id: 'c1',
    title: { fr: 'Vinyasa', en: 'Vinyasa' },
    startsAt: '2024-10-16T06:00:00Z',
    endsAt: '2024-10-16T07:00:00Z',
    timezone: 'Europe/Paris',
    teacherId: 't',
    teacherName: 'Ana',
    level: { name: { fr: 'Débutant', en: 'Beginner' } },
    availableCount: 8,
    status: 'scheduled',
    ...over,
  } as unknown as ClassSession;
}

describe('ClassCard quiet metadata (FR-013)', () => {
  it('shows availability as inline muted text after the other details', async () => {
    await render(<ClassCard item={klass({})} showDate={false} />);
    expect(screen.getByText(/Ana · Level: Beginner · 8 places left$/)).toBeTruthy();
  });

  it('shows the full wording inline for a full class', async () => {
    await render(<ClassCard item={klass({ availableCount: 0 })} showDate={false} />);
    expect(screen.getByText(/· Full, join waitlist$/)).toBeTruthy();
  });

  it('prints no stray separator when the level is missing', async () => {
    await render(<ClassCard item={klass({ level: null })} showDate={false} />);
    expect(screen.getByText(/Ana · 8 places left$/)).toBeTruthy();
    expect(screen.queryByText(/· ·/)).toBeNull();
    expect(screen.queryByText(/· $/)).toBeNull();
  });

  it('keeps a badge for a cancelled class and no inline availability', async () => {
    await render(<ClassCard item={klass({ status: 'cancelled' })} showDate={false} />);
    expect(screen.getByText('Cancelled')).toBeTruthy();
    expect(screen.queryByText(/places left/)).toBeNull();
    expect(screen.getByText(/Ana · Level: Beginner$/)).toBeTruthy();
  });
});
