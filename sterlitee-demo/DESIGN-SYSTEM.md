# Sterlitee CRM design system

One source for how the CRM looks and behaves. Read this before building or changing any screen.
Status column in the catalogue says what exists today and what the migration plan (`G:/lanja_ki_crm/plan-design-system.md`) adds.

Users: sales executives on phones (outdoors, one hand, slow network), managers and admins on laptops, front-desk staff on a tablet (GRE desk).

## 1. Rules every change must follow

1. **No raw colours outside the token files.** Hex, `rgb()` and `rgba()` live only in `src/styles/tokens.css` and the kiosk block at the top of `src/gre/greDesk.css`. Everywhere else use `var(--token)` or `color-mix()` of tokens. Data files that hold colours as data (`src/theme.ts`, `src/pages/siteMapSvg.ts`) are exempt.
2. **Use the shared components** in `src/ui/`. Do not write a new class for a button, badge, tab, field, tile, banner, empty state, skeleton or dialog.
3. **No native `confirm()`, `prompt()` or `alert()`**, and no hand-built `.ov` overlay, outside `src/ui/`. Use `Dialog` and `ConfirmDialog`.
4. **No inline `style={{…}}` for colour, font size, spacing or radius.** Inline style is allowed only for values computed at run time (a bar width, a grid column count).
5. **Only three breakpoints** (section 2.6). No 640, 700, 900.
6. **Type, spacing and radius come from the scales.** No half-pixel font sizes, no new one-off paddings.
7. **Every interactive element** is at least 44×44px on touch, has a visible focus ring, and has an accessible name.
8. **Every data screen has four states:** loading (skeleton), empty (`EmptyState`), error (`LoadError`) and loaded.
9. **Format money, dates and phones with the helpers** in `src/data/util.ts` (section 4). Never call `toLocaleString` in a page.
10. The guard test `src/styles/designSystem.guard.test.ts` enforces rules 1, 3, 5 and the icon-button label rule. It fails when a file's count goes up. The baseline `src/styles/ds-baseline.json` is locked: it lists only the exceptions that remain (each with a reason: Appearance's white contrast sample; the kiosk breakpoints 899/640 (own scale, `gre/greDesk.css`); `styles/crm-settings.css` 900 (moving to 1100 would change layouts on 901-1100px); `inventory.css` 400px (small-phone grid, below the 600 phone tier); `styles/mobile-admin.css` 900px (held by `mobile.ux.test`, which needs desktop-safe rules); px font sizes and inline styles still to migrate). A new exception fails the test. Never raise a number or add a file to the baseline; use the shared component or token instead. After you remove exceptions, run `DS_BASELINE=write npx vitest run src/styles` to shrink it. New UI must use the components in section 3 (`Button`, `Field`, `Select`, `Tabs`, `Badge`, `Panel`, `DataList`, `Banner`, `EmptyState`, dialogs), not hand-built `<button className=...>` variants, chips, empty states or inline styles.

Code style for `src/ui/`: named exports, function components, props type named `<Component>Props`, no abbreviations in prop names, comments only for a non-obvious why.

## 2. Tokens

Single source: `src/styles/tokens.css`, imported first in `src/main.tsx`. Light values on `:root`, dark on `[data-mode=dark]`.
`--primary` and `--accent` are set at run time by `applyAppearance` in `src/theme.ts` (admin picks the brand); never hard-code navy or gold.

### 2.1 Colour: brand and surfaces (existing names, unchanged)

