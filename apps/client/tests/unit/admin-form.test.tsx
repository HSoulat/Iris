import { afterEach, beforeAll, beforeEach, describe, expect, it, jest } from '@jest/globals';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { useState } from 'react';
import { TextInput, Text, Pressable } from 'react-native';

// Feature 002 (T110, FR-027): validation on blur and submit, the unsaved-changes warning, and
// drafts kept per route in session storage.
type BeforeRemove = (event: { preventDefault: () => void; data: { action: unknown } }) => void;
let beforeRemove: BeforeRemove | null = null;
const mockDispatch = jest.fn();
jest.mock('expo-router', () => ({
  useNavigation: () => ({
    addListener: (_name: string, handler: BeforeRemove) => {
      beforeRemove = handler;
      return () => {
        beforeRemove = null;
      };
    },
    dispatch: mockDispatch,
  }),
}));

import {
  adminDrafts,
  FieldError,
  useAdminForm,
  useUnsavedChangesGuard,
} from '../../src/features/admin/form';
import { initI18n } from '../../src/i18n';
import { setLanguage } from '../../src/preferences/language';
import type { KeyValueStorage } from '../../src/preferences/storage';

const memory: KeyValueStorage = { getItem: () => null, setItem: () => undefined };
type Values = { name: string; city: string };
const INITIAL: Values = { name: 'Iris', city: '' };
const onSubmit = jest.fn<(values: Values) => Promise<void>>();

function validate(values: Values) {
  return values.name.trim() ? {} : { name: 'Name is required' };
}

function Harness({ route = '/admin/test' }: { route?: string }) {
  const form = useAdminForm<Values>({ draftKey: route, initial: INITIAL, validate, onSubmit });
  return (
    <>
      <TextInput
        accessibilityLabel="Name"
        value={form.values.name}
        onChangeText={(value) => form.setValue('name', value)}
        onBlur={() => form.blur('name')}
      />
      <FieldError message={form.errors.name} />
      <TextInput
        accessibilityLabel="City"
        value={form.values.city}
        onChangeText={(value) => form.setValue('city', value)}
      />
      <Pressable accessibilityRole="button" onPress={() => void form.submit()}>
        <Text>Save</Text>
      </Pressable>
      <Text testID="state">{`${form.dirty ? 'dirty' : 'clean'}|${form.draftRestored ? 'restored' : 'fresh'}`}</Text>
      {form.submitError ? <Text>{`failed: ${form.submitError}`}</Text> : null}
    </>
  );
}

beforeAll(async () => {
  await initI18n('fr');
  setLanguage('en', memory);
});

beforeEach(() => {
  onSubmit.mockReset().mockResolvedValue(undefined);
  mockDispatch.mockReset();
  adminDrafts.clear('/admin/test');
});

afterEach(() => {
  delete (globalThis as { sessionStorage?: unknown }).sessionStorage;
});

