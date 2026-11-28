import { describe, expect, it } from '@jest/globals';
import { render, screen } from '@testing-library/react-native';
import { Platform, Text } from 'react-native';

// T164 (WCAG 2.4.7): one focus-visible style (2 px outline, `ring` colour, offset 2) everywhere.
const RING = [
  'focus-visible:outline-2',
  'focus-visible:outline-offset-2',
  'focus-visible:outline-ring',
];
const classes = (id: string) => String(screen.getByTestId(id).props.className).split(/\s+/);

describe('shared focus ring', () => {
  // Platform.select ignores a reassigned Platform.OS under jest-expo, so force the web branch.
  beforeEach(() => {
    jest
      .spyOn(Platform, 'select')
      .mockImplementation(((spec: Record<string, unknown>) => spec.web) as typeof Platform.select);
  });
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('is on Button without outline-none or the transparent ring', async () => {
    let Button!: typeof import('../../src/ui/button').Button;
    jest.isolateModules(() => {
      // Button reads Platform when its module loads: force the web branch on this module graph.
      const rn = require('react-native') as typeof import('react-native');
      jest
        .spyOn(rn.Platform, 'select')
        .mockImplementation(
          ((spec: Record<string, unknown>) => spec.web) as typeof rn.Platform.select,
        );
      Button = (require('../../src/ui/button') as typeof import('../../src/ui/button')).Button;
    });
    await render(
      <Button testID="b">
        <Text>Go</Text>
      </Button>,
    );
    const c = classes('b');
    expect(c).toEqual(expect.arrayContaining(RING));
    expect(c).not.toContain('outline-none');
    expect(c).not.toContain('focus-visible:ring-[3px]');
  });

  it('is on LinkPressable and keeps the caller classes', async () => {
    const { LinkPressable } =
      require('../../src/ui/link-pressable') as typeof import('../../src/ui/link-pressable');
    await render(
      <LinkPressable testID="l" className="py-1">
        <Text>Go</Text>
      </LinkPressable>,
    );
    expect(classes('l')).toEqual(expect.arrayContaining([...RING, 'py-1']));
  });
});