| Token | Light | Dark | Use |
|---|---|---|---|
| `--primary` | `#181545` | same (admin-set) | Primary button fill, avatar, chart |
| `--accent` | `#C39647` | same (admin-set) | Active-nav marker, tab underline. Never text on white (2.7:1) |
| `--on-primary`, `--on-accent` | `#fff`, `#111` | computed | Text on the two fills |
| `--primary-tx` | `var(--primary)` | primary 30% + white | Brand-coloured text and icons |
| `--primary-2` | primary 82% + white | same | Primary button hover |
| `--accent-tx` | accent 62% + black | accent 80% + white | Accent-coloured text |
| `--bg` | `#fff` | `#121218` | Page |
| `--surface` | `#fff` | `#1a1a22` | Cards, inputs, dialogs |
| `--side` | `#f7f7f5` | `#15151c` | Side nav, board columns |
| `--canvas` | `#fbfbfa` | `#16161d` | Board and preview backgrounds |
| `--soft` | `#f6f6f4` | `#21212a` | Read-only and disabled fields |
| `--hov` | `#f1f1ef` | `#252530` | Hover fill, track of bars |
| `--tint`, `--tint-2` | primary 9% / 5% on surface | 35% / 18% | Selected item, selected row |
| `--line` | `#ebebea` | `#2c2c37` | Borders, dividers |
| `--line-strong` | accent 30% + line | same | Card hover border |
| `--tx` | `#1f1f1f` | `#e9e9ee` | Body text |
| `--tx-2` | `#444` | `#c3c3cc` | Secondary text |
| `--mut` | `#6b6b68` (5.35:1) | `#8e8e9a` (5.34:1) | Labels, hints. Smallest size 12px |
| `--focus` | `var(--primary-tx)` | same | Focus ring: `2px solid`, offset 2px |
| `--chart` | `var(--primary)` | primary 45% + white | Chart marks |

### 2.2 Colour: status tones (new tokens; values already in use as raw hex)

Each tone has a text colour, a soft background and a solid mark. Text on its own background and on `--surface` is at least 4.5:1.

| Tone | `--<tone>` text L / D | `--<tone>-bg` L / D | `--<tone>-solid` |
|---|---|---|---|
| `good` | `#1f6f3a` / `#8fd6a3` | `#dcf3e3` / `#183a24` | `#2e9f5b` |
| `warn` | `#7a5d00` / `#ecd87a` | `#faf0c8` / `#3d3517` | `#d9a21b` |
| `bad` | `#b32d2d` / `#ff9a9a` | `#fbe0e0` / `#4a1f22` | `#d9534f` |
| `info` | `#1d5fa8` / `#9cc2ee` | `#e1ecf9` / `#1d3350` | `#3b82c4` |
| `mute` | `#5a5a57` / `#c9c9c6` | `#ececea` / `#2c2c35` | `var(--mut)` |

Also: `--on-bad:#fff` (text on a destructive button, 6.3:1), `--bad-strong:#8f2323` (its border and hover), `--toast-bg:#2b2b2b`, `--toast-tx:#fff`, `--toast-act:#f0c674`, `--scrim:rgba(20,30,45,.3)`.

Two text values change from today because they fail AA at 12px: yellow `#8a6a00` on `#faf0c8` is 4.43:1 and becomes `#7a5d00` (5.41:1); green `#23773f` becomes `#1f6f3a` for headroom.

### 2.3 Colour: categorical palette (badges for admin-defined lists)

`--cat-<name>` and `--cat-<name>-bg` for `blue, purple, orange, turquoise, yellow, green, red, pink, gray`. Values are today's `.c-*` pairs (`styles.css:34`, dark at `:157`), with three fixes: orange text `#b85c10` to `#9a4b0a` (3.95 to 5.34:1), turquoise `#137a70` to `#0f6e65` (4.46 to 5.24:1), yellow as above. The names match `COLOR_NAMES` in `functions/src/crm/listsLib`, so an admin's colour choice maps straight to a token.

Meaning is never colour alone: a badge always carries its word.

### 2.4 Type

Font: Inter, then system UI. Weights: 400 body, 500 table headers and links, 600 emphasis and headings, 700 big numbers only.

| Token | Desktop | Phone (≤600) | Use |
|---|---|---|---|
| `--fs-xs` | 11px | 11px | Section labels in capitals, tab-bar labels. Nothing smaller |
| `--fs-sm` | 12px | 12px | Hints, badges, field labels, errors |
| `--fs-md` | 13px | 14px | Body, tables, buttons |
| `--fs-lg` | 15px | 16px | Card and drawer titles, panel headings. All inputs on touch are 16px |
| `--fs-xl` | 18px | 18px | Page headings inside content |
| `--fs-2xl` | 24px | 22px | KPI values |
| `--fs-3xl` | 34px | 28px | One hero number per screen |

