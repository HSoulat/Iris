/**
 * DismissibleNotice (feature 007, FR-015): a message above a list that stays until the person
 * closes it, unlike a success toast that disappears after 5 s. Used for the skipped-rows result of
 * an attendance save. It is announced politely (`role="status"`) and has a labelled close button.
 */
import X from 'lucide-react-native/icons/x';
import { View } from 'react-native';

import { Button } from './button';
import { Icon } from './icon';
import { Text } from './text';

export function DismissibleNotice({
  title,
  lines,
  closeLabel,
  onClose,
}: {
  title: string;
  lines: string[];
  closeLabel: string;
  onClose: () => void;
}) {
  return (
    <View
      role="status"
      className="bg-card border-warning flex-row items-start gap-3 rounded-card border p-4"
    >
      <View className="flex-1 gap-1">
        <Text className="font-sans-semibold">{title}</Text>
        {lines.map((line) => (
          <Text key={line}>{line}</Text>
        ))}
      </View>
      <Button variant="ghost" size="icon" aria-label={closeLabel} onPress={onClose}>
        <Icon as={X} size={16} />
      </Button>
    </View>
  );
}
