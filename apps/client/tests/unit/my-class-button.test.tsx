import { beforeAll, beforeEach, describe, expect, it, jest } from '@jest/globals';
import { configure, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { ApiError } from '@iris/api-client';

// Feature 012 T020 (US2, FR-006..FR-008): the "My class" header button. The teacher client is an
// in-memory fake; the router is a spy; the toast is real (inside its provider).
const mockPush = jest.fn();
const mockGetMyCurrentClass = jest.fn<() => Promise<unknown>>();
let mockWide = true;
let mockSession: { status: string; user?: { id?: string; roles: string[] } } = {
  status: 'signed-in',
  user: { id: 'u1', roles: ['professor'] },
};

jest.mock('expo-router', () => ({ router: { push: (href: unknown) => mockPush(href) } }));
jest.mock('../../src/features/auth/current-user', () => ({ useSession: () => mockSession }));
jest.mock('../../src/ui/page-header', () => ({ useIsWide: () => mockWide }));
jest.mock('../../src/features/teacher/api', () => ({
  teacherClient: () => ({ getMyCurrentClass: () => mockGetMyCurrentClass() }),
}));

import { initI18n } from '../../src/i18n';
import { MyClassButton } from '../../src/features/teacher/my-class-button';
import { ToastProvider } from '../../src/ui/toast';

const renderButton = () =>
  render(
    <ToastProvider closeLabel="Close">
      <MyClassButton />
    </ToastProvider>,
  );

beforeAll(async () => {
  configure({ defaultIncludeHiddenElements: true });
  await initI18n('en');
});

beforeEach(() => {
  jest.clearAllMocks();
  mockWide = true;
  mockSession = { status: 'signed-in', user: { id: 'u1', roles: ['professor'] } };
});

describe('MyClassButton visibility', () => {
  it('is hidden when signed out', async () => {
    mockSession = { status: 'signed-out' };
    await renderButton();
    expect(screen.queryByTestId('my-class-button')).toBeNull();
  });

  it('is hidden for a student', async () => {
    mockSession = { status: 'signed-in', user: { id: 'u1', roles: ['student'] } };
    await renderButton();
    expect(screen.queryByTestId('my-class-button')).toBeNull();
  });

  it('is hidden for an owner without the professor role', async () => {
    mockSession = { status: 'signed-in', user: { id: 'u1', roles: ['owner'] } };
    await renderButton();
    expect(screen.queryByTestId('my-class-button')).toBeNull();
  });

  it('is shown for a professor, and for a professor who is also a student', async () => {
    await renderButton();
    expect(screen.getByTestId('my-class-button')).toBeTruthy();
    mockSession = { status: 'signed-in', user: { id: 'u1', roles: ['professor', 'student'] } };
    await renderButton();
    expect(screen.getAllByTestId('my-class-button').length).toBeGreaterThan(0);
  });
});

describe('MyClassButton look', () => {
  it('has the accessible label and a 44 px target, with its text only when wide', async () => {
    await renderButton();
    const button = screen.getByTestId('my-class-button');
    expect(button.props.accessibilityLabel).toBe(
      'My class: open the attendance of my current class',
    );
    expect(String(button.props.className)).toContain('h-11');
    expect(screen.getByText('My class')).toBeTruthy();
  });

  it('is icon only on a narrow screen, at least 44 px wide', async () => {
    mockWide = false;
    await renderButton();
    expect(screen.queryByText('My class')).toBeNull();
    expect(String(screen.getByTestId('my-class-button').props.className)).toContain('w-[44px]');
  });
});

describe('MyClassButton press', () => {
  it('opens the class returned by the server', async () => {
    mockGetMyCurrentClass.mockResolvedValue({ outcome: 'in_progress', class: { id: 'c1' } });
    await renderButton();
    await fireEvent.press(screen.getByTestId('my-class-button'));
    await waitFor(() => expect(mockPush).toHaveBeenCalledWith('/admin/rosters/c1'));
  });

  it.each([
    ['none', () => Promise.resolve({ outcome: 'none', class: null })],
    ['401', () => Promise.reject(new ApiError('no', 401))],
    ['403', () => Promise.reject(new ApiError('no', 403))],
  ])('opens the class list on %s', async (_name, answer) => {
    mockGetMyCurrentClass.mockImplementation(answer);
    await renderButton();
    await fireEvent.press(screen.getByTestId('my-class-button'));
    await waitFor(() => expect(mockPush).toHaveBeenCalledWith('/admin/rosters'));
  });

  it.each([
    ['network error', () => Promise.reject(new TypeError('offline'))],
    ['5xx', () => Promise.reject(new ApiError('boom', 503))],
  ])('shows a toast with an action to the list on %s', async (_name, answer) => {
    mockGetMyCurrentClass.mockImplementation(answer);
    await renderButton();
    await fireEvent.press(screen.getByTestId('my-class-button'));
    expect(await screen.findByText("We couldn't find your class.")).toBeTruthy();
    expect(mockPush).not.toHaveBeenCalled();
    await fireEvent.press(screen.getByText('Open my classes'));
    expect(mockPush).toHaveBeenCalledWith('/admin/rosters');
  });

  it('is busy while the lookup runs', async () => {
    let finish: (value: unknown) => void = () => undefined;
    mockGetMyCurrentClass.mockImplementation(() => new Promise((resolve) => (finish = resolve)));
    await renderButton();
    await fireEvent.press(screen.getByTestId('my-class-button'));
    await waitFor(() =>
      expect(screen.getByTestId('my-class-button').props.accessibilityState).toMatchObject({
        busy: true,
      }),
    );
    finish({ outcome: 'none', class: null });
    await waitFor(() => expect(mockPush).toHaveBeenCalledWith('/admin/rosters'));
  });
});