Line height 1.4 for body, 1.2 for `--fs-xl` and above. Numbers in tables and money use `font-variant-numeric: tabular-nums` (class `.num`).

### 2.5 Space, radius, shadow, layers, sizes

| Scale | Tokens |
|---|---|
| Space | `--sp-1:4px` `--sp-2:8px` `--sp-3:12px` `--sp-4:16px` `--sp-5:24px` `--sp-6:32px` `--sp-7:40px`; `--sp-half:2px` for icon gaps only |
| Radius | `--r-sm:4px` (badges, small marks) `--r-md:6px` (buttons, inputs) `--r-lg:8px` (cards, panels, menus) `--r-xl:12px` (dialogs) `--r-full:999px` (pills, avatars) |
| Shadow | `--sh-1:0 1px 2px rgba(0,0,0,.05)` (cards) `--sh-2:0 8px 24px rgba(0,0,0,.1)` (menus, drawers) `--sh-3:0 12px 40px rgba(0,0,0,.2)` (dialogs). Dark: .3, .45, .6 alpha |
| Layers | `--z-sticky:5` `--z-drawer:20` `--z-actionbar:30` `--z-nav:40` `--z-dialog:50` `--z-dialog-top:60` `--z-toast:70` |
| Sizes | `--h-ctl-sm:28px` (toolbar buttons, desktop) `--h-ctl:32px` (inputs, desktop) `--h-touch:44px` (every control on touch) `--tabbar-h:56px` |

Also in `tokens.css` (added in DS-04, each has a caller): `--fs-input:16px` (touch inputs at any width; `--fs-lg` is 15px on a wide coarse pointer), `--cat-<name>-mark` (pastel mark for colour pickers and swatches, same in both modes), `--bad-fill:#b32d2d` (destructive button fill; `--bad` turns pale in dark mode), `--prev-light`, `--prev-light-side`, `--prev-dark`, `--prev-dark-side` (the light/dark theme preview swatches, fixed in both modes). `--scrim` is `rgba(0,0,0,.55)` in dark. `--tabbar-h:56px` is set only in `styles/mobile-shell.css` (phone), not on `:root`.

Usage: gap inside a control `--sp-1`/`--sp-2`; between fields `--sp-3`; panel padding `--sp-3` phone, `--sp-4` desktop; between panels `--sp-4`; page padding `--sp-3` phone, `--sp-4`/`--sp-5` desktop. Existing 6px, 10px and 14px values move to the nearest step when a file is migrated.

### 2.6 Breakpoints

CSS variables cannot be used in media queries, so write these literals and no others:

| Name | Query | Layout |
|---|---|---|
| Phone | `@media(max-width:600px)` | Bottom tab bar, cards instead of tables, dialogs as full-screen sheets, single column, pinned action bar |
| Tablet | `@media(min-width:601px) and (max-width:1100px)` | Icon rail side nav, top bar wraps, two columns where they fit |
| Desktop | `@media(min-width:1101px)` | Full side nav, tables, drawers |
| Touch | `@media(max-width:600px),(pointer:coarse)` | 44px targets and 16px inputs, any width |

Also allowed: `prefers-reduced-motion` and `prefers-color-scheme`. Test every screen at 360, 390, 768 and 1280px.

### 2.7 Kiosk theme (GRE welcome desk)

`src/gre/greDesk.css` is a separate brand surface for visitors (Playfair Display, navy and gold, 48px targets), scoped under `.gre-desk`. It keeps its own token block (`--navy`, `--gold`, `--ivory`, `--danger`, …) at the top of that file. Rule 1 applies inside it: no hex or `rgba()` below the token block. It does not use CRM components.

## 3. Components

All in `src/ui/`. Import from the component file, e.g. `import { Button } from '../ui/Button'`. `src/ui.tsx` re-exports the older names so existing imports keep working.

