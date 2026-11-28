/**
 * Booking panel (FR-030, FR-031, FR-035, FR-037; research R4): the class summary, the payment
 * choices open to this student (online payment, an eligible pass with sessions left, a voucher
 * with an in-place check), the cancellation policy, and one confirm action. A full class joins
 * the waitlist instead; a class already booked shows a link to the booking.
 *
 * Shared by the booking page and the schedule pop-up. It only renders the flow's state: the
 * caller decides what each `confirm()` result leads to through `onResult`. Errors stay inside
 * the panel and are not reported to the caller.
 */
import { Link } from 'expo-router';
import { useTranslation } from 'react-i18next';
import { View } from 'react-native';

import { formatDateTime, formatDayMonthYear, formatMoney } from '../../i18n/format';
import { useLocalized } from '../../i18n/localized-text';
import { useLanguage } from '../../preferences/language';
import { Button } from '../../ui/button';
import { FormSection } from '../../ui/form-section';
import { Input } from '../../ui/input';
import { Label } from '../../ui/label';
import { RadioGroup, RadioGroupItem } from '../../ui/radio-group';
import { Text } from '../../ui/text';
import { usePublicStudio } from '../public-catalog/studio-context';
import type { BookingChoice, BookingFlowResult, useBookingFlow } from './use-booking-flow';

export type BookingFlow = ReturnType<typeof useBookingFlow>;

interface BookingPanelProps {
  flow: BookingFlow;
  onResult: (result: BookingFlowResult) => void;
  /** Show the class title in the summary card; the pop-up hides it as its own title names it. */
  showTitle?: boolean;
}

export function BookingPanel({ flow, onResult, showTitle = true }: BookingPanelProps) {
  const { t } = useTranslation();
  const language = useLanguage();
  const { timeZone, currency } = usePublicStudio();
  const {
    item,
    passes,
    selectedPass,
    full,
    price,
    choice,
    voucher,
    quote,
    problem,
    alreadyBooked,
  } = flow;
  const title = useLocalized(item ? item.title : { fr: '', en: null });
  if (!item) return null;

  const submit = async () => {
    const result = await flow.confirm();
    if (result.kind !== 'error') onResult(result);
  };

  return (
    <View className="gap-6" testID="booking-panel">
      <View className="bg-card border-divider gap-2 rounded-card border p-4 md:p-6">
        {showTitle ? (
          <Text className="font-display text-2xl" {...({ lang: title.lang } as object)}>
            {title.text}
          </Text>
        ) : null}
        <Text numeric className="text-muted">
          {formatDateTime(item.startsAt, language, item.timezone ?? timeZone)} · {item.teacherName}
        </Text>
        {item.location ? <Text className="text-muted">{item.location}</Text> : null}
        <Text numeric className="font-sans-semibold text-lg">
          {price > 0 ? formatMoney(price, currency, language) : t('class.free')}
        </Text>
      </View>

      {flow.teaches ? (
        <Text variant="muted" role="status" testID="booking-panel-teaching">
          {t('class.action.teaching')}
        </Text>
      ) : alreadyBooked ? (
        <View className="gap-3" testID="booking-panel-already-booked">
          <Text role="status">{t('booking.dialog.alreadyBooked')}</Text>
          <Link
            href={{ pathname: '/bookings/[bookingId]', params: { bookingId: alreadyBooked.id } }}
            asChild
          >
            <Button variant="outline" accessibilityRole="link">
              <Text>{t('booking.confirmation.viewBooking')}</Text>
            </Button>
          </Link>
        </View>
      ) : (
        <>
          {!full && price > 0 ? (
            <FormSection title={t('book.payWith')}>
              <RadioGroup
                value={choice}
                onValueChange={(value) => flow.setChoice(value as BookingChoice)}
                className="gap-3"
              >
                <ChoiceRow value="online" label={t('book.online')} />
                {selectedPass ? (
                  <ChoiceRow
                    value="pass"
                    label={t('book.pass', { count: selectedPass.remainingSessions })}
                  />
                ) : null}
                <ChoiceRow value="voucher" label={t('book.voucher')} />
              </RadioGroup>
              {choice === 'pass' && passes.length > 1 ? (
                <View className="gap-2" testID="book-pass-picker">
                  <Text variant="muted">{t('book.passPicker')}</Text>
                  <RadioGroup
                    value={flow.passId ?? ''}
                    onValueChange={flow.setPassId}
                    className="gap-2"
                  >
                    {passes.map((pass) => (
                      <View
                        key={pass.id}
                        testID={`book-pass-${pass.id}`}
                        className="bg-card border-divider flex-row items-center gap-3 rounded-card border p-3"
                      >
                        <RadioGroupItem value={pass.id} aria-labelledby={`pass-${pass.id}`} />
                        <Label nativeID={`pass-${pass.id}`}>
                          {t('book.passOption', {
                            count: pass.remainingSessions,
                            date: formatDayMonthYear(pass.expiresAt, language, timeZone),
                          })}
                        </Label>
                      </View>
                    ))}
                  </RadioGroup>
                </View>
              ) : null}
              {choice === 'voucher' ? (
                <View className="gap-2">
                  <Label nativeID="voucher-code">{t('book.voucherCode')}</Label>
                  <View className="flex-row gap-2">
                    <Input
                      aria-labelledby="voucher-code"
                      autoCapitalize="characters"
                      value={voucher}
                      onChangeText={flow.setVoucher}
                      className="flex-1"
                    />
                    <Button
                      variant="outline"
                      disabled={!voucher.trim()}
                      onPress={flow.checkVoucher}
                    >
                      <Text>{t('book.checkVoucher')}</Text>
                    </Button>
                  </View>
                  {quote ? (
                    quote.accepted ? (
                      <Text numeric className="text-success">
                        {t('book.voucherTotal', {
                          total: formatMoney(quote.totalAmountMinor, quote.currency, language),
                        })}
                      </Text>
                    ) : (
                      <Text className="text-danger" role="alert">
                        {t('book.voucherRejected')}
                      </Text>
                    )
                  ) : null}
                </View>
              ) : null}
            </FormSection>
          ) : null}

          <View className="gap-2">
            <Text variant="h4">{t('class.policyTitle')}</Text>
            <Text className="text-muted">
              {full ? t('class.waitlistNote') : t('class.policyBody')}
            </Text>
          </View>

          {problem || flow.error ? (
            <Text role="alert" className="text-danger" testID="booking-panel-error">
              {problem ??
                (flow.errorCode === 'booking.own_class' ? t('book.ownClass') : t('book.failed'))}
            </Text>
          ) : null}
          <Button size="lg" disabled={!flow.canConfirm} onPress={submit}>
            <Text>{full ? t('class.action.join_waitlist') : t('book.confirm')}</Text>
          </Button>
        </>
      )}
    </View>
  );
}

function ChoiceRow({ value, label }: { value: BookingChoice; label: string }) {
  return (
    <View className="bg-card border-divider flex-row items-center gap-3 rounded-card border p-4">
      <RadioGroupItem value={value} aria-labelledby={`choice-${value}`} />
      <Label nativeID={`choice-${value}`}>{label}</Label>
    </View>
  );
}
