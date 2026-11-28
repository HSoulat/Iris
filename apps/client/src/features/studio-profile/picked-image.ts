/**
 * Keeps the preview URL of a picked image only as long as the image is in use. On web the file
 * picker makes a `blob:` URL with `URL.createObjectURL`; the browser holds the file in memory
 * until it is revoked, so the URL is revoked when the picked image is replaced, cleared, or its
 * screen goes away (feature 007, T095). Native picks are plain file URIs and need nothing.
 */
import { useEffect } from 'react';

import type { PickedImage } from './file-picker';

export function releasePickedImage(image: PickedImage | null): void {
  if (image?.file && image.uri?.startsWith('blob:')) URL.revokeObjectURL(image.uri);
}

/** Revoke the previous image's URL whenever `image` changes, and the last one on unmount. */
export function useReleasePickedImage(image: PickedImage | null): void {
  useEffect(() => () => releasePickedImage(image), [image]);
}