Shared states for every interactive component: **hover** `--hov` fill (primary: `--primary-2`); **focus** the global `:focus-visible` ring, never removed; **disabled** opacity .4, `not-allowed`, real `disabled` attribute; **touch** min 44×44px with 8px between targets.

### Actions

**Button** (new wrapper over `.btn`; 354 hand-written `.btn` uses today)
- Purpose: any action. Props: `variant?: 'default' | 'primary' | 'danger' | 'link'`, `size?: 'md' | 'sm'`, `icon?: ReactNode`, `busy?: boolean`, `busyLabel?: string`, `wide?: boolean`, `href?: string` (renders a link that looks like a button), plus native button props. `type` defaults to `"button"`.
- States: `busy` disables the button, sets `aria-busy`, and shows `busyLabel` (default "Saving…"). Width must not jump.
- Rules: label is a verb plus object ("Add lead", "Record payment"). One `primary` per screen or dialog. `danger` only for deletes and irreversible actions, and only inside a `ConfirmDialog` footer. On phones the screen's primary action sits in the pinned bottom bar.
- Not for: toggles (use `Segmented`). For navigation or `tel:`/WhatsApp links pass `href`.

**IconButton** (new wrapper over `.ico`; 70 uses, about 25 without a label)
- Props: `label: string` (required, becomes `aria-label` and `title`), `icon: ReactNode`, native button props.
- Rules: 44×44px hit area on touch. Use only for universally known icons (close, edit, delete, back, more). Anything else gets a text `Button`.

### Status and labels

**Badge** (new; replaces `.chip`, `.hr-pill`, `.inv-pill`, `.inv-badge`, `.trg-badge`, `.cset-tag`)
- Props: `tone?: 'good' | 'warn' | 'bad' | 'info' | 'mute'` or `color?: CategoryColor`, `dot?: boolean` (default true), `children`.
- Shape: `--r-sm`, 20px high, `--fs-sm`. One shape everywhere; no pill variant.
- Use `tone` when the value means good or bad (Paid, Overdue, Approved). Use `color` for categories with no judgement (lead source, role).

**Chip** (exists, `ui/Chip.tsx`): `{ v: string; color?: string }`. Maps a known status word to its colour and renders a `Badge`. Use it for lead, deal, visit, payment and unit statuses so the same word has the same colour on every screen. Admin-defined list items pass their stored `color`.

### Layout

**TopBar** (exists, `ui/TopBar.tsx`): `{ title: string; icon?: ReactNode; children?: ReactNode }`. Exactly one per screen; it is the screen's heading. `children` are the right-side tools. Do not add a second in-page `<h2>` title.

**Panel** (new; `.panel` 64 uses, `.hr-card` 50, `.ap-card`)
- Props: `title?: string`, `actions?: ReactNode`, `children`, `as?: 'section' | 'li' | 'div'`.
- A bordered `--surface` box, `--r-lg`, padding `--sp-3`/`--sp-4`. Heading is an `<h3>` at `--fs-lg`. Use for any grouped content block. The kanban `.card` stays a separate, draggable thing.

**StatTile** (new; `.kpi` in 5 files, `.inv-kpi`, `.hr-stats` in 3 files, three different looks)
- Props: `label: string`, `value: ReactNode`, `hint?: string`, `icon?: ReactNode`, `tone?: Tone`, `href?: string`, `onClick?`.
- Wrap in `<div className="tiles">` (auto-fit grid, min 150px, two per row at 360px). With `href`/`onClick` it renders a link or button and shows hover and focus. Tone tints the tile and never replaces the label.

