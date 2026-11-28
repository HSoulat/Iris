import { describe, expect, it, jest } from '@jest/globals';
import { render, screen } from '@testing-library/react-native';

import { InitialsAvatar, initialsOf } from '../../src/ui/initials-avatar';
import { Photo, photoSources } from '../../src/ui/photo';

describe('Photo (FR-042)', () => {
  it('offers the three published widths and requires alt text', async () => {
    const sources = photoSources((w) => `/api/v1/media/abc/${w}`);
    expect(sources).toEqual([
      { uri: '/api/v1/media/abc/480', width: 480 },
      { uri: '/api/v1/media/abc/960', width: 960 },
      { uri: '/api/v1/media/abc/1600', width: 1600 },
    ]);
    await render(<Photo sources={sources} alt="La salle baignée de lumière" />);
    expect(screen.getByLabelText('La salle baignée de lumière')).toBeTruthy();
  });
});

describe('Photo accessibility roles', () => {
  const sources = [{ uri: '/m/480', width: 480 }];
  const rn = jest.requireActual<typeof import('react-native')>('react-native');

  it('gives the web container no img role (the inner <img alt> is the one named image)', async () => {
    const spy = jest.replaceProperty(rn.Platform, 'OS', 'web');
    try {
      await render(<Photo sources={sources} alt="Portrait" />);
      expect(screen.queryByRole('img', { hidden: true })).toBeNull();
    } finally {
      spy.restore();
    }
  });

  it('keeps accessible + role=img on native', async () => {
    const spy = jest.replaceProperty(rn.Platform, 'OS', 'android');
    try {
      await render(<Photo sources={sources} alt="Portrait" />);
      expect(screen.getByRole('img', { name: 'Portrait' })).toBeTruthy();
    } finally {
      spy.restore();
    }
  });
});

describe('InitialsAvatar (teacher without photo)', () => {
  it.each([
    ['Marie-Claire Dupont', 'MD'],
    ['Anaïs', 'A'],
    ['  élodie   de la Tour ', 'ÉT'],
    ['', '?'],
  ])('%p → %p', (name, initials) => {
    expect(initialsOf(name)).toBe(initials);
  });

  it('is labelled with the full name', async () => {
    await render(<InitialsAvatar name="Marie-Claire Dupont" />);
    expect(screen.getByLabelText('Marie-Claire Dupont')).toBeTruthy();
  });
});
