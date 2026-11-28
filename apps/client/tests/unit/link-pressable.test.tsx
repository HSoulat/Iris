import { describe, expect, it, jest } from '@jest/globals';
import { fireEvent, render, screen } from '@testing-library/react-native';
import { Text } from 'react-native';
import { Button } from '../../src/ui/button';
import { LinkPressable } from '../../src/ui/link-pressable';

// T061 (FR-081): <Link asChild> injects onClick on web; react-native-web's Pressable would
// override it, so a click became a full page load. The wrappers must route a press to onClick.
describe.each([
  ['LinkPressable', LinkPressable],
  ['Button', Button],
])('%s as a Link child', (_name, Component) => {
  it('calls only onClick when the Link provides one', async () => {
    const onClick = jest.fn();
    const onPress = jest.fn();
    await render(
      <Component testID="c" onClick={onClick} onPress={onPress}>
        <Text>Go</Text>
      </Component>,
    );
    await fireEvent.press(screen.getByTestId('c'));
    expect(onClick).toHaveBeenCalledTimes(1);
    expect(onPress).not.toHaveBeenCalled();
  });

  it('calls onPress when there is no onClick', async () => {
    const onPress = jest.fn();
    await render(
      <Component testID="c" onPress={onPress}>
        <Text>Go</Text>
      </Component>,
    );
    await fireEvent.press(screen.getByTestId('c'));
    expect(onPress).toHaveBeenCalledTimes(1);
  });
});
