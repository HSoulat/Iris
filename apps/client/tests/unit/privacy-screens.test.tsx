import { beforeAll, beforeEach, describe, expect, it, jest } from '@jest/globals';
import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { ApiError } from '@iris/api-client';

// Feature 002 (T142, FR-059 to FR-063): data export buttons, account deletion phrase per
// language, the agreement gate redirect, and the owner's agreement editor with stale drafts.
const mockReplace = jest.fn();
const mockSignOut = jest.fn<() => Promise<void>>();
const mockClearSession = jest.fn();
let mockPath = '/bookings';
let mockSession: unknown = {
  status: 'signed-in',
  user: { id: 'u1', displayName: 'Lou', email: 'lou@example.test', roles: ['student'] },
};

jest.mock('expo-router', () => ({
  router: { replace: (href: string) => mockReplace(href), push: jest.fn(), back: jest.fn() },
  Redirect: ({ href }: { href: string }) => {
    const { Text } = jest.requireActual<typeof import('react-native')>('react-native');
    return <Text>{`redirect:${typeof href === 'string' ? href : 'other'}`}</Text>;
  },
  Slot: () => {
    const { Text } = jest.requireActual<typeof import('react-native')>('react-native');
    return <Text>student-content</Text>;
  },
  Navigator: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  usePathname: () => mockPath,
  useGlobalSearchParams: () => ({}),
  useNavigation: () => null,
}));
jest.mock('../../src/features/auth/current-user', () => ({
  useSession: () => mockSession,
  clearSession: () => mockClearSession(),
  refreshSession: jest.fn(),
}));
jest.mock('../../src/features/auth/session', () => ({ signOut: () => mockSignOut() }));
jest.mock('../../src/features/public-catalog/public-shell', () => ({
  PublicShell: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));
jest.mock('../../src/features/privacy/api', () => ({
  privacyClient: jest.fn(),
  adminPrivacyClient: jest.fn(),
}));

import StudentLayout from '../../app/(student)/_layout';
import { AgreementEditor } from '../../src/features/privacy/agreement-editor';
import {
  notifyAgreementRequired,
  onAgreementRequired,
  setAgreementRequiredHandler,
} from '../../src/features/privacy/agreement-gate';
import { DataExportScreen } from '../../src/features/privacy/data-export-screen';
import { DeleteAccountScreen } from '../../src/features/privacy/delete-account-screen';
import { deletionPhrase } from '../../src/features/privacy/problem-messages';
import { initI18n } from '../../src/i18n';
import { setLanguage } from '../../src/preferences/language';
import type { KeyValueStorage } from '../../src/preferences/storage';

const memory: KeyValueStorage = { getItem: () => null, setItem: () => undefined };

beforeAll(async () => {
  await initI18n('fr');
});
beforeEach(async () => {
  await setLanguage('en', memory);
  mockReplace.mockReset();
  mockSignOut.mockReset().mockResolvedValue(undefined);
  mockClearSession.mockReset();
  mockPath = '/bookings';
  mockSession = {
    status: 'signed-in',
    user: { id: 'u1', displayName: 'Lou', email: 'lou@example.test', roles: ['student'] },
  };
});

describe('agreement gate', () => {
  it('reports a 428 from any fetch and passes other responses through', async () => {
    const handler = jest.fn();
    setAgreementRequiredHandler(handler);
    const gated = (status: number) =>
      onAgreementRequired((async () => new Response('{}', { status })) as typeof fetch);
    await gated(200)('https://api.test/x');
    expect(handler).not.toHaveBeenCalled();
    const response = await gated(428)('https://api.test/x');
    expect(response.status).toBe(428);
    expect(handler).toHaveBeenCalledTimes(1);
    setAgreementRequiredHandler(null);
    expect(() => notifyAgreementRequired()).not.toThrow();
  });

  it('redirects every student route to /agreement while acceptance is required', async () => {
    mockSession = {
      status: 'signed-in',
      user: { id: 'u1', roles: ['student'], agreementAcceptanceRequired: true },
    };
    await render(<StudentLayout />);
    expect(screen.getByText('redirect:/agreement')).toBeTruthy();
  });

  it('keeps the agreement screen itself reachable, and other routes once accepted', async () => {
    mockSession = {
      status: 'signed-in',
      user: { id: 'u1', roles: ['student'], agreementAcceptanceRequired: true },
    };
    mockPath = '/agreement';
    await render(<StudentLayout />);
    expect(screen.getByText('student-content')).toBeTruthy();
  });

  it('lets a student who owes nothing through', async () => {
    await render(<StudentLayout />);
    expect(screen.getByText('student-content')).toBeTruthy();
  });
});

describe('data export', () => {
  it('starts the PDF and the JSON download', async () => {
    const download = jest.fn<(f: 'pdf' | 'json') => Promise<void>>().mockResolvedValue(undefined);
    await render(<DataExportScreen download={download} />);
    await fireEvent.press(screen.getByText('Download a readable document (PDF)'));
    await waitFor(() => expect(download).toHaveBeenCalledWith('pdf'));
    await fireEvent.press(screen.getByText('Download a machine-readable file (JSON)'));
    await waitFor(() => expect(download).toHaveBeenCalledWith('json'));
  });

  it('shows translated messages for a rate limit, never the server text', async () => {
    const download = jest
      .fn<() => Promise<void>>()
      .mockRejectedValue(
        new ApiError('Too many requests', 429, { code: 'privacy.export_rate_limited' }),
      );
    await render(<DataExportScreen download={download} />);
    await fireEvent.press(screen.getByText('Download a readable document (PDF)'));
    await waitFor(() => expect(screen.getByText(/download limit/)).toBeTruthy());
    expect(screen.queryByText(/Too many requests/)).toBeNull();
  });

  it('falls back to a generic message for an unknown code', async () => {
    const download = jest.fn<() => Promise<void>>().mockRejectedValue(new ApiError('x', 503, {}));
    await render(<DataExportScreen download={download} />);
    await fireEvent.press(screen.getByText('Download a machine-readable file (JSON)'));
    await waitFor(() => expect(screen.getByText(/Something went wrong/)).toBeTruthy());
  });
});

describe('account deletion', () => {
  it('uses the phrase of each language', () => {
    expect(deletionPhrase('fr')).toBe('SUPPRIMER');
    expect(deletionPhrase('en')).toBe('DELETE');
  });

  it('lists every consequence and needs the English phrase in English', async () => {
    const remove = jest.fn<(p: string) => Promise<void>>().mockResolvedValue(undefined);
    await render(<DeleteAccountScreen remove={remove} />);
    expect(screen.getByText(/upcoming bookings are cancelled/)).toBeTruthy();
    expect(screen.getByText(/Remaining pass sessions are lost/)).toBeTruthy();
    expect(screen.getByText(/10 years/)).toBeTruthy();
    const confirm = screen.getAllByText('Delete my account').at(-1)!;
    await fireEvent.changeText(screen.getByLabelText('Confirmation phrase'), 'SUPPRIMER');
    await fireEvent.press(confirm);
    expect(remove).not.toHaveBeenCalled();
    await fireEvent.changeText(screen.getByLabelText('Confirmation phrase'), 'DELETE');
    await fireEvent.press(screen.getAllByText('Delete my account').at(-1)!);
    await waitFor(() => expect(remove).toHaveBeenCalledWith('DELETE'));
    await waitFor(() => expect(mockClearSession).toHaveBeenCalled());
    expect(mockSignOut).toHaveBeenCalled();
    expect(mockReplace).toHaveBeenCalledWith('/');
  });

  it('needs SUPPRIMER in French', async () => {
    await setLanguage('fr', memory);
    const remove = jest.fn<(p: string) => Promise<void>>().mockResolvedValue(undefined);
    await render(<DeleteAccountScreen remove={remove} />);
    await fireEvent.changeText(screen.getByLabelText('Phrase de confirmation'), 'DELETE');
    await fireEvent.press(screen.getAllByText('Supprimer mon compte').at(-1)!);
    expect(remove).not.toHaveBeenCalled();
    await fireEvent.changeText(screen.getByLabelText('Phrase de confirmation'), 'SUPPRIMER');
    await fireEvent.press(screen.getAllByText('Supprimer mon compte').at(-1)!);
    await waitFor(() => expect(remove).toHaveBeenCalledWith('SUPPRIMER'));
  });

  it('shows a translated refusal and stays signed in', async () => {
    const remove = jest
      .fn<(p: string) => Promise<void>>()
      .mockRejectedValue(new ApiError('no', 422, { code: 'privacy.deletion_phrase_invalid' }));
    await render(<DeleteAccountScreen remove={remove} />);
    await fireEvent.changeText(screen.getByLabelText('Confirmation phrase'), 'DELETE');
    await fireEvent.press(screen.getAllByText('Delete my account').at(-1)!);
    await waitFor(() => expect(screen.getByText(/phrase does not match/)).toBeTruthy());
    expect(mockSignOut).not.toHaveBeenCalled();
  });

  it('offers no deletion to an owner or professor', async () => {
    mockSession = {
      status: 'signed-in',
      user: { id: 'o', displayName: 'O', email: 'o@example.test', roles: ['owner'] },
    };
    await render(<DeleteAccountScreen remove={jest.fn<(p: string) => Promise<void>>()} />);
    expect(screen.getByText(/cannot delete their account here/)).toBeTruthy();
    expect(screen.queryByLabelText('Confirmation phrase')).toBeNull();
  });
});

describe('agreement editor', () => {
  const version = (n: number, fr: string) => ({
    version: n,
    state: 'draft' as const,
    terms: { fr, en: 'Terms' },
    privacy: { fr: 'Confidentialité', en: 'Privacy' },
    publishedAt: null,
  });

  function fakeClient(save: jest.Mock<(...a: never[]) => Promise<unknown>>) {
    const get = jest
      .fn<() => Promise<unknown>>()
      .mockResolvedValueOnce({ draft: version(2, 'Conditions'), etag: '"e1"' })
      .mockResolvedValue({ draft: version(2, 'Conditions des autres'), etag: '"e2"' });
    return {
      get,
      client: () => ({ getAgreementDraft: get, saveAgreementDraft: save }) as never,
    };
  }

  it('saves with the ETag it read', async () => {
    const save = jest.fn<(...a: never[]) => Promise<unknown>>().mockResolvedValue({
      draft: version(2, 'Conditions!'),
      etag: '"e3"',
    });
    const { client } = fakeClient(save);
    await render(<AgreementEditor client={client} />);
    await waitFor(() => expect(screen.getByDisplayValue('Conditions')).toBeTruthy());
    await fireEvent.changeText(screen.getByDisplayValue('Conditions'), 'Conditions!');
    await fireEvent.press(screen.getByText('Save draft'));
    await waitFor(() => expect(save).toHaveBeenCalled());
    expect((save.mock.calls[0] as unknown[])[1]).toBe('"e1"');
    await waitFor(() => expect(screen.getByText('The draft is saved.')).toBeTruthy());
  });

  it('on a stale draft keeps the text, blocks saving, and can load the latest', async () => {
    const save = jest
      .fn<(...a: never[]) => Promise<unknown>>()
      .mockRejectedValue(new ApiError('stale', 412, { code: 'agreement.draft_stale' }));
    const { client } = fakeClient(save);
    await render(<AgreementEditor client={client} />);
    await waitFor(() => expect(screen.getByDisplayValue('Conditions')).toBeTruthy());
    await fireEvent.changeText(screen.getByDisplayValue('Conditions'), 'Mes conditions');
    await fireEvent.press(screen.getByText('Save draft'));
    await waitFor(() => expect(screen.getByTestId('stale-draft')).toBeTruthy());
    expect(screen.getByDisplayValue('Mes conditions')).toBeTruthy();
    await fireEvent.press(screen.getByText('Load the latest draft (discard my text)'));
    await waitFor(() => expect(screen.getByDisplayValue('Conditions des autres')).toBeTruthy());
    expect(screen.queryByTestId('stale-draft')).toBeNull();
  });

  it('on a stale draft can keep the typed text and save again with the new ETag', async () => {
    const save = jest
      .fn<(...a: never[]) => Promise<unknown>>()
      .mockRejectedValueOnce(new ApiError('stale', 412, { code: 'agreement.draft_stale' }))
      .mockResolvedValue({ draft: version(2, 'Mes conditions'), etag: '"e4"' });
    const { client } = fakeClient(save);
    await render(<AgreementEditor client={client} />);
    await waitFor(() => expect(screen.getByDisplayValue('Conditions')).toBeTruthy());
    await fireEvent.changeText(screen.getByDisplayValue('Conditions'), 'Mes conditions');
    await fireEvent.press(screen.getByText('Save draft'));
    await waitFor(() => expect(screen.getByTestId('stale-draft')).toBeTruthy());
    await fireEvent.press(screen.getByText('Keep my text and replace the latest draft'));
    await waitFor(() => expect(screen.queryByTestId('stale-draft')).toBeNull());
    await fireEvent.press(screen.getByText('Save draft'));
    await waitFor(() => expect(save).toHaveBeenCalledTimes(2));
    expect((save.mock.calls[1] as unknown[])[1]).toBe('"e2"');
  });

  it('discards typed changes with Discard changes and asks to save before publishing', async () => {
    const save = jest.fn<(...a: never[]) => Promise<unknown>>();
    const { client } = fakeClient(save);
    await render(<AgreementEditor client={client} />);
    await waitFor(() => expect(screen.getByDisplayValue('Conditions')).toBeTruthy());
    await fireEvent.changeText(screen.getByDisplayValue('Conditions'), 'Autre');
    expect(screen.getByText('Save the draft before publishing.')).toBeTruthy();
    await fireEvent.press(screen.getByText('Discard changes'));
    await waitFor(() => expect(screen.getByDisplayValue('Conditions')).toBeTruthy());
    expect(save).not.toHaveBeenCalled();
  });
});
