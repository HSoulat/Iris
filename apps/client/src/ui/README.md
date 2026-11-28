# Shared UI components

Which library backs each shared component, and how the gluestack-ui components were adapted
to Uniwind. Feature 007 (T001, research R14) is the source of the gluestack part; the spike
results below were measured on 2026-10-22.

## Libraries

| Folder              | Library                                                                                                                                        | Status                                                                                                                                                                                                                                                                                                                                                       |
| ------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `src/ui/*.tsx`      | `@rn-primitives/*` + Tailwind classes, copied from React Native Reusables (MIT)                                                                | The primary components, used by the whole app (T146 decision, 2026-10-28).                                                                                                                                                                                                                                                                                   |
| `src/ui/gluestack/` | gluestack-ui v5 components copied in with `gluestack-ui add` (MIT, see `gluestack/LICENSE`), on `@gluestack-ui/core` and `@gluestack-ui/utils` | Reduced in T146 to `table` and `actionsheet` (no `src/ui` counterpart; unused for now) plus what they import (box, hstack, vstack, pressable, uniwind-compat, provider). Runtime packages pinned in `apps/client/package.json` (`@gluestack-ui/core` 5.0.15, `@gluestack-ui/utils` 5.0.6, `@expo/html-elements` 0.12.5, `@legendapp/motion` 2.5.3; all MIT). |

No NativeWind runtime is installed (`@legendapp/motion` declares `nativewind` as a peer but never imports it; `pnpm.packageExtensions` in the root `package.json` marks it optional so pnpm does not install it). The `gluestack-ui` CLI itself depends on NativeWind, but it
is only run through `npx` (it was never added to the project).

### Adding or refreshing a gluestack component

```bash
# inside a scratch directory (mkdir ui first; --template-only skips the CLI's own installs)
npx gluestack-ui@5.0.3 add <component> --template-only --path ui -y
```

Copy the result into `src/ui/gluestack/<component>/` and apply the adaptations below. The CLI
templates target NativeWind, so they never work unchanged.

## Spike verdict per component (T001)

"Web" is verified in headless Chromium against a production web export (axe, keyboard, light
and dark theme). "Native" is not verified at runtime: there is no Android emulator or device in
this environment (see "Not verified" below).

| Component                                     | Backed by                                            | Web                                                                                                                                                                                            | Native                                                                                     | Fallback if it fails later                                                                                                                                                                        |
| --------------------------------------------- | ---------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Page header (`Heading` + `Button`)            | gluestack                                            | Pass                                                                                                                                                                                           | Not verified (renders in jest-expo)                                                        | `src/ui/text.tsx` variants + `button.tsx` Removed in T146 (src/ui version kept).                                                                                                                  |
| Table                                         | gluestack (`table`)                                  | Pass: real `<table>` semantics, axe clean                                                                                                                                                      | Template version on `@expo/html-elements` (jest-expo renders it); not verified on a device | Build from `View` + `role` (the adapted native version already is)                                                                                                                                |
| Form control + input + field error            | gluestack (`form-control`, `input`)                  | Pass: error text appears on invalid submit, axe clean, label from `aria-label`                                                                                                                 | Not verified (renders in jest-expo)                                                        | `src/ui/label.tsx` + `input.tsx` Removed in T146 (src/ui version kept).                                                                                                                           |
| Toast                                         | gluestack (`toast`, `useToast`)                      | Pass: `role="alert"`, visible, axe clean                                                                                                                                                       | Not verified (renders in jest-expo)                                                        | `src/ui/toast.tsx` (kept: fixed overlay, polite announce, 5 s auto-hide paused on hover/focus, sticky errors and action toasts; T013) Removed in T146 (src/ui version kept).                      |
| Modal                                         | gluestack (`modal`)                                  | Conditional pass: Escape closes, Tab stays inside, `aria-modal`, axe clean; but focus does not move into the dialog on open and the dialog has no accessible name unless the caller passes one | Not verified (renders in jest-expo)                                                        | `src/ui/dialog.tsx` (`@rn-primitives/dialog`). The wrapper Stream H builds must set `initialFocusRef` and `aria-labelledby`; that fix is not verified yet. Removed in T146 (src/ui version kept). |
| Action sheet                                  | gluestack (`actionsheet`)                            | Pass with the template's slide and fade (`@legendapp/motion`): bottom-anchored, Escape closes, axe clean                                                                                       | Not verified (motion runs on the JS animation driver; no device)                           | `src/ui/dialog.tsx` styled as a bottom sheet                                                                                                                                                      |
| Check box                                     | gluestack (`checkbox`)                               | Pass: accessible name, Space toggles, focus ring, axe clean                                                                                                                                    | Not verified (press toggles in jest-expo)                                                  | `src/ui/checkbox.tsx` (`@rn-primitives/checkbox`) Removed in T146 (src/ui version kept).                                                                                                          |
| Button, Text, Heading, Box, stacks, Pressable | gluestack                                            | Pass                                                                                                                                                                                           | Not verified                                                                               | `src/ui/button.tsx`, `text.tsx` Removed in T146 (src/ui version kept).                                                                                                                            |
| Icon                                          | not copied: the template is 1,587 lines of SVG paths | n/a                                                                                                                                                                                            | n/a                                                                                        | Lucide through `as={Icon}` on `ButtonIcon`, `CheckboxIcon`, `InputIcon`; `src/ui/icon.tsx` stays                                                                                                  |

