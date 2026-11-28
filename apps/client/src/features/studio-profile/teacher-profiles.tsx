/**
 * Public teacher profiles (FR-010, FR-029). The owner edits any active teacher's profile; a
 * professor only their own (the server enforces both). Each profile has a French bio
 * (required), an optional English bio, a photo, and a switch that shows it on the public site.
 * The bio is a `RichTextEditor`. Once the profile's version is known, saves send it as `If-Match`
 * and a `412 content_version_conflict` shows the editor's conflict panel (feature 007, T095).
 */
import {
  ApiError,
  type Media,
  type TeacherProfile,
  type TeacherProfileInput,
} from '@iris/api-client';
import { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { View } from 'react-native';

import { Button } from '../../ui/button';
import { Switch } from '../../ui/switch';
import { ErrorState, LoadingSkeleton } from '../../ui/states';
import { Text } from '../../ui/text';
import { htmlToMarkdown } from '../rich-text/convert';
import { RichTextEditor, richTextIssues } from '../rich-text/editor';
import { publicCatalogClient } from '../public-catalog/use-catalog-resource';
import { teacherClient } from '../teacher/api';
import { presentationClient } from './api';
import { ImageUpload } from './image-upload';
import { isVersionConflict, problemMessage } from './problem-messages';

interface Person {
  id: string;
  name: string;
}

async function loadPeople(own: Person | null, signal?: AbortSignal): Promise<Person[]> {
  if (own) return [own];
  const accounts = await teacherClient().listTeacherAccounts(signal);
  return accounts.items
    .filter((account) => account.status === 'active')
    .map((account) => ({ id: account.id, name: account.displayName }));
}

/**
 * `own` limits the list to one person (a professor). The public list only holds published
 * profiles, so an unpublished profile starts empty here; saving sends only the fields shown.
 */
export function TeacherProfiles({ own }: { own: Person | null }) {
  const [people, setPeople] = useState<Person[] | null>(null);
  const [profiles, setProfiles] = useState<Record<string, TeacherProfile>>({});
  const [failed, setFailed] = useState(false);

  const load = useCallback(async () => {
    setFailed(false);
    try {
      const catalog = publicCatalogClient();
      const [list, published] = await Promise.all([
        loadPeople(own),
        catalog
          ? catalog.listTeacherProfiles()
          : Promise.resolve({ items: [] as TeacherProfile[] }),
      ]);
      setProfiles(
        Object.fromEntries(published.items.map((profile) => [profile.teacherId, profile])),
      );
      setPeople(list);
    } catch {
      setFailed(true);
    }
  }, [own]);

  useEffect(() => {
    void load();
  }, [load]);

  if (failed) return <ErrorState onRetry={() => void load()} />;
  if (!people) return <LoadingSkeleton count={2} shape="card" />;
  return (
    <View className="gap-4">
      {people.map((person) => (
        <ProfileCard key={person.id} person={person} profile={profiles[person.id] ?? null} />
      ))}
    </View>
  );
}

function ProfileCard({ person, profile }: { person: Person; profile: TeacherProfile | null }) {
  const { t } = useTranslation();
  const initial = { fr: profile?.bio.fr ?? '', en: profile?.bio.en ?? '' };
  const [bio, setBio] = useState(initial);
  const [savedBio, setSavedBio] = useState(initial);
  const [version, setVersion] = useState<number | undefined>(profile?.version);
  const [conflict, setConflict] = useState<ApiError | null>(null);
  const [published, setPublished] = useState(profile?.published ?? profile !== null);
  const [photo, setPhoto] = useState<Media | null>(profile?.photo ?? null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [required, setRequired] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  /** Save with the known version as `If-Match`; remembers the version the server answers with. */
  const send = async (input: TeacherProfileInput) => {
    const client = presentationClient();
    const saved =
      version === undefined
        ? await client.saveTeacherProfile(person.id, input)
        : await client.saveTeacherProfile(person.id, input, version);
    const next = (saved as TeacherProfile | undefined)?.version;
    if (typeof next === 'number') setVersion(next);
  };

  const save = async () => {
    setNotice(null);
    setError(null);
    setConflict(null);
    if (!htmlToMarkdown(bio.fr).trim()) {
      setRequired(t('studioProfile.errors.frenchRequired'));
      return;
    }
    const issues = richTextIssues(bio);
    if (issues.invalidLink || issues.imageAltMissing) {
      setRequired(null);
      setError(
        issues.invalidLink
          ? t('richText.errors.link', { url: issues.invalidLink })
          : t('richText.errors.imageAlt'),
      );
      return;
    }
    setRequired(null);
    setBusy(true);
    try {
      await send({ bio: bio.fr, bioEn: bio.en.trim() ? bio.en : null, published });
      setSavedBio(bio);
      setNotice(t('studioProfile.teachers.saved'));
    } catch (failure: unknown) {
      if (isVersionConflict(failure) && failure instanceof ApiError) setConflict(failure);
      else setError(problemMessage(failure, t));
    } finally {
      setBusy(false);
    }
  };

  const loadLatest = async () => {
    try {
      const list = await publicCatalogClient()?.listTeacherProfiles();
      const latest = list?.items.find((item) => item.teacherId === person.id);
      if (!latest) return;
      const next = { fr: latest.bio.fr, en: latest.bio.en ?? '' };
      setBio(next);
      setSavedBio(next);
      setVersion(latest.version);
      setPublished(latest.published ?? true);
      setPhoto(latest.photo);
      setConflict(null);
    } catch {
      setError(t('studioProfile.errors.generic'));
    }
  };

  const attachPhoto = async (media: Media) => {
    await send({ photoMediaId: media.id });
    setPhoto(media);
  };

  return (
    <View
      className="bg-card border-divider gap-4 rounded-card border p-4"
      role="group"
      aria-label={person.name}
    >
      <Text variant="h3">{person.name}</Text>
      <View className="gap-2">
        <Text className="font-sans-semibold">{t('studioProfile.teachers.bio')}</Text>
        <RichTextEditor
          testID={`sp-bio-${person.id}`}
          value={bio}
          onChange={setBio}
          savedValue={savedBio}
          conflict={conflict}
          onLoadLatest={loadLatest}
        />
        {required ? (
          <Text role="alert" className="text-danger">
            {required}
          </Text>
        ) : null}
      </View>
      <ImageUpload
        id={`sp-photo-${person.id}`}
        title={t('studioProfile.teachers.photo')}
        image={photo}
        onUploaded={attachPhoto}
      />
      <View className="flex-row items-center gap-3">
        <Switch
          checked={published}
          onCheckedChange={setPublished}
          accessibilityLabel={t('studioProfile.teachers.published', { name: person.name })}
        />
        <Text>{t('studioProfile.teachers.showPublicly')}</Text>
      </View>
      {error ? (
        <Text role="alert" className="text-danger">
          {error}
        </Text>
      ) : null}
      {notice ? <Text role="status">{notice}</Text> : null}
      <Button className="self-start" disabled={busy} onPress={() => void save()}>
        <Text>{t('studioProfile.teachers.save')}</Text>
      </Button>
    </View>
  );
}