describe('useAdminForm validation', () => {
  it('shows a field error on blur, next to the field, and clears it once fixed', async () => {
    await render(<Harness />);
    expect(screen.queryByText('Name is required')).toBeNull();
    await fireEvent.changeText(screen.getByLabelText('Name'), '');
    // Typing alone does not nag; leaving the field does.
    expect(screen.queryByText('Name is required')).toBeNull();
    await fireEvent(screen.getByLabelText('Name'), 'blur');
    expect(screen.getByText('Name is required')).toBeTruthy();
    await fireEvent.changeText(screen.getByLabelText('Name'), 'Iris Yoga');
    expect(screen.queryByText('Name is required')).toBeNull();
  });

  it('does not submit an invalid form and shows every error', async () => {
    await render(<Harness />);
    await fireEvent.changeText(screen.getByLabelText('Name'), ' ');
    await fireEvent.press(screen.getByText('Save'));
    expect(screen.getByText('Name is required')).toBeTruthy();
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it('submits valid values, then reports the form clean', async () => {
    await render(<Harness />);
    await fireEvent.changeText(screen.getByLabelText('City'), 'Lyon');
    expect(screen.getByTestId('state').props.children).toBe('dirty|fresh');
    await fireEvent.press(screen.getByText('Save'));
    await waitFor(() => expect(onSubmit).toHaveBeenCalledWith({ name: 'Iris', city: 'Lyon' }));
    await waitFor(() => expect(screen.getByTestId('state').props.children).toBe('clean|fresh'));
  });

  it('keeps the form dirty and shows the failure when saving throws', async () => {
    onSubmit.mockRejectedValueOnce(new Error('Server said no'));
    await render(<Harness />);
    await fireEvent.changeText(screen.getByLabelText('City'), 'Lyon');
    await fireEvent.press(screen.getByText('Save'));
    await waitFor(() => expect(screen.getByText('failed: Server said no')).toBeTruthy());
    expect(screen.getByTestId('state').props.children).toBe('dirty|fresh');
  });
});

describe('useAdminForm unsaved changes', () => {
  const leave = async () => {
    const preventDefault = jest.fn();
    await act(async () => {
      beforeRemove?.({ preventDefault, data: { action: { type: 'GO_BACK' } } });
    });
    return preventDefault;
  };

  it('lets a clean form navigate away', async () => {
    await render(<Harness />);
    expect(await leave()).not.toHaveBeenCalled();
  });

  it('blocks navigation while there are unsaved changes', async () => {
    await render(<Harness />);
    await fireEvent.changeText(screen.getByLabelText('City'), 'Lyon');
    expect(await leave()).toHaveBeenCalledTimes(1);
    // Nothing leaves until the person confirms.
    expect(mockDispatch).not.toHaveBeenCalled();
  });

  it('does not block navigation after a successful save', async () => {
    await render(<Harness />);
    await fireEvent.changeText(screen.getByLabelText('City'), 'Lyon');
    await fireEvent.press(screen.getByText('Save'));
    await waitFor(() => expect(screen.getByTestId('state').props.children).toBe('clean|fresh'));
    expect(await leave()).not.toHaveBeenCalled();
  });
});

describe('useUnsavedChangesGuard release', () => {
  // The editor releases, then re-renders (busy flag) before the navigator asks to remove the screen.
  function Releasing() {
    const [, setTick] = useState(0);
    const guard = useUnsavedChangesGuard(true);
    return (
      <Pressable
        accessibilityRole="button"
        onPress={() => {
          guard.release();
          setTick((n) => n + 1);
        }}
      >
        <Text>Release</Text>
      </Pressable>
    );
  }

  it('stays released across a re-render while the form is still dirty', async () => {
    await render(<Releasing />);
    await fireEvent.press(screen.getByText('Release'));
    const preventDefault = jest.fn();
    await act(async () => {
      beforeRemove?.({ preventDefault, data: { action: { type: 'REPLACE' } } });
    });
    expect(preventDefault).not.toHaveBeenCalled();
  });
});

describe('useAdminForm drafts', () => {
  it('saves the draft under the route and restores it on the next visit', async () => {
    const first = await render(<Harness />);
    await fireEvent.changeText(screen.getByLabelText('City'), 'Lyon');
    expect(adminDrafts.read('/admin/test')).toEqual({ name: 'Iris', city: 'Lyon' });
    await first.unmount();

    await render(<Harness />);
    expect(screen.getByLabelText('City').props.value).toBe('Lyon');
    expect(screen.getByTestId('state').props.children).toBe('dirty|restored');
  });

  it('keeps drafts of different routes apart', async () => {
    await render(<Harness route="/admin/other" />);
    await fireEvent.changeText(screen.getByLabelText('City'), 'Nice');
    expect(adminDrafts.read('/admin/test')).toBeNull();
    adminDrafts.clear('/admin/other');
  });

  it('drops the draft once the form is saved', async () => {
    await render(<Harness />);
    await fireEvent.changeText(screen.getByLabelText('City'), 'Lyon');
    await fireEvent.press(screen.getByText('Save'));
    await waitFor(() => expect(adminDrafts.read('/admin/test')).toBeNull());
  });

  it('ignores a draft that does not match the form fields', async () => {
    adminDrafts.write('/admin/test', { somethingElse: true });
    await render(<Harness />);
    expect(screen.getByTestId('state').props.children).toBe('clean|fresh');
  });

  it('works when session storage throws', async () => {
    const blocked = () => {
      throw new Error('blocked');
    };
    Object.defineProperty(globalThis, 'sessionStorage', {
      configurable: true,
      value: { getItem: blocked, setItem: blocked, removeItem: blocked },
    });
    await render(<Harness />);
    await fireEvent.changeText(screen.getByLabelText('City'), 'Lyon');
    expect(screen.getByLabelText('City').props.value).toBe('Lyon');
    await fireEvent.press(screen.getByText('Save'));
    await waitFor(() => expect(onSubmit).toHaveBeenCalled());
  });
});
