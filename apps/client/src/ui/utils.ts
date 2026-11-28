/**
 * utils: copied from React Native Reusables, Uniwind registry
 * (github.com/founded-labs/react-native-reusables@385834c, MIT). No local changes.
 */
import { type ClassValue, clsx } from 'clsx';
import { twMerge } from 'tailwind-merge';

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}
