import { beforeAll, describe, expect, it, jest } from '@jest/globals';
import { PortalHost } from '@rn-primitives/portal';
import * as Slot from '@rn-primitives/slot';
import { fireEvent, render, screen } from '@testing-library/react-native';

import { Button } from '../../src/ui/button';
import { Text } from '../../src/ui/text';
import { ConfirmDestructive } from '../../src/features/admin/confirm-destructive';
import { initI18n } from '../../src/i18n';
import { setLanguage } from '../../src/preferences/language';
import type { KeyValueStorage } from '../../src/preferences/storage';

// Feature 002 (T110, FR-027): the alert dialog states what the action does before it runs.
const memory: KeyValueStorage = { getItem: () => null, setItem: () => undefined };

beforeAll(async () => {
  await initI18n('fr');
  setLanguage('en', memory);
});

async function renderDialog(open = true) {
  const onConfirm = jest.fn();
  const onOpenChange = jest.fn();
  await render(
    <>
      <ConfirmDestructive
        open={open}
        onOpenChange={onOpenChange}
        title="Archive the offer “Ten classes”?"
        consequences={['The offer is no longer sold.', 'Passes already sold keep working.']}
        confirmLabel="Archive"
        onConfirm={onConfirm}
      />
      <PortalHost />
    </>,
  );
  return { onConfirm, onOpenChange };
}

describe('ConfirmDestructive', () => {
  it('states the title and every consequence', async () => {
    await renderDialog();
    expect(screen.getByText('Archive the offer “Ten classes”?')).toBeTruthy();
    expect(screen.getByText('The offer is no longer sold.')).toBeTruthy();
    expect(screen.getByText('Passes already sold keep working.')).toBeTruthy();
  });

  it('runs the action only when confirmed', async () => {
    const { onConfirm } = await renderDialog();
    expect(onConfirm).not.toHaveBeenCalled();
    await fireEvent.press(screen.getByText('Archive'));
    expect(onConfirm).toHaveBeenCalledTimes(1);
  });

  it('cancel closes the dialog without running the action', async () => {
    const { onConfirm, onOpenChange } = await renderDialog();
    await fireEvent.press(screen.getByText('Cancel'));
    expect(onConfirm).not.toHaveBeenCalled();
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it('shows nothing while closed', async () => {
    await renderDialog(false);
    expect(screen.queryByText('The offer is no longer sold.')).toBeNull();
  });
});

// Regression (007, languages-off / locations-delete e2e): on web Radix injects `onClick` into the
// action button, and Button then ignores `onPress`; the action must be passed as `onClick` too.
describe('an action button under a Radix-style slot', () => {
  it('runs its own action and the slot click once each', async () => {
    const action = jest.fn();
    const slotClick = jest.fn();
    await render(
      <Slot.Pressable onClick={slotClick}>
        <Button onPress={() => action()} onClick={() => action()}>
          <Text>Go</Text>
        </Button>
      </Slot.Pressable>,
    );
    await fireEvent.press(screen.getByText('Go'));
    expect(action).toHaveBeenCalledTimes(1);
    expect(slotClick).toHaveBeenCalledTimes(1);
  });
});
