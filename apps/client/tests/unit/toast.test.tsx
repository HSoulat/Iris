import { beforeAll, describe, expect, it } from '@jest/globals';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import { Text as RNText } from 'react-native';

import { initI18n } from '../../src/i18n';
import { ToastProvider, useToast, type ToastOptions } from '../../src/ui/toast';

// Feature 010 T069 (research R12): dark toast with a tone icon; live region and close kept.

beforeAll(async () => {
  await initI18n('en');
});

function Trigger({ options }: { options: ToastOptions }) {
  const { show } = useToast();
  return <RNText onPress={() => show(options)}>show</RNText>;
}

async function showToast(options: ToastOptions) {
  await render(
    <ToastProvider>
      <Trigger options={options} />
    </ToastProvider>,
  );
  await act(async () => {
    fireEvent.press(screen.getByText('show'));
  });
}

describe('toast styles (010 R12)', () => {
  it('success is dark with a check icon in an ochre circle', async () => {
    await showToast({ title: 'Saved', tone: 'success' });
    const json = JSON.stringify(screen.toJSON());
    expect(json).toContain('bg-primary');
    expect(json).toContain('text-on-primary');
    expect(screen.getByTestId('toast-icon-success', { includeHiddenElements: true })).toBeTruthy();
    expect(screen.getByTestId('toast-icon-circle').props.className).toContain('bg-secondary');
    const glyph = screen.getByTestId('toast-icon-success', { includeHiddenElements: true });
    expect(JSON.stringify(glyph.props.className ?? glyph.props)).toContain('text-on-secondary');
  });

  it('danger and info tones have their own icons', async () => {
    await showToast({ title: 'Oops', tone: 'danger' });
    expect(screen.getByTestId('toast-icon-danger', { includeHiddenElements: true })).toBeTruthy();
    expect(screen.queryByTestId('toast-icon-success', { includeHiddenElements: true })).toBeNull();
  });

  it('info tone uses the info icon', async () => {
    await showToast({ title: 'FYI' });
    expect(screen.getByTestId('toast-icon-info', { includeHiddenElements: true })).toBeTruthy();
  });

  it('keeps role=status, the polite live region and the close button', async () => {
    await showToast({ title: 'Saved', tone: 'success' });
    expect(JSON.stringify(screen.toJSON())).toContain('"role":"status"');
    expect(screen.getByTestId('toast-overlay').props['aria-live']).toBe('polite');
    expect(screen.getByRole('button', { name: 'Close' })).toBeTruthy();
  });
});
