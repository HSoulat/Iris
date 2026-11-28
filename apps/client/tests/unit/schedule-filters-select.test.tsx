import { beforeAll, beforeEach, describe, expect, it, jest } from '@jest/globals';
import { PortalHost } from '@rn-primitives/portal';
import { fireEvent, render, screen } from '@testing-library/react-native';

// Feature 010 US4 (T039): choosing a level or teacher writes the URL parameter. The real Select
// opens in a portal, so the ui Select is a light fake: each item calls the root's onValueChange
// with the same `{ value, label }` option the primitive reports.
const mockSetParams = jest.fn();
let mockParams: Record<string, string> = {};
type Option = { value: string; label: string } | undefined;

jest.mock('expo-router', () => ({
  router: { setParams: (p: unknown) => mockSetParams(p) },
  useLocalSearchParams: () => mockParams,
}));
jest.mock('../../src/ui/select', () => {
  const React = jest.requireActual<typeof import('react')>('react');
  const { Pressable, View, Text } =
    jest.requireActual<typeof import('react-native')>('react-native');
  const Ctx = React.createContext<{ change: (o: Option) => void; id: { current: string } }>({
    change: () => undefined,
    id: { current: '' },
  });
  return {
    Select: ({
      onValueChange,
      children,
    }: {
      onValueChange: (o: Option) => void;
      children: React.ReactNode;
    }) => {
      const id = React.useRef('');
      return <Ctx.Provider value={{ change: onValueChange, id }}>{children}</Ctx.Provider>;
    },
    // The trigger renders before the content, so it names the select its items belong to.
    SelectTrigger: ({ testID }: { testID: string }) => {
      React.useContext(Ctx).id.current = testID;
      return <View testID={testID} />;
    },
    SelectValue: () => null,
    SelectContent: ({ children }: { children: React.ReactNode }) => <>{children}</>,
    SelectItem: ({ value, label }: { value: string; label: string }) => {
      const { change, id } = React.useContext(Ctx);
      const testID = `${id.current}-option-${value || 'none'}`;
      return (
        <Pressable testID={testID} onPress={() => change({ value, label })}>
          <Text>{label}</Text>
        </Pressable>
      );
    },
  };
});

jest.mock('../../src/ui/popover', () => jest.requireActual('./support/fake-popover'));
jest.mock('../../src/ui/page-header', () => ({ useIsWide: () => true }));

import { initI18n } from '../../src/i18n';
import { ScheduleFilters } from '../../src/features/public-catalog/schedule-filters';

const levels = [{ id: 'l1', name: { fr: 'Débutant', en: 'Beginner' } }];
const teachers: [string, string][] = [['t1', 'Ada']];

async function renderOpen() {
  await render(
    <>
      <ScheduleFilters levels={levels} teachers={teachers} />
      <PortalHost />
    </>,
  );
  await fireEvent.press(screen.getByTestId('schedule-filters-button'));
}

describe('ScheduleFilters selects', () => {
  beforeAll(async () => {
    await initI18n('en');
  });
  beforeEach(() => {
    mockSetParams.mockClear();
    mockParams = {};
  });

  it('writes the chosen level, and the "all" choice removes it', async () => {
    await renderOpen();
    await fireEvent.press(screen.getByTestId('filter-level-option-l1'));
    expect(mockSetParams).toHaveBeenLastCalledWith({ level: 'l1' });
    await fireEvent.press(screen.getByTestId('filter-level-option-none'));
    expect(mockSetParams).toHaveBeenLastCalledWith({ level: undefined });
  });

  it('writes the chosen teacher, and the "all" choice removes it', async () => {
    await renderOpen();
    await fireEvent.press(screen.getByTestId('filter-teacher-option-t1'));
    expect(mockSetParams).toHaveBeenLastCalledWith({ teacher: 't1' });
    await fireEvent.press(screen.getByTestId('filter-teacher-option-none'));
    expect(mockSetParams).toHaveBeenLastCalledWith({ teacher: undefined });
  });

  it('labels the level choices with the localized name', async () => {
    await renderOpen();
    expect(screen.getByText('Beginner')).toBeTruthy();
    expect(screen.getByText('All levels')).toBeTruthy();
  });
});
