import { useCallback, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { View } from 'react-native';
import {
  newIdempotencyKey,
  type ClassSession,
  type TeacherAccount,
  type TeacherClient,
  type TeacherInvitation,
} from '@iris/api-client';
import { ConfirmDestructive } from '../../../../src/features/admin/confirm-destructive';
import { PAGE_SIZE, SearchBox, usePagedList } from '../../../../src/features/admin/paged-list';
import { AdminAlert, AdminCard, AdminPage } from '../../../../src/features/admin/page';
import {
  runTeacherCommand,
  teacherClient,
  useTeacherResource,
} from '../../../../src/features/teacher/api';
import { TeacherProfiles } from '../../../../src/features/studio-profile/teacher-profiles';
import { usePublicStudio } from '../../../../src/features/public-catalog/studio-context';
import { formatDate, formatDateTime } from '../../../../src/i18n/format';
import { useLanguage } from '../../../../src/preferences/language';
import { Button } from '../../../../src/ui/button';
import { FormActions, FormField, FormSection } from '../../../../src/ui/form-section';
import { Input } from '../../../../src/ui/input';
import { RecordList, type RecordColumn } from '../../../../src/ui/record-list';
import { StatusBadge, type StatusTone } from '../../../../src/ui/status-badge';
import { ErrorState, LoadingSkeleton, EmptyState } from '../../../../src/ui/states';
import { Switch } from '../../../../src/ui/switch';
import { Text } from '../../../../src/ui/text';

type Run = <T>(command: (client: TeacherClient) => Promise<T>) => Promise<T | null>;

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/**
 * Team (owner only; FR-009, FR-017, FR-019): invite a professor, follow invitations, reset a
 * professor's multi-factor sign-in, and offboard them. The server refuses every action here to
 * anyone but the owner, with recent MFA where it applies; MFA reset and offboarding ask for
 * confirmation and say what they do.
 */
export default function TeamScreen() {
  const { t } = useTranslation();
  const load = useCallback(
    (client: TeacherClient, signal: AbortSignal) => client.listTeacherAccounts(signal),
    [],
  );
  const { state, reload: reloadTeachers } = useTeacherResource(load);
  const [inviteQuery, setInviteQuery] = useState<string | undefined>();
  const invitations = usePagedList<TeacherInvitation>(
    useCallback(
      async (cursor, signal) =>
        teacherClient().listInvitations({ q: inviteQuery, cursor, limit: PAGE_SIZE }, signal),
      [inviteQuery],
    ),
  );
  const [error, setError] = useState<string | null>(null);
  const reloadInvitations = invitations.reload;

  const run: Run = async (command) => {
    setError(null);
    const result = await runTeacherCommand(command, setError);
    if (result !== null) {
      reloadTeachers();
      reloadInvitations();
    }
    return result;
  };

  const professors =
    state.status === 'success'
      ? state.data.items.filter((item) => item.role === 'professor' && item.status !== 'revoked')
      : [];

  return (
    <AdminPage title={t('admin.team.title')}>
      <AdminAlert message={error} />
      <InviteCard run={run} />
      <View className="gap-3">
        <Text variant="h2">{t('admin.team.invitations')}</Text>
        <SearchBox
          id="invitations-search"
          label={t('admin.team.searchInvitations')}
          onSearch={setInviteQuery}
        />
        <InvitationList paged={invitations} run={run} />
      </View>
      <View className="gap-3">
        <Text variant="h2">{t('admin.team.professors')}</Text>
        {state.status === 'loading' ? (
          <LoadingSkeleton count={2} shape="card" />
        ) : state.status === 'error' ? (
          <ErrorState
            error={state.error}
            onRetry={reloadTeachers}
            messageKey="admin.team.loadError"
          />
        ) : professors.length === 0 ? (
          <EmptyState title={t('admin.team.emptyProfessors')} />
        ) : (
          professors.map((professor) => (
            <ProfessorCard
              key={professor.id}
              professor={professor}
              activeTeachers={state.data.items.filter(
                (other) => other.status === 'active' && other.id !== professor.id,
              )}
              run={run}
            />
          ))
        )}
      </View>
      <View className="gap-3" role="region" aria-label={t('studioProfile.sections.teachers')}>
        <Text variant="h2">{t('studioProfile.sections.teachers')}</Text>
        <TeacherProfiles own={null} />
      </View>
    </AdminPage>
  );
}

function InviteCard({ run }: { run: Run }) {
  const { t } = useTranslation();
  const [email, setEmail] = useState('');
  const [touched, setTouched] = useState(false);
  const [inviteKey, setInviteKey] = useState(newIdempotencyKey);
  const [issued, setIssued] = useState<TeacherInvitation | null>(null);
  const invalid = !EMAIL.test(email.trim());

  const invite = async () => {
    setTouched(true);
    if (invalid) return;
    const invitation = await run((client) => client.inviteTeacher(email.trim(), inviteKey));
    if (invitation) {
      setInviteKey(newIdempotencyKey());
      setIssued(invitation);
      setEmail('');
      setTouched(false);
    }
  };

  const link = issued?.acceptUrl ?? issued?.invitationToken ?? null;
  return (
    <FormSection title={t('admin.team.inviteTitle')}>
      <FormField
        label={t('admin.team.emailLabel')}
        error={touched && invalid ? t('admin.team.emailInvalid') : undefined}
      >
        <Input
          id="invite-email"
          accessibilityLabel={t('admin.team.emailLabel')}
          autoCapitalize="none"
          keyboardType="email-address"
          value={email}
          onChangeText={setEmail}
          onBlur={() => setTouched(true)}
        />
      </FormField>
      <FormActions
        onSave={() => void invite()}
        onCancel={() => {
          setEmail('');
          setTouched(false);
        }}
        saveLabel={t('admin.team.sendInvitation')}
        className="px-0"
      />
      {issued ? (
        <View className="gap-1" role="status">
          <Text>
            {t(issued.emailDelivery === 'sent' ? 'admin.team.emailed' : 'admin.team.notEmailed', {
              email: issued.email,
            })}
          </Text>
          {/* FR-009: the owner always sees the link and may share it privately. */}
          <Text selectable>
            {t('admin.team.link', { email: issued.email })} {link}
          </Text>
        </View>
      ) : null}
    </FormSection>
  );
}

const INVITATION_TONES: Record<string, StatusTone> = {
  pending: 'info',
  accepted: 'success',
  locked: 'danger',
  expired: 'warning',
};

/**
 * The invitations as a record list; a locked one can be re-enabled by the owner from its row
 * actions (FR-022).
 */
function InvitationList({
  paged,
  run,
}: {
  paged: ReturnType<typeof usePagedList<TeacherInvitation>>;
  run: Run;
}) {
  const { t } = useTranslation();
  const language = useLanguage();
  const { timeZone } = usePublicStudio();
  const columns: RecordColumn<TeacherInvitation>[] = [
    {
      key: 'email',
      header: t('rework.admin.team.colEmail'),
      render: (invitation) => invitation.email,
    },
    {
      key: 'status',
      header: t('rework.admin.team.colStatus'),
      render: (invitation) => (
        <StatusBadge
          tone={INVITATION_TONES[invitation.status] ?? 'info'}
          label={t(`admin.list.status.${invitation.status}`, { defaultValue: invitation.status })}
        />
      ),
    },
    {
      key: 'expires',
      header: t('rework.admin.team.colExpires'),
      render: (invitation) => formatDate(invitation.expiresAt, language, timeZone),
    },
  ];
  return (
    <RecordList
      columns={columns}
      paged={paged}
      rowKey={(invitation) => invitation.id}
      rowName={(invitation) => invitation.email}
      rowActions={(invitation) =>
        invitation.status === 'locked'
          ? [
              {
                key: 'reenable',
                label: t('admin.team.reenable'),
                onPress: () => void run((client) => client.unlockInvitation(invitation.id)),
              },
            ]
          : []
      }
      emptyTitle={t('admin.team.emptyInvitations')}
      errorKey="admin.team.invitationLoadError"
    />
  );
}

type Confirming = 'mfa' | 'offboard' | 'complete' | null;

function ProfessorCard({
  professor,
  activeTeachers,
  run,
}: {
  professor: TeacherAccount;
  activeTeachers: TeacherAccount[];
  run: Run;
}) {
  const { t } = useTranslation();
  const [verified, setVerified] = useState(false);
  const [resetRequested, setResetRequested] = useState(false);
  const [unresolved, setUnresolved] = useState<ClassSession[] | null>(null);
  const [confirming, setConfirming] = useState<Confirming>(null);

  const resetMfa = async () => {
    if ((await run((client) => client.resetTeacherMfa(professor.id))) !== null) {
      setVerified(false);
      setResetRequested(true);
    }
  };

  /** Starting is idempotent: it disables sign-in and returns the classes left to resolve. */
  const refreshUnresolved = async () => {
    const work = await run((client) => client.startRevocation(professor.id));
    if (work) setUnresolved(work.unresolvedClasses);
  };

  const complete = async () => {
    if (await run((client) => client.completeRevocation(professor.id))) setUnresolved(null);
  };

  return (
    <AdminCard>
      <View className="flex-row items-center gap-2">
        <Text variant="h3">{professor.displayName}</Text>
        {/* Feature 003 FR-006: the profile lookup flags test accounts. */}
      </View>
      <Text variant="muted">
        {professor.email} ·{' '}
        {t(`admin.list.status.${professor.status === 'revoking' ? 'revoking' : 'active'}`)}
      </Text>

      <Text variant="h4">{t('admin.team.mfaTitle')}</Text>
      <View className="flex-row items-center gap-3">
        <Switch
          checked={verified}
          onCheckedChange={setVerified}
          accessibilityLabel={t('admin.team.verifiedLabel', { name: professor.displayName })}
        />
        <Text className="flex-1">{t('admin.team.verifiedHelp')}</Text>
      </View>
      <Button
        variant="outline"
        className="self-start"
        disabled={!verified}
        onPress={() => setConfirming('mfa')}
      >
        <Text>{t('admin.team.resetMfa')}</Text>
      </Button>
      {resetRequested ? <Text role="status">{t('admin.team.resetRequested')}</Text> : null}

      {/* Offboarding is destructive: set apart from the MFA actions. */}
      <View className="border-divider gap-3 border-t pt-3">
        <Text variant="h4">{t('admin.team.offboardTitle')}</Text>
        <Button
          variant="outline"
          className="self-start"
          onPress={() =>
            professor.status === 'revoking' ? void refreshUnresolved() : setConfirming('offboard')
          }
        >
          <Text>
            {professor.status === 'revoking'
              ? t('admin.team.showClasses')
              : t('admin.team.disableSignIn')}
          </Text>
        </Button>
        {unresolved ? (
          <View className="gap-3">
            <Text>
              {unresolved.length === 0
                ? t('admin.team.noneLeft')
                : t('admin.team.someLeft', { count: unresolved.length })}
            </Text>
            {unresolved.map((item) => (
              <UnresolvedClass
                key={item.id}
                item={item}
                activeTeachers={activeTeachers}
                run={run}
                onResolved={refreshUnresolved}
              />
            ))}
            <Button
              variant="destructive"
              className="self-start"
              disabled={unresolved.length > 0}
              onPress={() => setConfirming('complete')}
            >
              <Text>{t('admin.team.complete')}</Text>
            </Button>
          </View>
        ) : null}
      </View>

      <ConfirmDestructive
        open={confirming === 'mfa'}
        onOpenChange={(open) => !open && setConfirming(null)}
        title={t('admin.team.resetTitle', { name: professor.displayName })}
        consequences={[t('admin.team.resetEffect'), t('admin.team.resetEffect2')]}
        confirmLabel={t('admin.team.resetMfa')}
        onConfirm={resetMfa}
      />
      <ConfirmDestructive
        open={confirming === 'offboard'}
        onOpenChange={(open) => !open && setConfirming(null)}
        title={t('admin.team.offboardConfirmTitle', { name: professor.displayName })}
        consequences={[t('admin.team.offboardEffect'), t('admin.team.offboardEffect2')]}
        confirmLabel={t('admin.team.offboardConfirm')}
        onConfirm={refreshUnresolved}
      />
      <ConfirmDestructive
        open={confirming === 'complete'}
        onOpenChange={(open) => !open && setConfirming(null)}
        title={t('admin.team.completeTitle', { name: professor.displayName })}
        consequences={[t('admin.team.completeEffect'), t('admin.team.completeEffect2')]}
        confirmLabel={t('admin.team.complete')}
        onConfirm={complete}
      />
    </AdminCard>
  );
}

function UnresolvedClass({
  item,
  activeTeachers,
  run,
  onResolved,
}: {
  item: ClassSession;
  activeTeachers: TeacherAccount[];
  run: Run;
  onResolved: () => Promise<void>;
}) {
  const { t } = useTranslation();
  const language = useLanguage();
  const { timeZone } = usePublicStudio();
  const [reason, setReason] = useState('');
  const [cancelKey] = useState(newIdempotencyKey);
  const [confirmCancel, setConfirmCancel] = useState(false);
  const title = language === 'en' && item.title.en ? item.title.en : item.title.fr;

  /** Booked classes return a change proposal; the owner's choice here is the confirmation. */
  const reassign = async (teacherId: string) => {
    const result = await run(async (client) => {
      const changed = await client.updateClass(item.id, item.version, { teacherId });
      if ('affectedBookingCount' in changed) {
        await client.confirmChange(item.id, changed.id);
      }
      return true;
    });
    if (result) await onResolved();
  };

  const cancel = async () => {
    if (await run((client) => client.cancelClass(item.id, reason.trim(), cancelKey))) {
      await onResolved();
    }
  };

  return (
    <View className="bg-surface border-divider gap-2 rounded-card border p-3">
      <Text className="font-sans-semibold">{title}</Text>
      <Text numeric variant="muted">
        {t('admin.team.classLine', {
          date: formatDateTime(item.startsAt, language, timeZone),
          count: item.bookedCount,
        })}
      </Text>
      <View className="flex-row flex-wrap gap-2">
        {activeTeachers.map((teacher) => (
          <Button key={teacher.id} variant="outline" onPress={() => void reassign(teacher.id)}>
            <Text>{t('admin.team.reassign', { name: teacher.displayName })}</Text>
          </Button>
        ))}
      </View>
      <FormField label={t('admin.team.reasonLabel')}>
        <Input
          id={`cancel-reason-${item.id}`}
          accessibilityLabel={t('admin.team.reasonLabel')}
          value={reason}
          onChangeText={setReason}
        />
      </FormField>
      {/* Destructive action: set apart from the reassign choices above. */}
      <View className="border-divider border-t pt-3">
        <Button
          variant="destructive"
          className="self-start"
          disabled={!reason.trim()}
          onPress={() => setConfirmCancel(true)}
        >
          <Text>
            {item.bookedCount > 0
              ? t('admin.team.cancelNotify', { count: item.bookedCount })
              : t('admin.team.cancelClass')}
          </Text>
        </Button>
      </View>
      <ConfirmDestructive
        open={confirmCancel}
        onOpenChange={setConfirmCancel}
        title={t('admin.team.cancelTitle', { title })}
        consequences={[t('admin.team.cancelEffect'), t('admin.team.cancelEffect2')]}
        confirmLabel={t('admin.team.cancelConfirm')}
        onConfirm={cancel}
      />
    </View>
  );
}
