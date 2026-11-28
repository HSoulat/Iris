// A light fake of the ui Select: items call the root's onValueChange like the primitive does.
// Items get the testID `${trigger testID}-option-${value}`.
import { createContext, useContext, useRef, type ReactNode } from 'react';
import { Pressable, Text, View } from 'react-native';

type Option = { value: string; label: string } | undefined;
const Ctx = createContext<{ change: (o: Option) => void; id: { current: string } }>({
  change: () => undefined,
  id: { current: '' },
});

export const Select = ({
  onValueChange,
  children,
}: {
  onValueChange: (o: Option) => void;
  children: ReactNode;
}) => {
  const id = useRef('');
  return <Ctx.Provider value={{ change: onValueChange, id }}>{children}</Ctx.Provider>;
};
export const SelectTrigger = ({ testID }: { testID: string }) => {
  useContext(Ctx).id.current = testID;
  return <View testID={testID} />;
};
export const SelectValue = () => null;
export const SelectContent = ({ children }: { children: ReactNode }) => <>{children}</>;
export const SelectItem = ({ value, label }: { value: string; label: string }) => {
  const { change, id } = useContext(Ctx);
  return (
    <Pressable testID={`${id.current}-option-${value}`} onPress={() => change({ value, label })}>
      <Text>{label}</Text>
    </Pressable>
  );
};
