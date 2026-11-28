/**
 * Owner support-action dialogs (feature 002, T106; FR-055 to FR-058, FR-066). Every action asks
 * for a reason, states its consequence before it runs, and shows the server's refusal in place.
 * Which payment, refund, restoration or waiting entry an action targets is passed in by the
 * caller; the dialogs never look anything up.
 */
import { ApiError, newIdempotencyKey } from '@iris/api-client';
import { useEffect, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { View } from 'react-native';

import { formatMoney } from '../../i18n/format';
import { useLanguage } from '../../preferences/language';
import { Button } from '../../ui/button';
import { Checkbox } from '../../ui/checkbox';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '../../ui/dialog';
import { Input } from '../../ui/input';
import { Label } from '../../ui/label';
import { Text } from '../../ui/text';
import { Textarea } from '../../ui/textarea';
import { usePublicStudio } from '../public-catalog/studio-context';
import { adminClient, financeClient } from '../teacher/api';
import { failureOf, normalRuleRefunds, parsePositiveAmount, type ActionFailure } from './logic';

interface ShellProps {
  open: boolean;
  onClose: () => void;
  /** Called after the server accepted the action. */
  onDone: () => void;
}

function useActionForm(open: boolean) {
  const [reason, setReason] = useState('');
  const [reasonError, setReasonError] = useState(false);
  const [failure, setFailure] = useState<ActionFailure | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!open) return;
    setReason('');
    setReasonError(false);
    setFailure(null);
  }, [open]);
  return { reason, setReason, reasonError, setReasonError, failure, setFailure, busy, setBusy };
}

function ReasonField({
  id,
  value,
  onChange,
  invalid,
}: {
  id: string;
  value: string;
  onChange: (value: string) => void;
  invalid: boolean;
}) {
  const { t } = useTranslation();
  return (
    <View className="gap-1">
      <Label nativeID={id}>{t('admin.bookings.field.reason')}</Label>
      <Textarea
        aria-labelledby={id}
        accessibilityLabel={t('admin.bookings.field.reason')}
        maxLength={500}
        value={value}
        onChangeText={onChange}
        aria-invalid={invalid}
      />
      {invalid ? (
        <Text role="alert" className="text-danger">
          {t('admin.bookings.error.reasonRequired')}
        </Text>
      ) : null}
    </View>
  );
}

function Failure({ failure }: { failure: ActionFailure | null }) {
  const { t } = useTranslation();
  const language = useLanguage();
  const { currency } = usePublicStudio();
  if (!failure) return null;
  return (
    <Text numeric role="alert" className="text-danger">
      {t(failure.key, {
        remaining:
          failure.remainingMinor === undefined
            ? ''
            : formatMoney(failure.remainingMinor, currency, language),
      })}
    </Text>
  );
}