The spike sample (`spike-sample.tsx`) was removed in T146. Jest renders the remaining table and
action sheet on the native renderer in `tests/unit/gluestack-spike.test.tsx`.

**T146 decision (2026-10-28).** The `src/ui/*` components stay: the whole app and the US10
rework use them and they pass every axe and e2e check. Nothing imported `src/ui/gluestack/`, so
the gluestack copies that duplicate a `src/ui` component (toast, checkbox, input, form-control,
button, text, heading, modal) and the spike sample were deleted. Table and action sheet stay
because `src/ui` has no equivalent. The "Fallback" column above is kept as spike evidence.

## Pass criteria, evidence

| Criterion                                                        | Result                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| ---------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Same rendering on web and Android                                | Not verifiable here. Web renders as designed (screenshots reviewed in both themes). The Android bundle builds (`expo export -p android`) and the sample renders in jest-expo, which proves neither layout nor styling on a device. Needs an emulator run.                                                                                                                                                                                                                                                                                                                                                                                           |
| `className` and dark mode through Uniwind, no NativeWind runtime | Verified on web: classes resolve to the `--color-*` tokens in light and dark (page, headings, input, buttons). No `nativewind` import remains in the copied files. Native: not verified at runtime (jest does not resolve classes).                                                                                                                                                                                                                                                                                                                                                                                                                 |
| 005 tokens, incl. `Uniwind.updateCSSVariables` on native         | Web verified: overriding `--color-primary` on `:root` changes the button background in both themes. Native `updateCSSVariables`: not verified (needs a device). The components only use utilities backed by the 13 tokens in `global.css` (`bg-surface`, `text-ink`, `bg-primary`, …), so the existing server contrast checks still apply.                                                                                                                                                                                                                                                                                                          |
| axe in both themes, keyboard, names                              | Verified on web: zero WCAG 2.0/2.1/2.2 A/AA violations in light and dark on the page, the form with errors, with a toast, with the sheet open, and with the modal open (re-run 2026-10-22 after the motion and html-elements change, sheet actually visible and animating in). Tab reaches every control with a visible focus indicator; the check box toggles with Space; Escape closes the sheet and the modal. Caveat: modal initial focus and name (see table). Screen-reader announcement itself was not tried; only accessible names and roles were checked.                                                                                  |
| Web bundle growth ≤ 150 kB gzip                                  | Verified (re-measured 2026-10-22 with `@expo/html-elements` and `@legendapp/motion`): all JS chunks gzipped (Node default level), 922,264 B with the sample as a lazy route vs 822,355 B for the same tree without it: +99,909 B (about +98 kB), CSS unchanged. Against the original 787,104 B baseline it is +135,160 B (about +132 kB), which also includes unrelated app growth since T001 (the tree without the sample is now 822,355 B). The first measurement (878 kB, +90.9 kB) was before the motion package; motion adds about 9 kB. Per-icon Lucide imports are still required.                                                           |
| `pnpm audit --prod` clean                                        | Yes: `decode-uri-component` (through `query-string` 7.1.3, which `expo-router` 57 requires) is fixed by the root override to 0.5.1, which is ESM-only, plus `patches/query-string@7.1.3.patch` (uses the `default` export a bundler's `require` returns; covered by `tests/unit/query-string-decode.test.ts`). `sprintf-js` (no patched release exists) is removed instead: the root `pnpm.overrides` entry `js-yaml@3>argparse` = 2.0.1 drops the only path to it (js-yaml 3 uses `argparse` only in its CLI). It counted as prod through `react-native`'s peer `@react-native/jest-preset` -> `babel-jest`. Neither new package adds an advisory. |
| Licence MIT                                                      | Verified: `@gluestack-ui/core` and `@gluestack-ui/utils` declare MIT; the CLI templates are MIT (`gluestack/LICENSE`).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| CI image scans                                                   | Not run (Trivy through `image-scan-runner`; needs the images built).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |

## Uniwind adaptations to the gluestack templates

1. **`cssInterop` removed.** Every `cssInterop(X, …)` call and the `nativewind` import were
   deleted from the copied files. Where a component needs a `className` mapping it is wrapped
   with `withUniwind` in `gluestack/uniwind-compat.tsx`: `UIIcon` (size and colour from
   `className`, glyph through `as={LucideIcon}`) and the reanimated `AnimatedView` and
   `AnimatedPressable` (modal, toast).
2. **Provider.** The CLI's provider calls NativeWind's `useColorScheme`. `gluestack/provider.tsx`
   keeps only the core `OverlayProvider` and `ToastProvider`; the theme stays with Uniwind and
   `src/preferences/appearance.ts`.
3. **Colour tokens.** The templates use shadcn names; they were mapped to the 005 tokens:
   `foreground` to `ink`, `background` to `surface`, `primary-foreground` and
   `destructive-foreground` to `on-primary`, `destructive` to `danger`, `muted-foreground` to
   `muted`, `popover`, `secondary` and `input` (as a fill) to `card`, `border` to `divider`,
   `input` (as a border) to `input-border`, `accent` and `muted` (as a fill) to `divider`.
   The action sheet scrim stays `bg-black/50` (theme independent).
4. **Fonts.** `font-body` and `font-roboto` became `font-sans`, `font-heading` became
   `font-display`, and the heading no longer forces `font-sans` or `font-bold` (the display
   font ships one weight, and `tailwind-merge` would otherwise drop `font-display`).
5. **Decorative icons.** The core icon defaults to `role="img"` without a name, which axe
   rejects. `DecorativeIcon` sets `role="presentation"` and `aria-hidden`; the control carries
   the accessible name.
6. **Native heading and table.** Template versions on `@expo/html-elements` (`H1`-`H6`, `Table`,
   `THead`, ...). The heading uses `withUniwind` on each element, as the CLI emits for Uniwind.
   The table cells only add `ref` casts and a `View & Text` prop type so tsc accepts the
   `useRNView` switch. The web versions (`index.web.tsx`) are unchanged.
7. **Action sheet.** Template version with `@legendapp/motion` (`Motion.View` content,
   `createMotionAnimatedComponent(Pressable)` backdrop, `AnimatePresence`), wrapped with
   `withUniwind` so `className` reaches the `style` prop. The content has no `absolute` classes
   (an earlier no-animation version had them; with motion they double the offset and push the
   sheet off screen, which axe cannot detect). Modal and toast use reanimated in the 5.x
   templates, not motion.
8. **Data attributes.** The state styles use `data-[hover=true]:`, `data-[checked=true]:`, and
   so on. On web Uniwind turns the `data-*` props into `dataSet`. On native Uniwind's
   compiler and style store match `data-*` selectors against the component props (checked in
   `uniwind/src/bundler/css-processor/processor.ts` and `core/native/store.ts`); this is
   source-reviewed only, not run on a device.
9. **Left as is.** Utilities that match no Tailwind class in this project (`text-2xs`,
   `tracking-sm`, `shadow-soft-4`, …) were left in place. Stream H should replace them where
   the look matters.
10. **Jest.** `package.json` `jest.transformIgnorePatterns` now transforms `@gluestack-ui/*` and `@legendapp/*`.
    `react-aria` probes `window.screen.orientation` when `NODE_ENV=test`; a test that imports
    gluestack components must define `window.screen` first (see `gluestack-spike.test.tsx`), and
    (the gluestack toast, which needed the `react-native-safe-area-context` jest mock, was removed in T146).

## Shared patterns added in 007

- `dismissible-notice.tsx` (`DismissibleNotice`): a message above a list that stays until the
  person closes it (`role="status"`, labelled close button). Use it for results that must not
  vanish like a 5 s success toast, such as the skipped rows of an attendance save (FR-015).
  `AdminAlert` has no dismiss and is for problems only.

## Added in 010

- `Text` `numeric` prop: tabular figures for prices, counts and times. On the web it adds the
  `tabular-nums` class; on Android it sets `style.fontVariant = ['tabular-nums']`, because
  Uniwind's handling of the class on native is not documented for this version.
- `DialogContent` `sheetOnPhone` prop: below 768 px the dialog is a full-width bottom sheet
  (`max-h-[90vh]`, the body scrolls, a `DialogFooter` child stays pinned as the actions row);
  from 768 px it is the usual centred dialog. Escape (web, Radix) and the Android back button
  call `onOpenChange(false)`. On the web a press dismisses the dialog only if it started and
  ended on the overlay (`isOverlayDismissPress`): the click that opens a `Select` inside the
  dialog is otherwise dispatched to the overlay and closed the dialog (T172).
- `Band` (`band.tsx`): a full-width page section. `tone="surface"` (alabaster) or
  `tone="section"` (sand) sets the background; the inner container is centred at `max-w-6xl`.
  Pages alternate the two tones. `className` overrides the outer padding, `innerClassName` the
  inner container (for example `max-w-3xl` for text pages).
- `PageHeader` `variant="public"`: no sand fill; a short primary rule above a large
  display title, for public pages set inside a `Band`. The default variant is the sand header of
  admin and student screens.

## Not verified

- Android and native rendering, `Uniwind.updateCSSVariables` on native, and native data-attribute
  state styling: no emulator or device here.
- Screen-reader output (TalkBack, VoiceOver, NVDA): only roles and names were inspected.
- Modal `initialFocusRef` fix and the CI image scans.
- iOS: on standby, deferred.

## Link children

`link-pressable.tsx` exports `LinkPressable`, a `Pressable` for use as the child of
`<Link href asChild>` (`Button` does the same mapping). A bare RN `Pressable` there makes every
click a full page load on web, because react-native-web's Pressable overrides the `onClick` that
expo-router injects. `tests/unit/link-aschild-pressable.test.ts` fails on a bare `Pressable`
directly inside `<Link asChild>`.
