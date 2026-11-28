import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import { render } from '@testing-library/react-native';

// Feature 007 (T095): the blob: preview URL of a picked web image is revoked when the image is
// replaced, cleared, or its screen unmounts, so the browser can free the file.
import type { PickedImage } from '../../src/features/studio-profile/file-picker';
import { useReleasePickedImage } from '../../src/features/studio-profile/picked-image';

const revoke = jest.fn<(url: string) => void>();
const original = global.URL.revokeObjectURL;

function Holder({ image }: { image: PickedImage | null }) {
  useReleasePickedImage(image);
  return null;
}

const webImage = (n: number): PickedImage => ({
  uri: `blob:http://localhost/${n}`,
  type: 'image/png',
  size: 10,
  name: `${n}.png`,
  file: {} as File,
});

describe('useReleasePickedImage', () => {
  beforeEach(() => {
    revoke.mockReset();
    global.URL.revokeObjectURL = revoke;
  });
  afterEach(() => {
    global.URL.revokeObjectURL = original;
  });

  it('revokes the previous URL when the image is replaced, and the last one on unmount', async () => {
    const view = await render(<Holder image={webImage(1)} />);
    expect(revoke).not.toHaveBeenCalled();
    await view.rerender(<Holder image={webImage(2)} />);
    expect(revoke).toHaveBeenCalledTimes(1);
    expect(revoke).toHaveBeenLastCalledWith('blob:http://localhost/1');
    await view.unmount();
    expect(revoke).toHaveBeenCalledTimes(2);
    expect(revoke).toHaveBeenLastCalledWith('blob:http://localhost/2');
  });

  it('revokes the URL when the picked image is cleared', async () => {
    const image = webImage(3);
    const view = await render(<Holder image={image} />);
    await view.rerender(<Holder image={null} />);
    expect(revoke).toHaveBeenCalledWith('blob:http://localhost/3');
  });

  it('leaves native file URIs and images without a file alone', async () => {
    const native: PickedImage = {
      uri: 'file:///cache/a.png',
      type: 'image/png',
      size: 1,
      name: 'a',
    };
    const view = await render(<Holder image={native} />);
    await view.unmount();
    const blobOnly = await render(<Holder image={{ ...webImage(4), file: undefined }} />);
    await blobOnly.unmount();
    expect(revoke).not.toHaveBeenCalled();
  });
});
