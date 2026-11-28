/** What the studio accepts as an image upload (FR-030); the server checks again. */
export const ACCEPTED_TYPES = ['image/jpeg', 'image/png', 'image/webp'] as const;
export const MAX_IMAGE_BYTES = 5 * 1024 * 1024;

/** The problem code a file would be refused with, or null when it looks acceptable. */
export function imageProblem(file: { type?: string; size?: number }): string | null {
  if (file.type && !(ACCEPTED_TYPES as readonly string[]).includes(file.type)) return 'media.type';
  if ((file.size ?? 0) > MAX_IMAGE_BYTES) return 'media.too_large';
  return null;
}
