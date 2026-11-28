import { Redirect } from 'expo-router';

/** Old address of the look editor (T113): it moved to its own menu entry. */
export default function AppearanceRedirect() {
  return <Redirect href="/admin/appearance" />;
}
