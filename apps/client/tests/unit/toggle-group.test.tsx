import { ToggleGroup, ToggleGroupItem } from '../../src/ui/toggle-group';
import { Text } from '../../src/ui/text';
import { render, screen } from '@testing-library/react-native';
import * as React from 'react';

async function renderGroup(variant: 'outline' | 'default') {
  await render(
    <ToggleGroup type="single" variant={variant} value="b" onValueChange={() => {}}>
      <ToggleGroupItem value="a" isFirst testID="a">
        <Text testID="ta">A</Text>
      </ToggleGroupItem>
      <ToggleGroupItem value="b" testID="b">
        <Text testID="tb">B</Text>
      </ToggleGroupItem>
      <ToggleGroupItem value="c" isLast testID="c" className="bg-transparent">
        <Text testID="tc">C</Text>
      </ToggleGroupItem>
    </ToggleGroup>,
  );
}
const cls = (id: string) => String(screen.getByTestId(id).props.className);

describe('ToggleGroupItem selection (T179)', () => {
  it('fills the selected outline item with primary, a visible left edge and on-primary text', async () => {
    await renderGroup('outline');
    expect(cls('b')).toContain('bg-primary');
    expect(cls('b')).not.toContain('bg-primary-soft');
    expect(cls('b')).toContain('border-primary');
    expect(cls('b')).toContain('border-l');
    expect(cls('b')).not.toContain('border-l-0');
    expect(cls('tb')).toContain('text-on-primary');
  });

  it('leaves unselected outline items and their text alone', async () => {
    await renderGroup('outline');
    expect(cls('a')).not.toMatch(/bg-primary/);
    expect(cls('c')).not.toMatch(/bg-primary/);
    expect(cls('ta')).not.toContain('text-on-primary');
    expect(cls('ta')).toContain('text-ink');
  });

  it('keeps the default variant look (primary-soft segment, ink text)', async () => {
    await renderGroup('default');
    expect(cls('b')).toContain('bg-primary-soft');
    expect(cls('b')).not.toMatch(/bg-primary(?!-soft)/);
    expect(cls('tb')).toContain('text-ink');
    expect(cls('tb')).not.toContain('text-on-primary');
  });
});

describe('ToggleGroupItem layout (T192)', () => {
  it('pads outline items and keeps their label on one line', async () => {
    await renderGroup('outline');
    expect(cls('a')).toContain('px-3');
    expect(cls('a')).toContain('whitespace-nowrap');
    expect(cls('ta')).toContain('whitespace-nowrap');
  });
});
