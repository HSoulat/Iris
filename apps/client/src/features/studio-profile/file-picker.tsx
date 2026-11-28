/**
 * Choosing an image. Web opens the browser's file dialog; Android opens the system photo picker
 * through expo-image-picker. Both report the same `{uri, type, size}` shape (feature 007, T093).
 */
import * as ImagePicker from 'expo-image-picker';
import { createElement, useRef } from 'react';
import { Platform } from 'react-native';

import { Button } from '../../ui/button';
import { Text } from '../../ui/text';
import { ACCEPTED_TYPES } from './image-rules';

/** An image chosen on either platform. `file` is set on web, where the browser gives a `File`. */
export interface PickedImage {
  uri: string;
  type: string;
  size: number;
  name: string;
  file?: File;
}

export function FilePicker({
  label,
  disabled,
  onPick,
}: {
  label: string;
  disabled?: boolean;
  onPick: (image: PickedImage) => void;
}) {
  const input = useRef<HTMLInputElement | null>(null);
  if (Platform.OS !== 'web') {
    const choose = async () => {
      const result = await ImagePicker.launchImageLibraryAsync({
        mediaTypes: ['images'],
        allowsMultipleSelection: false,
        quality: 1,
      });
      const asset = result.canceled ? undefined : result.assets?.[0];
      if (!asset) return;
      onPick({
        uri: asset.uri,
        type: asset.mimeType ?? '',
        size: asset.fileSize ?? 0,
        name: asset.fileName ?? asset.uri.split('/').pop() ?? 'image',
      });
    };
    return (
      <Button variant="outline" disabled={disabled} onPress={() => void choose()}>
        <Text>{label}</Text>
      </Button>
    );
  }
  return (
    <>
      {createElement('input', {
        ref: input,
        type: 'file',
        accept: ACCEPTED_TYPES.join(','),
        'aria-hidden': true,
        tabIndex: -1,
        style: { display: 'none' },
        onChange: (event: { target: HTMLInputElement }) => {
          const file = event.target.files?.[0];
          event.target.value = '';
          if (file)
            onPick({
              uri: URL.createObjectURL(file),
              type: file.type,
              size: file.size,
              name: file.name,
              file,
            });
        },
      })}
      <Button variant="outline" disabled={disabled} onPress={() => input.current?.click()}>
        <Text>{label}</Text>
      </Button>
    </>
  );
}
