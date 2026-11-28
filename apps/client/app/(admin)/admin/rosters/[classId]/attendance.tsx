import { Redirect, useLocalSearchParams, type Href } from 'expo-router';

/**
 * The attendance tab no longer exists (feature 012): the class's list shows the roster and the
 * attendance together. Old links and bookmarks land on it.
 */
export default function AttendanceRedirect() {
  const { classId } = useLocalSearchParams<{ classId: string }>();
  return <Redirect href={`/admin/rosters/${classId}` as Href} />;
}
