import { render, screen } from '@testing-library/react-native';
import { Text } from 'react-native';

import { Band } from '../../src/ui/band';

// Feature 010 (T085, R13): public pages are built from full-width bands.
const classes = (id: string) => String(screen.getByTestId(id).props.className).split(/\s+/);

describe('Band', () => {
  it('paints the surface tone with a hairline bottom divider and vertical padding', async () => {
    await render(
      <Band tone="surface" testID="band">
        <Text>content</Text>
      </Band>,
    );
    const c = classes('band');
    expect(c).toEqual(expect.arrayContaining(['bg-surface', 'border-divider', 'border-b']));
    expect(c).toEqual(expect.arrayContaining(['w-full', 'py-10', 'md:py-16']));
    expect(c).not.toContain('bg-section-bg');
    expect(c).not.toContain('rounded-card');
  });

  it('paints the section (sand) tone', async () => {
    await render(
      <Band tone="section" testID="band">
        <Text>content</Text>
      </Band>,
    );
    expect(classes('band')).toContain('bg-section-bg');
    expect(classes('band')).not.toContain('bg-surface');
  });

  it('centres the content in a max-w-6xl container and allows narrower content', async () => {
    await render(
      <Band tone="surface" innerClassName="max-w-3xl">
        <Text>content</Text>
      </Band>,
    );
    const inner = screen.getByText('content').parent!;
    const c = String(inner.props.className).split(/\s+/);
    expect(c).toEqual(expect.arrayContaining(['mx-auto', 'w-full', 'px-4', 'max-w-3xl']));
    expect(c).not.toContain('max-w-6xl');
    expect(String(inner.parent!.props.className)).toContain('bg-surface');
  });

  it('uses max-w-6xl by default and lets padding be overridden', async () => {
    await render(
      <Band tone="section" testID="band" className="py-4 md:py-6">
        <Text>content</Text>
      </Band>,
    );
    expect(String(screen.getByText('content').parent!.props.className)).toContain('max-w-6xl');
    const c = classes('band');
    expect(c).toEqual(expect.arrayContaining(['py-4', 'md:py-6']));
    expect(c).not.toContain('py-10');
  });

  it('paints the page-title (header) tone with the page-header-bg role (T146)', async () => {
    await render(
      <Band tone="header" testID="band">
        <Text>content</Text>
      </Band>,
    );
    expect(classes('band')).toContain('bg-page-header-bg');
    expect(classes('band')).not.toContain('bg-surface');
  });
});
