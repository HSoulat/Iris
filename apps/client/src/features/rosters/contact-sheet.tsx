/**
 * The roster "Contact details" sheet (feature 011, US1, research R7): phone, address and birth
 * date of one student, read-only. The details are requested only while the sheet is open, and
 * the request is aborted when it closes. A field the student did not set shows "Not provided".
 */
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { View } from 'react-native';
import { ApiError, type RosterStudentContact } from '@iris/api-client';

import { formatDate } from '../../i18n/format';
import { useLanguage } from '../../preferences/language';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '../../ui/dialog';
import { ExternalLink } from '../../ui/external-link';
import { Text } from '../../ui/text';
import { adminClient } from '../teacher/api';

/** Birth dates are calendar dates, so they are formatted in UTC to avoid a day shift. */
function birthDateLabel(value: string, language: 'fr' | 'en'): string {
  const date = new Date(`${value}T00:00:00Z`);
  if (Number.isNaN(date.getTime())) return value;
  const year = date.getUTCFullYear();
  return `${formatDate(date, language, 'UTC')} ${year}`;
}

function errorKey(error: unknown): 'student_not_found' | 'unavailable' | 'unknown' {
  const code = error instanceof ApiError ? error.code : undefined;
  if (code === 'roster.student_not_found') return 'student_not_found';
  if (code === 'identity.unavailable') return 'unavailable';
  return 'unknown';
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <View className="gap-1" role="group" aria-label={label}>
      <Text className="text-muted text-sm">{label}</Text>
      {children}
    </View>
  );
}

export function ContactSheet({
  open,
  onOpenChange,
  classId,
  studentId,
  studentName,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  classId: string;
  studentId: string;
  studentName: string;
}) {
  const { t } = useTranslation();
  const language = useLanguage();
  const [contact, setContact] = useState<RosterStudentContact | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    setContact(null);
    setError(null);
    adminClient()
      .getRosterStudentContact(classId, studentId, controller.signal)
      .then((result) => {
        if (!controller.signal.aborted) setContact(result);
      })
      .catch((e: unknown) => {
        if (!controller.signal.aborted) setError(errorKey(e));
      });
    return () => controller.abort();
  }, [open, classId, studentId]);

  const notProvided = <Text>{t('rosterContact.notProvided')}</Text>;
  const address = contact?.address;
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent sheetOnPhone testID="roster-contact-sheet" role="dialog" aria-modal>
        <DialogHeader>
          <DialogTitle>{t('rosterContact.title')}</DialogTitle>
          <DialogDescription>{studentName}</DialogDescription>
        </DialogHeader>
        {error ? (
          <Text role="alert" className="text-danger" testID="roster-contact-error">
            {t(`rosterContact.errors.${error}`)}
          </Text>
        ) : contact ? (
          <View className="gap-4">
            <Field label={t('rosterContact.phone')}>
              {contact.phone ? (
                <ExternalLink
                  href={`tel:${contact.phone.replace(/[^\d+]/g, '')}`}
                  label={contact.phone}
                  testID="roster-contact-phone"
                  className="min-h-11 justify-center"
                />
              ) : (
                notProvided
              )}
            </Field>
            <Field label={t('rosterContact.address')}>
              {address ? (
                <View>
                  <Text>{address.line1}</Text>
                  {address.line2 ? <Text>{address.line2}</Text> : null}
                  <Text>{`${address.postcode} ${address.city}`}</Text>
                  <Text>{address.country}</Text>
                </View>
              ) : (
                notProvided
              )}
            </Field>
            <Field label={t('rosterContact.birthDate')}>
              {contact.birthDate ? (
                <Text>{birthDateLabel(contact.birthDate, language)}</Text>
              ) : (
                notProvided
              )}
            </Field>
          </View>
        ) : (
          <Text>{t('states.loading')}</Text>
        )}
      </DialogContent>
    </Dialog>
  );
}