**DataList** (new; table-to-card switch is built four times: `.tbl`+`.rc`, `.hr-table`+`.hr-cards`, `.co-table`+`.co-cards`, `.wa-table`+`.wa-cards`)
- Props: `columns: { id; header; cell: (row) => ReactNode; align?: 'end'; sortable?: boolean }[]`, `rows`, `rowKey`, `card: (row) => ReactNode`, `onOpen?: (row) => void`, `loading?: boolean`, `error?: { message; onRetry }`, `empty: { message; action? }`, `label: string`.
- Renders `.tbl` from 601px and the `card` list at ≤600px, and owns the loading, error and empty states. Rows with `onOpen` are focusable and open on Enter.
- Not for: the kanban board, the villa grid.
- Paging: draws 50 rows, then "Load more (N left)", and announces the new count. Lists not built on DataList use `useVisibleRows(rows)` and `<LoadMore {...paged} />` from `ui/useVisibleRows`. Pass the full filtered list; totals, counts and CSV use that list, not `visible`.

**DataListView** (exists, `ui/DataList.tsx`)
- The stateless table and cards inside `DataList`: it draws every row it is given. Screens use `DataList`.

**FilterBar** (new; `.top-r` tools, `.inv-filters`, `.cl-filters`, `.views`)
- Props: `label?: string`, `children` (a search `Field`, `Select`s, a `Segmented`).
- Desktop: one wrapping row. Phone: search full width, the rest in one horizontally scrolling row. Every select keeps a visible or `aria-label` name, and shows its current value ("Facing: All").

### Navigation inside a screen

**Tabs** (exists, `ui/Tabs.tsx`; replaces five looks: `.hr-tabs`, `.set-tabs`, `.gd-tabs`, `.seg` with `role="tablist"`, inventory view buttons)
- Props: `tabs: { id; label; count?: number; alert?: boolean }[]`, `active`, `onChange`, `label: string`.
- Use to switch between sections of one screen. Underline style, `role="tablist"`/`tab`/`aria-selected`, arrow keys move, scrolls sideways on phones.

**Segmented** (wrapper over `.seg`, 12 uses in 9 files)
- Props: `options: { id; label; icon? }[]`, `value`, `onChange`, `label: string`.
- Use to pick one of 2 to 4 values that change a view or a form answer (Board/Table, Today/Tomorrow). `role="group"` with `aria-pressed`. More than 4 options: use a `Select`.

### Forms

**Field** (new wrapper over `.in`; 202 uses in 35 files, plus `.cset-field`, `.hr-form label`, `.trg-field`)
- Props: `label: string`, `error?: string`, `hint?: string`, `required?: boolean`, `children` (one input, select or textarea).
- Label above the control. Error below it in `--bad` with `role="alert"`, wired with `aria-describedby` and `aria-invalid`. Replaces the five error classes (`.err`, `.hr-error`, `.cset-error`, `.rt-err`, `.login-err`).
- Rules: single column on phones; validate on blur with a specific message ("Enter a 10-digit phone number"); set `type`/`inputMode`/`autoComplete`/`enterKeyHint`; 16px text and 44px height on touch; never placeholder-only labels; mark optional fields "(optional)", not required ones with a star.

**Select** (new; replaces `.mini`, `.inline-sel`, `.lead-status`, `.sel`)
- Props: `label: string`, `options: { value; label }[]`, `value`, `onChange`, `compact?: boolean`, `hideLabel?: boolean`.
- `compact` is the in-row status select. A status change that has consequences (Lost, Booked, Paid) opens its dialog; it never saves silently.

**ListEditor** (exists, `pages/crmSettings/ListEditor.tsx`): `{ items; onChange; blank; noun; withColor?; extra? }`. The one way an admin edits a list: rename, reorder, hide, add, delete (custom items only). Use it for every admin-configurable list; do not build another add-row.

**SectionFrame** (exists, `pages/crmSettings/section.tsx`): settings section with a pinned Save bar and error list. Use for every settings section.

### Feedback

**Dialog**, **ConfirmDialog** (exist, `ui/Dialog.tsx`). `Dialog`: `title, onClose, children, footer?, dirty?, size?: 'wide' | 'xl', bodyClass?, busy?, top?`. `ConfirmDialog`: `title, body, confirmLabel, cancelLabel?, destructive?, busy?, top?, onConfirm, onCancel`.
- Focus is trapped and returns to the opener; Escape and backdrop ask "Discard changes?" on a changed form; full-screen sheet on phones.
- Confirm only what cannot be undone or costs money; the body names the thing and the amount; the button repeats the verb ("Delete lead"), never "OK" or "Yes". For reversible actions, act at once and offer Undo in the toast.

