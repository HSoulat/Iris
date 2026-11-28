import { beforeAll, describe, expect, it, jest } from '@jest/globals';
import { fireEvent, render, screen } from '@testing-library/react-native';

import { initI18n } from '../../src/i18n';
import { EmptyState, ErrorState, LoadingSkeleton, UpdatedNotice } from '../../src/ui/states';

// FR-004 and SC-008: plain-language states, never technical codes or messages.
const RAW = /\b(4\d\d|5\d\d)\b|Error:|Exception|undefined|null/;

function allText(json: unknown): string {
  if (json == null) return '';
  if (typeof json === 'string') return json;
  if (Array.isArray(json)) return json.map(allText).join(' ');
  const node = json as { children?: unknown; props?: Record<string, unknown> };
  const labels = ['accessibilityLabel', 'aria-label']
    .map((k) => node.props?.[k])
    .filter((v): v is string => typeof v === 'string');
  return [...labels, allText(node.children)].join(' ');
}

beforeAll(async () => {
  await initI18n('fr');
});

describe('ErrorState', () => {
  it('shows a plain message and a working Retry button', async () => {
    const onRetry = jest.fn();
    await render(<ErrorState onRetry={onRetry} />);
    expect(screen.getByText(/Une erreur est survenue/)).toBeTruthy();
    fireEvent.press(screen.getByRole('button', { name: 'Réessayer' }));
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  it('never renders the raw error, even when it looks technical', async () => {
    const log = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    const error = new Error('Error: 503 Service Unavailable, body undefined, null pointer Exception');
    await render(<ErrorState error={error} onRetry={() => undefined} />);
    expect(allText(screen.toJSON())).not.toMatch(RAW);
    expect(log).toHaveBeenCalled();
    log.mockRestore();
  });
});

describe('EmptyState', () => {
  it('explains what is missing and offers the next action', async () => {
    const onAction = jest.fn();
    await render(
      <EmptyState
        title="Aucun cours prévu"
        description="Revenez bientôt ou contactez le studio."
        actionLabel="Contacter le studio"
        onAction={onAction}
      />,
    );
    expect(screen.getByText('Aucun cours prévu')).toBeTruthy();
    expect(screen.getByText('Revenez bientôt ou contactez le studio.')).toBeTruthy();
    fireEvent.press(screen.getByRole('button', { name: 'Contacter le studio' }));
    expect(onAction).toHaveBeenCalledTimes(1);
  });
});

describe('LoadingSkeleton', () => {
  it('renders the requested number of placeholder shapes and announces loading', async () => {
    await render(<LoadingSkeleton count={4} shape="card" />);
    expect(screen.getAllByTestId('skeleton-shape')).toHaveLength(4);
    expect(screen.getByLabelText('Chargement…')).toBeTruthy();
    // Named through a role that permits a label (axe aria-prohibited-attr on a bare div).
    expect(screen.getByRole('progressbar', { name: 'Chargement…' })).toBeTruthy();
  });
});

describe('UpdatedNotice', () => {
  it('is announced politely to assistive technology', async () => {
    await render(<UpdatedNotice />);
    const notice = screen.getByText('Ces informations viennent d’être mises à jour.');
    const region = screen.getByTestId('updated-notice');
    expect(region.props.accessibilityLiveRegion).toBe('polite');
    expect(notice).toBeTruthy();
  });
});
