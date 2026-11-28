import { beforeAll, describe, expect, it } from '@jest/globals';
import { render, screen } from '@testing-library/react-native';
import { Text } from 'react-native';

// react-aria (used by the gluestack core) probes `window.screen.orientation` when NODE_ENV is
// `test`, and jest-expo's native `window` has no `screen`. Give it one before the first import.
beforeAll(() => {
  const win = globalThis as unknown as { window?: { screen?: object } };
  if (win.window && !win.window.screen) win.window.screen = {};
});

// Feature 007, T146: only the gluestack table and action sheet remain (no src/ui counterpart).
// They render through the native (jest-expo) renderer with no NativeWind runtime.
describe('gluestack table and action sheet', () => {
  it('renders the table header and cells', async () => {
    const { Table, TableBody, TableData, TableHead, TableHeader, TableRow } =
      require('../../src/ui/gluestack/table') as typeof import('../../src/ui/gluestack/table');
    await render(
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>Name</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          <TableRow>
            <TableData>Vinyasa</TableData>
          </TableRow>
        </TableBody>
      </Table>,
    );
    expect(screen.getByText('Name')).toBeTruthy();
    expect(screen.getByText('Vinyasa')).toBeTruthy();
  });

  it('renders the action sheet items when open', async () => {
    const { Actionsheet, ActionsheetBackdrop, ActionsheetContent, ActionsheetItem } =
      require('../../src/ui/gluestack/actionsheet') as typeof import('../../src/ui/gluestack/actionsheet');
    const { GluestackProvider } =
      require('../../src/ui/gluestack/provider') as typeof import('../../src/ui/gluestack/provider');
    await render(
      <GluestackProvider>
        <Actionsheet isOpen onClose={() => undefined}>
          <ActionsheetBackdrop />
          <ActionsheetContent>
            <ActionsheetItem>
              <Text>Close</Text>
            </ActionsheetItem>
          </ActionsheetContent>
        </Actionsheet>
      </GluestackProvider>,
    );
    expect(await screen.findByText('Close')).toBeTruthy();
  });
});
