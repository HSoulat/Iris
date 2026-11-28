import { Redirect } from 'expo-router';

/** The class list moved to the week-grouped schedule (FR-011); old links still work. */
export default function ClassesRedirect() {
  return <Redirect href="/schedule" />;
}