function Shell({
  open,
  onClose,
  title,
  description,
  testID,
  confirmLabel,
  busy,
  destructive,
  onConfirm,
  children,
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  description: string;
  testID: string;
  confirmLabel: string;
  busy: boolean;
  destructive?: boolean;
  onConfirm: () => void;
  children: ReactNode;
}) {
  const { t } = useTranslation();
  return (
    <Dialog open={open} onOpenChange={(next) => !next && onClose()}>
      <DialogContent testID={testID}>
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{description}</DialogDescription>
        </DialogHeader>
        <View className="gap-4">{children}</View>
        <DialogFooter>
          <Button variant="outline" onPress={onClose}>
            <Text>{t('admin.bookings.dismiss')}</Text>
          </Button>
          <Button
            variant={destructive ? 'destructive' : 'default'}
            disabled={busy}
            onPress={onConfirm}
          >
            <Text>{confirmLabel}</Text>
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** Refund part of a confirmed payment; the booking or pass is unchanged (FR-066). */
export function PartialRefundDialog({
  paymentId,
  currency,
  remainingMinor,
  ...shell
}: ShellProps & {
  paymentId: string;
  currency: string;
  /** What is still refundable, when known; a refusal updates it. */
  remainingMinor?: number;
}) {
  const { t } = useTranslation();
  const language = useLanguage();
  const form = useActionForm(shell.open);
  const [amount, setAmount] = useState('');
  const [amountError, setAmountError] = useState<string | null>(null);
  const [remaining, setRemaining] = useState(remainingMinor);
  const [key, setKey] = useState(newIdempotencyKey);

  useEffect(() => {
    if (!shell.open) return;
    setAmount('');
    setAmountError(null);
    setRemaining(remainingMinor);
    setKey(newIdempotencyKey());
  }, [shell.open, remainingMinor]);

  const submit = async () => {
    const amountMinor = parsePositiveAmount(amount, currency);
    const tooMuch = amountMinor !== null && remaining !== undefined && amountMinor > remaining;
    setAmountError(
      amountMinor === null
        ? t('admin.bookings.error.amount')
        : tooMuch
          ? t('admin.bookings.error.exceeds', {
              remaining: formatMoney(remaining, currency, language),
            })
          : null,
    );
    form.setReasonError(!form.reason.trim());
    if (amountMinor === null || tooMuch || !form.reason.trim()) return;
    form.setBusy(true);
    form.setFailure(null);
    try {
      await financeClient().refundPaymentPartially(
        paymentId,
        { amountMinor, reason: form.reason.trim() },
        key,
      );
      shell.onDone();
    } catch (error) {
      const failure = failureOf(error);
      if (failure.remainingMinor !== undefined) {
        setRemaining(failure.remainingMinor);
        setAmountError(
          t(failure.key, { remaining: formatMoney(failure.remainingMinor, currency, language) }),
        );
      } else {
        form.setFailure(failure);
      }
    } finally {
      form.setBusy(false);
    }
  };

  return (
    <Shell
      {...shell}
      testID="partial-refund-dialog"
      title={t('admin.bookings.partial.title')}
      description={t('admin.bookings.partial.consequence')}
      confirmLabel={t('admin.bookings.partial.confirm')}
      busy={form.busy}
      onConfirm={submit}
    >
      {remaining !== undefined ? (
        <Text numeric testID="partial-remaining">
          {t('admin.bookings.partial.remaining', {
            remaining: formatMoney(remaining, currency, language),
          })}
        </Text>
      ) : null}
      <View className="gap-1">
        <Label nativeID="partial-amount">{t('admin.bookings.field.amount', { currency })}</Label>
        <Input
          aria-labelledby="partial-amount"
          accessibilityLabel={t('admin.bookings.field.amount', { currency })}
          keyboardType="decimal-pad"
          value={amount}
          onChangeText={setAmount}
          aria-invalid={Boolean(amountError)}
        />
        {amountError ? (
          <Text role="alert" className="text-danger">
            {amountError}
          </Text>
        ) : null}
      </View>
      <ReasonField
        id="partial-reason"
        value={form.reason}
        onChange={form.setReason}
        invalid={form.reasonError}
      />
      <Failure failure={form.failure} />
    </Shell>
  );
}

/** Cancel a booking for the student; "Refund anyway" overrides the 24-hour rule (FR-056). */
export function CancelForStudentDialog({
  bookingId,
  startsAt,
  now = Date.now(),
  ...shell
}: ShellProps & { bookingId: string; startsAt: string; now?: number }) {
  const { t } = useTranslation();
  const form = useActionForm(shell.open);
  const [override, setOverride] = useState(false);
  useEffect(() => {
    if (shell.open) setOverride(false);
  }, [shell.open]);
  const refunds = normalRuleRefunds(startsAt, now);

  const submit = async () => {
    form.setReasonError(!form.reason.trim());
    if (!form.reason.trim()) return;
    form.setBusy(true);
    form.setFailure(null);
    try {
      await adminClient().cancelBookingForStudent(bookingId, {
        reason: form.reason.trim(),
        refundOverride: override,
      });
      shell.onDone();
    } catch (error) {
      form.setFailure(failureOf(error));
    } finally {
      form.setBusy(false);
    }
  };

  return (
    <Shell
      {...shell}
      testID="cancel-for-student-dialog"
      title={t('admin.bookings.cancel.title')}
      description={t('admin.bookings.cancel.consequence')}
      confirmLabel={t('admin.bookings.cancel.confirm')}
      busy={form.busy}
      destructive
      onConfirm={submit}
    >
      <Text testID="cancel-outcome">
        {t(refunds ? 'admin.bookings.cancel.outcomeRefund' : 'admin.bookings.cancel.outcomeLate')}
      </Text>
      <View className="flex-row items-start gap-2">
        <Checkbox
          checked={override}
          onCheckedChange={setOverride}
          accessibilityLabel={t('admin.bookings.cancel.override')}
          aria-labelledby="cancel-override"
        />
        <View className="flex-1 gap-1">
          <Label nativeID="cancel-override" onPress={() => setOverride(!override)}>
            {t('admin.bookings.cancel.override')}
          </Label>
          <Text variant="muted">{t('admin.bookings.cancel.overrideConsequence')}</Text>
        </View>
      </View>
      <ReasonField
        id="cancel-reason"
        value={form.reason}
        onChange={form.setReason}
        invalid={form.reasonError}
      />
      <Failure failure={form.failure} />
    </Shell>
  );
}

export type ConfirmKind = 'retryRefund' | 'retryRestoration' | 'offerPlace' | 'moveWaitlist';

/** Retry a failed refund or restoration, offer a free place, or move a waiting entry. */
export function ConfirmActionDialog({
  kind,
  targetId,
  ...shell
}: ShellProps & { kind: ConfirmKind; targetId: string }) {
  const { t } = useTranslation();
  const form = useActionForm(shell.open);
  const [position, setPosition] = useState('');
  const [positionError, setPositionError] = useState(false);
  useEffect(() => {
    if (shell.open) {
      setPosition('');
      setPositionError(false);
    }
  }, [shell.open]);

  const submit = async () => {
    const reason = form.reason.trim();
    const target = /^[1-9]\d{0,3}$/.test(position.trim()) ? Number(position) : null;
    form.setReasonError(!reason);
    setPositionError(kind === 'moveWaitlist' && target === null);
    if (!reason || (kind === 'moveWaitlist' && target === null)) return;
    form.setBusy(true);
    form.setFailure(null);
    try {
      const client = adminClient();
      if (kind === 'retryRefund') await client.retryRefund(targetId, reason);
      else if (kind === 'retryRestoration') await client.retryPassRestoration(targetId, reason);
      else if (kind === 'offerPlace') await client.offerPlaceToWaitlistEntry(targetId, reason);
      else await client.moveWaitlistEntry(targetId, { position: target as number, reason });
      shell.onDone();
    } catch (error) {
      form.setFailure(error instanceof ApiError ? failureOf(error) : failureOf(null));
    } finally {
      form.setBusy(false);
    }
  };

  return (
    <Shell
      {...shell}
      testID="confirm-action-dialog"
      title={t(`admin.bookings.${kind}.title`)}
      description={t(`admin.bookings.${kind}.consequence`)}
      confirmLabel={t(`admin.bookings.${kind}.confirm`)}
      busy={form.busy}
      destructive={kind === 'retryRefund'}
      onConfirm={submit}
    >
      {kind === 'moveWaitlist' ? (
        <View className="gap-1">
          <Label nativeID="move-position">{t('admin.bookings.field.position')}</Label>
          <Input
            aria-labelledby="move-position"
            accessibilityLabel={t('admin.bookings.field.position')}
            keyboardType="number-pad"
            value={position}
            onChangeText={setPosition}
            aria-invalid={positionError}
          />
          {positionError ? (
            <Text role="alert" className="text-danger">
              {t('admin.bookings.error.position')}
            </Text>
          ) : null}
        </View>
      ) : null}
      <ReasonField
        id="confirm-reason"
        value={form.reason}
        onChange={form.setReason}
        invalid={form.reasonError}
      />
      <Failure failure={form.failure} />
    </Shell>
  );
}
