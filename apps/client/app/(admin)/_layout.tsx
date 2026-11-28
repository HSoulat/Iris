import { Slot } from 'expo-router';

/**
 * The `(admin)` group. The root Stack registers it by name and hides its header; without this
 * layout the route is `(admin)/admin`, which that entry does not match (a default header on
 * every admin page, and direct links lost their path). The shell and guards live in `admin/_layout`.
 */
export default function AdminGroupLayout() {
  return <Slot />;
}
