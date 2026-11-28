/**
 * Upload one image with its alternative text (FR-030). Alt text in French is required, English
 * is optional. Refused uploads show a translated message naming the accepted formats and the
 * 5 MB limit; the previous image stays.
 */
import { mediaUrl, type Media } from '@iris/api-client';
import { Image } from 'expo-image';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { View } from 'react-native';

import { useContentLanguages } from '../../i18n/content-languages';
import { apiBaseUrl } from '../../config/api-base-url';
import { Button } from '../../ui/button';
import { Input } from '../../ui/input';
import { Label } from '../../ui/label';
import { Text } from '../../ui/text';
import { presentationClient } from './api';
import { FilePicker, type PickedImage } from './file-picker';
import { imageProblem } from './image-rules';
import { useReleasePickedImage } from './picked-image';
import { problemCode, problemKey } from './problem-messages';

export function ImageUpload({
  id,
  title,
  image,
  onUploaded,
  onRemove,
}: {
  id: string;
  title: string;
  image: Media | null;
  /** Called with the stored image; resolves when the caller has attached it. */
  onUploaded: (media: Media) => Promise<void>;
  onRemove?: () => Promise<void>;
}) {
  const { t } = useTranslation();
  const showEnglish = useContentLanguages().includes('en');
  const [file, setFile] = useState<PickedImage | null>(null);
  const [altFr, setAltFr] = useState('');
  const [altEn, setAltEn] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const baseUrl = apiBaseUrl();
  useReleasePickedImage(file);

  const pick = (picked: PickedImage) => {
    const problem = imageProblem(picked);
    setError(problem ? t(problemKey(problem)) : null);
    setFile(problem ? null : picked);
  };

  const upload = async () => {
    if (!file) return;
    if (!altFr.trim()) {
      setError(t(problemKey('media.alt_text_required')));
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const media = await presentationClient().uploadMedia({
        file: file.file ?? { uri: file.uri, name: file.name, type: file.type },
        fileName: file.name,
        altText: altFr.trim(),
        altTextEn: altEn.trim() || undefined,
      });
      await onUploaded(media);
      setFile(null);
      setAltFr('');
      setAltEn('');
    } catch (failure: unknown) {
      setError(t(problemKey(problemCode(failure))));
    } finally {
      setBusy(false);
    }
  };

  return (
    <View className="gap-3">
      <Text className="font-sans-semibold">{title}</Text>
      {image && baseUrl ? (
        <Image
          source={{ uri: mediaUrl(baseUrl, image.id, 480) }}
          alt={image.altText.fr}
          accessibilityLabel={image.altText.fr}
          contentFit="cover"
          style={{ height: 120, width: 120, borderRadius: 8 }}
        />
      ) : (
        <Text className="text-muted">{t('studioProfile.image.none')}</Text>
      )}
      <Text className="text-muted">{t('studioProfile.image.help')}</Text>
      <View className="flex-row flex-wrap items-center gap-2">
        <FilePicker label={t('studioProfile.image.choose')} disabled={busy} onPick={pick} />
        {file ? <Text>{file.name}</Text> : null}
        {image && onRemove ? (
          <Button variant="ghost" disabled={busy} onPress={() => void onRemove()}>
            <Text>{t('studioProfile.image.remove')}</Text>
          </Button>
        ) : null}
      </View>
      {file ? (
        <View className="gap-3">
          <View className="gap-3 md:flex-row">
            <View className="gap-2 md:flex-1">
              <Label nativeID={`${id}-alt-fr`}>
                {t('studioProfile.image.altFr')} <Text className="text-danger">*</Text>
              </Label>
              <Input
                aria-labelledby={`${id}-alt-fr`}
                aria-required
                maxLength={250}
                value={altFr}
                onChangeText={setAltFr}
              />
            </View>
            {showEnglish ? (
              <View className="gap-2 md:flex-1">
                <Label nativeID={`${id}-alt-en`}>{t('studioProfile.image.altEn')}</Label>
                <Input
                  aria-labelledby={`${id}-alt-en`}
                  maxLength={250}
                  value={altEn}
                  onChangeText={setAltEn}
                />
              </View>
            ) : null}
          </View>
          <Button className="self-start" disabled={busy} onPress={() => void upload()}>
            <Text>{t('studioProfile.image.upload')}</Text>
          </Button>
        </View>
      ) : null}
      {error ? (
        <Text role="alert" className="text-danger">
          {error}
        </Text>
      ) : null}
    </View>
  );
}
