/**
 * Image panel of the rich-text editor (feature 007, FR-027a/b): choose a file, give the French
 * alternative text (required) and the English one (optional, only while English is on), and
 * upload through the existing multipart route. Focus goes to the French alt field when the panel
 * opens; the editor returns it to the text on close. Each refusal has its own message, and the
 * text being edited is never touched by a failed upload.
 *
 * The panel renders inline (`role="dialog"` region above the text) rather than in a portal, so
 * it keeps the reading order and works the same on web and Android.
 */
import { ApiError, type Media } from '@iris/api-client';
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { View } from 'react-native';

import { Button } from '../../ui/button';
import { Input } from '../../ui/input';
import { Label } from '../../ui/label';
import { Text } from '../../ui/text';
import { presentationClient } from '../studio-profile/api';
import { FilePicker, type PickedImage } from '../studio-profile/file-picker';
import { ACCEPTED_TYPES, MAX_IMAGE_BYTES } from '../studio-profile/image-rules';
import { useReleasePickedImage } from '../studio-profile/picked-image';

export interface UploadedImage {
  media: Media;
  altFr: string;
  altEn: string;
}

type UploadProblem = 'wrongType' | 'tooLarge' | 'unreadable' | 'dimensions' | 'failed';

/** The problem a picked file would be refused with before it is sent, if any. */
export function pickProblem(file: { type?: string; size?: number }): UploadProblem | null {
  if (!file.type || !(ACCEPTED_TYPES as readonly string[]).includes(file.type)) return 'wrongType';
  if (!file.size) return 'unreadable';
  if (file.size > MAX_IMAGE_BYTES) return 'tooLarge';
  return null;
}

/** The message for a refused upload; the server's limit is authoritative (FR-027a). */
export function uploadProblem(error: unknown): UploadProblem | 'altRequired' {
  if (!(error instanceof ApiError)) return 'failed';
  switch (error.code) {
    case 'media.too_large':
      return 'tooLarge';
    case 'media.type':
      // The file looked like an accepted image but could not be decoded as one.
      return 'unreadable';
    case 'media.dimensions':
      return 'dimensions';
    case 'media.alt_text_required':
      return 'altRequired';
    default:
      return 'failed';
  }
}

export function ImageDialog({
  showEnglish,
  onUploaded,
  onCancel,
}: {
  showEnglish: boolean;
  onUploaded: (image: UploadedImage) => void;
  onCancel: () => void;
}) {
  const { t } = useTranslation();
  const [picked, setPicked] = useState<PickedImage | null>(null);
  useReleasePickedImage(picked);
  const [altFr, setAltFr] = useState('');
  const [altEn, setAltEn] = useState('');
  const [fileError, setFileError] = useState<UploadProblem | null>(null);
  const [altError, setAltError] = useState(false);
  const [busy, setBusy] = useState(false);
  const altFrRef = useRef<{ focus?: () => void } | null>(null);

  useEffect(() => {
    altFrRef.current?.focus?.();
  }, []);

  const pick = (file: PickedImage) => {
    const problem = pickProblem(file);
    setFileError(problem);
    setPicked(problem ? null : file);
  };

  const submit = async () => {
    if (!picked) {
      setFileError('unreadable');
      return;
    }
    if (!altFr.trim()) {
      setAltError(true);
      altFrRef.current?.focus?.();
      return;
    }
    setBusy(true);
    setFileError(null);
    setAltError(false);
    try {
      const media = await presentationClient().uploadMedia({
        file: picked.file ?? { uri: picked.uri, name: picked.name, type: picked.type },
        fileName: picked.name,
        altText: altFr.trim(),
        altTextEn: altEn.trim() || undefined,
      });
      onUploaded({ media, altFr: altFr.trim(), altEn: altEn.trim() });
    } catch (failure: unknown) {
      const problem = uploadProblem(failure);
      if (problem === 'altRequired') setAltError(true);
      else setFileError(problem);
    } finally {
      setBusy(false);
    }
  };

  return (
    <View
      testID="image-dialog"
      role="dialog"
      aria-labelledby="rich-text-image-title"
      accessibilityLabel={t('richText.image.title')}
      className="bg-card border-divider gap-3 rounded-card border p-4"
    >
      <Text nativeID="rich-text-image-title" className="font-sans-semibold">
        {t('richText.image.title')}
      </Text>
      <View className="gap-2">
        <Label nativeID="rich-text-alt-fr">
          {t('richText.image.altFr')} <Text className="text-danger">*</Text>
        </Label>
        <Input
          ref={(node) => {
            altFrRef.current = node as unknown as { focus?: () => void } | null;
          }}
          testID="image-alt-fr"
          aria-labelledby="rich-text-alt-fr"
          accessibilityLabel={t('richText.image.altFr')}
          aria-required
          aria-invalid={altError}
          maxLength={250}
          value={altFr}
          onChangeText={(value) => {
            setAltFr(value);
            if (value.trim()) setAltError(false);
          }}
        />
        {altError ? (
          <Text role="alert" className="text-danger" testID="image-alt-error">
            {t('richText.image.altRequired')}
          </Text>
        ) : null}
      </View>
      {showEnglish ? (
        <View className="gap-2">
          <Label nativeID="rich-text-alt-en">{t('richText.image.altEn')}</Label>
          <Input
            testID="image-alt-en"
            aria-labelledby="rich-text-alt-en"
            accessibilityLabel={t('richText.image.altEn')}
            maxLength={250}
            value={altEn}
            onChangeText={setAltEn}
          />
          <Text variant="muted">{t('richText.image.altEnHelp')}</Text>
        </View>
      ) : null}
      <View className="gap-2">
        <View className="flex-row flex-wrap items-center gap-2">
          <FilePicker label={t('richText.image.choose')} disabled={busy} onPick={pick} />
          {picked ? <Text>{picked.name}</Text> : null}
        </View>
        <Text variant="muted">{t('richText.image.help')}</Text>
        {fileError ? (
          <Text role="alert" className="text-danger" testID="image-file-error">
            {t(`richText.upload.${fileError}`)}
          </Text>
        ) : null}
      </View>
      <View className="flex-row flex-wrap gap-2">
        <Button disabled={busy} onPress={() => void submit()} testID="image-insert">
          <Text>{t('richText.image.insert')}</Text>
        </Button>
        <Button variant="outline" disabled={busy} onPress={onCancel} testID="image-cancel">
          <Text>{t('richText.cancel')}</Text>
        </Button>
      </View>
    </View>
  );
}
