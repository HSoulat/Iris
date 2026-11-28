import { afterEach, describe, expect, it } from '@jest/globals';
import { render, screen } from '@testing-library/react-native';
import { Platform, StyleSheet } from 'react-native';

import { Text } from '../../src/ui/text';

// Feature 010 T003 (research R6): `numeric` turns on tabular figures.
const original = Platform.OS;
afterEach(() => {
  Platform.OS = original;
});

describe('Text numeric', () => {
  it('adds the tabular-nums class on the web', async () => {
    Platform.OS = 'web';
    await render(<Text numeric>12,50</Text>);
    expect(screen.getByText('12,50').props.className).toContain('tabular-nums');
  });

  it('sets style.fontVariant on Android', async () => {
    Platform.OS = 'android';
    await render(<Text numeric>12,50</Text>);
    const style = StyleSheet.flatten(screen.getByText('12,50').props.style);
    expect(style?.fontVariant).toContain('tabular-nums');
  });

  it.each(['web', 'android'] as const)('adds neither without the prop on %s', async (os) => {
    Platform.OS = os;
    await render(<Text>12,50</Text>);
    const node = screen.getByText('12,50');
    expect(node.props.className ?? '').not.toContain('tabular-nums');
    expect(StyleSheet.flatten(node.props.style)?.fontVariant).toBeUndefined();
  });
});