**Toast** (exists as `notify(message, action?)` from `useSharedDocuments`, rendered by `auth/SyncNotice.tsx`)
- One toast at a time, bottom centre above the tab bar, about 4 seconds, longer with an action. `role="status"`, or `role="alert"` for failures. Use to confirm a save ("Visit scheduled") and to offer Undo. Not for errors the user must fix in a form.

**Banner** (new; `.note` 22 uses, `.inline-note`, `.note-inline`, `.inv-banner`, `.cp-result`, `.warn`)
- Props: `tone: 'info' | 'warn' | 'good' | 'bad'`, `children`, `action?: { label; onClick }`, `second?: { label; onClick }` (a second button, such as "Later").
- A message that stays on the screen while it is true ("Not connected to WhatsApp"). `bad` uses `role="alert"`.

**EmptyState** (exists, `ui/EmptyState.tsx`): `{ message: string; action?: { label; onClick } }`. Says why it is empty and offers the next step ("No site visits this week." + "Schedule visit").

**SkeletonRows**, **SkeletonCards** (exist, `ui/Skeleton.tsx`): `{ rows? | cards?; label? }`. Show while the first load is pending. Never the text "Loading…" on a full screen.

**LoadError** (exists, `ui/LoadError.tsx`): `{ message: string; onRetry?: () => void }`. Says what failed and gives Retry when `onRetry` is given.

### Adding or changing a component

1. Check the catalogue first. Extend an existing component with a variant before making a new one.
2. A new shared component needs the same pattern in at least three screens. Until then keep it local to the page.
3. File `src/ui/<Name>.tsx`, named export, `<Name>Props` type, styles in the matching `src/ui/*.css` using tokens only.
4. Cover hover, focus, disabled, loading and error where they apply; check 360px and dark mode; contrast AA.
5. Add a test beside it, add the entry to this file, and run the guard test.

## 4. Words and formats

- **Plain language.** Short sentences, everyday words, sentence case. Say what happened and what to do next: "Could not save. Check your connection and try again."
- **Buttons are verbs:** "Add lead", "Schedule visit", "Record payment", "Save changes". Cancel is "Cancel"; in a discard prompt, "Keep editing" and "Discard".
- **One name per thing.** Lead, Deal, Site visit, Task, Villa, Booking, Payment. Do not mix "Site visit" with "Meeting" or "Villa" with "Unit" on screen.
- **Money:** `inr(n)` gives `₹4,29,32,480` (Indian grouping, no decimals). `inrShort(n)` gives `₹66.2 Cr`, `₹7 L` for tiles and cards only; show the full figure wherever someone decides or approves. Always the `₹` sign, never "Rs." or "INR".
- **Dates and times** are always shown in IST (`Asia/Kolkata`), whatever the device clock: `fmtDate` gives `05 Dec 2026`; `fmtDT` gives `05 Dec 2026, 4:30 pm`; `fmtRelative` gives `14 d ago` and is always paired with the date. Date inputs use the native picker.
- **Phones:** `formatIndianPhone` gives `+91 98765 43210`; a phone number on screen is a `tel:` link.
- **Empty values** show an en dash, not "N/A", "null" or blank.
- **Counts** agree in number: "1 lead", "2 leads".

## 5. Accessibility checklist (WCAG 2.2 AA)

- Text contrast 4.5:1; large text and UI parts 3:1. Check both modes.
- 44×44px targets on touch, 8px apart; nothing depends on hover.
- Every icon-only button has a label; every input has a label; errors are announced.
- Keyboard: everything reachable in order; focus visible; dialogs trap and return focus; browser Back closes sheets.
- Status is a word plus colour, never colour alone.
- Motion respects `prefers-reduced-motion` (global rule in `styles.css`).
