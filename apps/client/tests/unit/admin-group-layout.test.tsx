import { describe, expect, it, jest } from '@jest/globals';
import { render, screen } from '@testing-library/react-native';

// Feature 007 T034 k3s bugs (2) and (4): the root Stack registers `(admin)`, so the group needs
// its own layout. Without it the route is `(admin)/admin`, which the Stack does not match: every
// admin page gets the default header ("(admin)/admin") and a direct load of a deep link falls
// back to `/admin`. The group layout is a bare Slot (the admin shell draws its own header and
// guards), like the other groups.
jest.mock('expo-router', () => {
  const { Text } = jest.requireActual<typeof import('react-native')>('react-native');
  return { Slot: () => <Text>group-slot</Text> };
});

describe('(admin) group layout', () => {
  it('exists and renders only the matched child route', async () => {
    const Layout = require('../../app/(admin)/_layout').default as () => React.ReactElement;
    await render(<Layout />);
    expect(screen.getByText('group-slot')).toBeTruthy();
  });
});
