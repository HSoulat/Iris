/**
 * dialog: copied from React Native Reusables, Uniwind registry
 * (github.com/founded-labs/react-native-reusables@385834c, MIT).
 * Local changes: Lucide icons imported one module each; dark-only overrides and raw shadow colours removed (tokens switch per theme); shadcn colour tokens mapped to Iris tokens.
 */
import { Icon } from './icon';
import { NativeOnlyAnimatedView } from './native-only-animated-view';
import { cn } from './utils';
import * as DialogPrimitive from '@rn-primitives/dialog';
import X from 'lucide-react-native/icons/x';
import * as React from 'react';
import {
  Platform,
  ScrollView,
  Text,
  View,
  useWindowDimensions,
  type GestureResponderEvent,
  type ViewProps,
} from 'react-native';
import { FadeIn, FadeOut, ReduceMotion } from 'react-native-reanimated';
import { FullWindowOverlay as RNFullWindowOverlay } from 'react-native-screens';

const Dialog = DialogPrimitive.Root;

const DialogTrigger = DialogPrimitive.Trigger;

const DialogPortal = DialogPrimitive.Portal;

const DialogClose = DialogPrimitive.Close;

/** Stacking level of the overlay (`z-50`); the Select listbox must sit above it. */
const DIALOG_OVERLAY_Z_INDEX = 50;

const FullWindowOverlay = Platform.OS === 'ios' ? RNFullWindowOverlay : React.Fragment;

/** Whether a press on the overlay dismisses the dialog: it started and ended on the overlay itself. */
function isOverlayDismissPress(
  startedOnOverlay: boolean,
  event: Pick<GestureResponderEvent, 'target' | 'currentTarget' | 'isDefaultPrevented'>,
) {
  return startedOnOverlay && event.target === event.currentTarget && !event.isDefaultPrevented();
}

function DialogOverlay({
  className,
  children,
  onPress,
  onPressIn,
  ...props
}: Omit<React.ComponentProps<typeof DialogPrimitive.Overlay>, 'asChild'> & {
  children?: React.ReactNode;
}) {
  const { onOpenChange } = DialogPrimitive.useRootContext();
  // The browser sends `click` to the common ancestor of the pointerdown and pointerup targets.
  // A press that starts on a control inside the dialog (a Select trigger, whose listbox then
  // disables pointer events on the dialog) and ends on the overlay would count as a press on the
  // overlay and close the dialog, so only a press that also started on the overlay dismisses it.
  const pressStartedOnOverlay = React.useRef(false);

  function onOverlayPressIn(event: GestureResponderEvent) {
    onPressIn?.(event);
    pressStartedOnOverlay.current = event.target === event.currentTarget;
  }

  function onOverlayPress(event: GestureResponderEvent) {
    onPress?.(event);
    const startedOnOverlay = pressStartedOnOverlay.current;
    pressStartedOnOverlay.current = false;
    if (isOverlayDismissPress(startedOnOverlay, event)) {
      onOpenChange(false);
    }
  }

  return (
    <FullWindowOverlay>
      <DialogPrimitive.Overlay
        className={cn(
          'absolute bottom-0 left-0 right-0 top-0 z-50 flex items-center justify-center bg-surface/80 p-2',
          Platform.select({
            web: 'animate-in fade-in-0 fixed cursor-default [&>*]:cursor-auto',
          }),
          className,
        )}
        {...props}
        onPressIn={Platform.select({ web: onOverlayPressIn, native: onPressIn })}
        onPress={Platform.select({ web: onOverlayPress, native: onPress })}
        asChild={Platform.OS !== 'web'}
      >
        <NativeOnlyAnimatedView
          entering={FadeIn.duration(200).reduceMotion(ReduceMotion.System)}
          exiting={FadeOut.duration(150).reduceMotion(ReduceMotion.System)}
          as="Pressable"
        >
          <NativeOnlyAnimatedView
            entering={FadeIn.delay(50).reduceMotion(ReduceMotion.System)}
            exiting={FadeOut.duration(150).reduceMotion(ReduceMotion.System)}
          >
            <>{children}</>
          </NativeOnlyAnimatedView>
        </NativeOnlyAnimatedView>
      </DialogPrimitive.Overlay>
    </FullWindowOverlay>
  );
}
const SHEET_BREAKPOINT = 768;

