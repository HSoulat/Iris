/**
 * Light stand-in for `src/ui/popover` in Jest: the native primitive renders its content only
 * after the trigger reports a measured position, which react-test-renderer cannot provide.
 * Trigger and Close clone their single child (the `asChild` usage); Content shows while open.
 */
import * as React from 'react';

type Ctx = { open: boolean; set: (open: boolean) => void };
const PopoverContext = React.createContext<Ctx>({ open: false, set: () => undefined });

export function Popover({
  onOpenChange,
  children,
}: {
  onOpenChange?: (open: boolean) => void;
  children: React.ReactNode;
}) {
  const [open, setOpen] = React.useState(false);
  const set = (next: boolean) => {
    setOpen(next);
    onOpenChange?.(next);
  };
  return <PopoverContext.Provider value={{ open, set }}>{children}</PopoverContext.Provider>;
}

export function PopoverTrigger({ children }: { children: React.ReactElement<object> }) {
  const { open, set } = React.useContext(PopoverContext);
  return React.cloneElement(children, { onPress: () => set(!open) } as object);
}

export function PopoverClose({ children }: { children: React.ReactElement<object> }) {
  const { set } = React.useContext(PopoverContext);
  return React.cloneElement(children, { onPress: () => set(false) } as object);
}

export function PopoverContent({
  children,
  testID,
}: {
  children: React.ReactNode;
  testID?: string;
}) {
  const { open } = React.useContext(PopoverContext);
  const { View } = jest.requireActual<typeof import('react-native')>('react-native');
  return open ? <View testID={testID}>{children}</View> : null;
}
