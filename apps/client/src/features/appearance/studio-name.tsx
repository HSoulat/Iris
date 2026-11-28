/**
 * The studio's name as visible text. While the name is unknown (`''`) a skeleton of the same
 * line height holds its place, so the name arriving does not shift the layout (FR-059).
 */
import { Skeleton } from '../../ui/skeleton';
import { Text } from '../../ui/text';
import { cn } from '../../ui/utils';

export function StudioNameText({
  name,
  className,
  skeletonClassName = 'h-8 w-32',
  numberOfLines,
  settled = false,
}: {
  name: string;
  className?: string;
  /** Size of the placeholder: match the line height of `className`. */
  skeletonClassName?: string;
  numberOfLines?: number;
  /** The studio data finished loading: an unknown name then renders nothing, not a skeleton. */
  settled?: boolean;
}) {
  if (!name && settled) return null;
  if (!name)
    return <Skeleton testID="studio-name-skeleton" className={cn('rounded', skeletonClassName)} />;
  return (
    <Text numberOfLines={numberOfLines} className={className}>
      {name}
    </Text>
  );
}