/** Splits the actions row (DialogFooter) from the scrolling body of a sheet. */
function splitFooter(children: React.ReactNode) {
  const body: React.ReactNode[] = [];
  const actions: React.ReactNode[] = [];
  React.Children.forEach(children, (child) => {
    (React.isValidElement(child) && child.type === DialogFooter ? actions : body).push(child);
  });
  return { body, actions };
}

function DialogContent({
  className,
  portalHost,
  children,
  sheetOnPhone = false,
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Content> & {
  portalHost?: string;
  /**
   * Below 768 px, render as a full-width bottom sheet (content scrolls within 90% of the
   * viewport; a DialogFooter, if any, stays visible below it, and no empty actions bar is
   * drawn without one). From 768 px it is the centred dialog.
   *
   * The sheet drops the dialog's centring classes (`mx-auto`, `sm:max-w-lg`, and the web-only
   * `max-w-[calc(100%-2rem)]`): `max-w-full` does not override a `web:` variant, so the cap
   * left the sheet narrower than the viewport, and `items-end` on the column overlay pushed
   * it to the right edge.
   */
  sheetOnPhone?: boolean;
}) {
  const { width } = useWindowDimensions();
  const sheet = sheetOnPhone && width < SHEET_BREAKPOINT;
  const { body, actions } = sheet ? splitFooter(children) : { body: children, actions: [] };
  return (
    <DialogPortal hostName={portalHost}>
      <DialogOverlay className={sheet ? 'items-stretch justify-end p-0' : undefined}>
        <DialogPrimitive.Content
          className={cn(
            'bg-card border-divider z-50 flex w-full flex-col gap-4 rounded-lg border p-6 shadow-lg',
            sheet
              ? 'max-h-[90vh] max-w-full rounded-b-none border-x-0 border-b-0 p-0'
              : 'mx-auto sm:max-w-lg',
            Platform.select({
              web: cn(
                'animate-in fade-in-0 zoom-in-95 duration-200',
                !sheet && 'web:max-w-[calc(100%-2rem)]',
              ),
            }),
            className,
          )}
          {...props}
        >
          {sheet ? (
            <>
              <ScrollView testID="dialog-sheet-scroll" contentContainerClassName="gap-4 p-6">
                {body}
              </ScrollView>
              {actions.length > 0 ? (
                <View testID="dialog-sheet-actions" className="border-divider border-t p-4">
                  {actions}
                </View>
              ) : null}
            </>
          ) : (
            <>{children}</>
          )}
          <DialogPrimitive.Close
            className={cn(
              'absolute right-1 top-1 min-h-11 min-w-11 items-center justify-center rounded opacity-70 active:opacity-100',
              Platform.select({
                web: 'ring-offset-surface focus:ring-ring data-[state=open]:bg-divider transition-opacity hover:opacity-100 focus:outline-none focus:ring-2 focus:ring-offset-2',
              }),
            )}
            hitSlop={12}
          >
            <Icon as={X} className={cn('text-ink web:pointer-events-none size-4 shrink-0')} />
            <Text className="sr-only">Close</Text>
          </DialogPrimitive.Close>
        </DialogPrimitive.Content>
      </DialogOverlay>
    </DialogPortal>
  );
}

function DialogHeader({ className, ...props }: ViewProps) {
  return (
    <View className={cn('flex flex-col gap-2 text-center sm:text-left', className)} {...props} />
  );
}

function DialogFooter({ className, ...props }: ViewProps) {
  return (
    <View
      className={cn('flex flex-col-reverse gap-2 sm:flex-row sm:justify-end', className)}
      {...props}
    />
  );
}

function DialogTitle({ className, ...props }: React.ComponentProps<typeof DialogPrimitive.Title>) {
  return (
    <DialogPrimitive.Title
      className={cn('text-ink font-sans-semibold text-lg leading-none', className)}
      {...props}
    />
  );
}

function DialogDescription({
  className,
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Description>) {
  return <DialogPrimitive.Description className={cn('text-muted text-sm', className)} {...props} />;
}

export {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogOverlay,
  DialogPortal,
  DialogTitle,
  DialogTrigger,
  DIALOG_OVERLAY_Z_INDEX,
  isOverlayDismissPress,
};
