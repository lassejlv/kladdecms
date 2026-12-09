# kladdecms design system

Dark-only admin UI for kladdecms. Component anatomy comes from the Notra UI kit; colours come from Cursor Dark. It is the design source of truth for the admin (TanStack Start + React + Tailwind v4) and wins over generic taste rules inside this repo; where it settles a conflict with Lasse's TASTE.md, the note says so.

Files:

- `src/styles/tokens.css`: the tokens. Plain CSS custom properties on :root (source of truth) plus a Tailwind v4 `@theme inline` mapping and semantic radius utilities. `src/styles/app.css` imports Tailwind, the tokens and Inter.
- `src/components/ui/`: the components below, built on Base UI. Change a component there, never per screen.
- The static reference rendering (preview.html) lives in the cms Captain's drive under handoffs/design-system/.

## Sources

| What                 | Where                                                                                                                                                                                                                                                        | Used for                                                                                          |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------- |
| Notra UI kit (Paper) | https://app.paper.design/file/01M7SGPKB0TXS7VS3EJQBRQWBF, pages Foundations (p-2-0) and Core Components (p-3-0), read with get_jsx / get_computed_styles                                                                                                     | Anatomy, sizes, paddings, radii, states, motion                                                   |
| Notra registry       | https://ui.usenotra.com/r/registry.json, items `notra-*` (button, input, textarea, select, combobox, checkbox, radio-group, switch, dropdown-menu, command, dialog, sonner, tooltip, kbd, alert, table, sidebar)                                             | Components the Paper kit doesn't draw (fields, dialog, command, alert) and exact Tailwind classes |
| Cursor Dark          | Cursor 3.33.23 Linux .deb, `resources/app/extensions/theme-cursor/themes/cursor-dark-color-theme.json` (package `cursor-themes` 0.0.2, sha256 f0b56255b2063051…). The theme id is still "Cursor Dark"; this build labels it "Grok Build Dark" in the picker. | Every hue and background                                                                          |

Light mode, the Notra violet and Notra's blue-tinted greys are deliberately not used.

## Principles

1. **Calm chrome, loud content.** Chrome is neutral: two Cursor greys and one ink in alpha steps. Hue appears only for the one primary action, links, status and code.
2. **One primary per screen.** Each page bar holds at most one accent button (New post, Publish changes). Everything else is neutral, ghost or a menu.
3. **Flat controls, depth on surfaces.** Buttons, menus, toasts and tooltips are flat fills: no vertical gradients, no inset white rims, no `hover:brightness`. Depth comes from surface steps, hairlines and soft black shadows on raised surfaces.
4. **Alpha neutrals.** Text, borders and quiet fills are steps of #F5F5F5 over whatever surface they sit on. Never a fixed grey hex for text or lines.
5. **Dense but soft.** 32px controls, 32px menu rows, 48px table rows and bars; squircle corners with concentric inner radii.
6. **Sentence case, weight 500.** No uppercase anywhere (labels, table headers, eyebrows, kbd text excepted for ⌘/⇧ glyphs). Titles never go above weight 500.
7. **Kit values, not vibes.** Rebuild components from the measurements here and in the registry. Never build "in the spirit of" Notra from a screenshot.

## Using the tokens

```css
/* app.css */
@import "tailwindcss";
@import "./tokens.css";
```

`tokens.css` sets `--color-*: initial`, so Tailwind's default palette (`bg-blue-500`, `text-zinc-400`) does not exist. Use semantic names only:

| Purpose  | Utilities                                                                                                                                                                                                           |
| -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Surfaces | `bg-ground` `bg-panel` `bg-raised` `bg-overlay` `bg-dialog` `bg-backdrop`                                                                                                                                           |
| Text     | `text-fg` `text-fg-secondary` `text-fg-muted` `text-fg-icon` `text-fg-subtle` `text-fg-faint`                                                                                                                       |
| Lines    | `border-line` `border-line-strong` `border-line-hover` `border-line-focus`                                                                                                                                          |
| Fills    | `bg-fill` (hover) `bg-fill-selected` `bg-fill-strong` `bg-fill-strong-hover` `ring-ring`                                                                                                                            |
| Accent   | `bg-accent` `hover:bg-accent-hover` `text-accent-fg` `text-link` `text-highlight`                                                                                                                                   |
| Status   | `text-success` `text-warning` `text-danger` `text-info` (+ `-strong`), `bg-danger-solid`; tints via `bg-success/12` etc.                                                                                            |
| Radius   | `rounded-kbd` `rounded-check` `rounded-item` `rounded-control` `rounded-popover` `rounded-tooltip` `rounded-card` `rounded-shell` `rounded-dialog` (each adds `corner-shape: squircle`), `rounded-full` stays round |
| Shadow   | `shadow-control` `shadow-field` `shadow-card` `shadow-panel` `shadow-popover` `shadow-dialog`                                                                                                                       |
| Type     | `text-2xs` `text-xs` `text-compact` `text-sm` `text-base` `text-lg` `text-xl` `text-2xl`, `font-sans` `font-mono`                                                                                                   |
| Layout   | `w-sidebar` (256) `w-inspector` (320) `max-w-content` (672)                                                                                                                                                         |

shadcn/Notra names (`background`, `foreground`, `muted`, `primary`, `popover`, `card`, `destructive`, `sidebar-*`, `table-shell`, `table-card`, …) are aliased to the same values, so Notra registry components drop in. When you copy a registry component, strip its gradient, inset-highlight and `hover:brightness` classes (principle 3) and swap `uppercase tracking-wider` labels for sentence case.

Set `<html class="dark">` and `color-scheme: dark` (tokens.css does the latter). There is no light theme.

Fonts: self-host Inter Variable (one woff2; it renders æ, ø, å) as `"Inter Variable"`; mono is Geist Mono if you ship it, else the system monospace stack. No other webfonts.

## Colour

### Grounds

| Token        | Value     | Cursor key                                                  | Role                                          |
| ------------ | --------- | ----------------------------------------------------------- | --------------------------------------------- |
| `--ground`   | #141414   | sideBar / activityBar / titleBar / panel / menu .background | Window, sidebar, table and card shells        |
| `--panel`    | #191919   | editor.background, input.background                         | The inset work panel; the page you work on    |
| `--raised`   | #1F1F1F   | (Notra table-card)                                          | Inner card of a dualtone shell, table cells   |
| `--overlay`  | #141414   | menu.background, editorWidget, notifications                | Menus, select popups, toasts, command palette |
| `--dialog`   | #191919   | editor.background                                           | Dialogs, sheets                               |
| `--backdrop` | black 40% | (Notra dialog overlay)                                      | Behind dialogs; add `backdrop-blur-xs`        |

Overlays are darker than the panel they float over, exactly as Cursor's menus are darker than its editor; the 12% ink edge and the shadow separate them.

### Ink ladder (#F5F5F5)

| Token            | Alpha | On panel ≈ | Contrast | Use                                              |
| ---------------- | ----- | ---------- | -------- | ------------------------------------------------ |
| `--fg`           | 100%  | #F5F5F5    | 16.1     | Titles, body, values                             |
| `--fg-secondary` | 82%   | #CDCDCD    | 11.1     | Idle nav rows, long prose in the editor          |
| `--fg-muted`     | 62%   | #A1A1A1    | 6.8      | Meta, descriptions, table headers, property keys |
| `--fg-icon`      | 54%   | #909090    | 5.5      | Idle icons                                       |
| `--fg-subtle`    | 48%   | #838383    | 4.6      | Placeholders, counts, shortcuts, group labels    |
| `--fg-faint`     | 34%   | #646464    | 3.0      | Disabled text only                               |

| Token                 | Alpha | Cursor key                                 | Use                                                        |
| --------------------- | ----- | ------------------------------------------ | ---------------------------------------------------------- |
| `--line`              | 8%    | sideBar.border, panel.border (#F5F5F514)   | Hairlines, row dividers, bar bottoms, shells               |
| `--line-strong`       | 14%   | button.secondaryBackground step            | Field edges, checkbox edges                                |
| `--line-hover`        | 20%   | input.border, focusBorder (#F5F5F533)      | Field hover                                                |
| `--line-focus`        | 34%   |                                            | Field border while focused                                 |
| `--fill`              | 5%    |                                            | Hover step on ghost rows and buttons, muted fills          |
| `--fill-selected`     | 8%    | list.activeSelectionBackground (#F5F5F514) | Selected nav row, highlighted menu row, selected table row |
| `--fill-strong`       | 14%   | button.secondaryBackground (#F5F5F524)     | Neutral button, select trigger, switch track               |
| `--fill-strong-hover` | 20%   | button.secondaryHoverBackground            | Its hover                                                  |
| `--ring`              | 20%   | focusBorder                                | 3px focus ring on every focusable control                  |
| `--selection`         | 14%   |                                            | `::selection`                                              |

### Accent, links, status

| Token                   | Value             | Cursor key                                              |
| ----------------------- | ----------------- | ------------------------------------------------------- |
| `--accent`              | #1372DA           | button.background                                       |
| `--accent-hover`        | #257CDC           | accent + 8% ink (see decisions)                         |
| `--accent-fg`           | #FFFFFF           | (4.7:1 on accent)                                       |
| `--link`, `--info`      | #8FBFFF           | textLink.foreground, terminal.ansiBlue                  |
| `--info-strong`         | #71AEFF           | charts.blue                                             |
| `--highlight`           | #5BC6B3           | list.highlightForeground (matched characters in search) |
| `--success` / `-strong` | #73D697 / #41CB7E | gitDecoration.added / charts.green                      |
| `--warning` / `-strong` | #F9B25A / #F69F16 | inputValidation.warningForeground / charts.yellow       |
| `--danger` / `-strong`  | #FF7F7A / #FF6161 | errorForeground / charts.red                            |
| `--danger-solid`        | #B24444           | #FF6161 + 30% black, the fill under white text (5.1:1)  |

Status shows as tone text on a 12% tone tint (`--tint`), as in Notra's dark badges, toasts and alerts. Status colour is never used for chrome.

### Syntax (code blocks, JSON fields, API previews)

Not in tokens.css yet: add these as `--syntax-*` tokens when the first code view ships. From Cursor Dark tokenColors: keyword #FF9690, string #AD90FF, number #FFACCB, function #FF8750, type/constant/property #ACCFFF, tag #73D697, attribute #DED6FF, builtin #5BC6B3, comment ink 60% italic, punctuation `--fg-muted`.

### Notra role → kladdecms token

| Notra dark role                            | Notra value              | kladdecms                                                |
| ------------------------------------------ | ------------------------ | -------------------------------------------------------- |
| background                                 | #131316                  | `--panel` #191919 (work) and `--ground` #141414 (chrome) |
| sidebar                                    | oklch(17% .006 270)      | `--ground`                                               |
| shell / table-shell                        | #161616                  | `--ground`                                               |
| table-card                                 | #1F1F1F                  | `--raised`                                               |
| popover                                    | gradient #252629→#161616 | `--overlay` flat                                         |
| foreground                                 | #FAFAFA                  | `--fg` #F5F5F5                                           |
| muted-foreground                           | oklch(77% .006 270)      | `--fg-muted`                                             |
| border / sidebar-border / table-row-border | oklch(31%) / #292929     | `--line`                                                 |
| input                                      | oklch(33%)               | `--line-strong`                                          |
| muted / secondary                          | oklch(27% .006 270)      | `--fill` / `--fill-strong`                               |
| sidebar-accent / -foreground               | oklch(24.5%) / violet    | `--fill-selected` / `--fg`                               |
| primary, ring, brand-violet                | oklch(60.6% .219 292.7)  | `--accent` (Cursor blue) and `--ring` (neutral)          |
| destructive                                | oklch(65% .21 25)        | `--danger` text, `--danger-solid` fill                   |
| success / warning                          | oklch(70% .125 155 / 55) | `--success` / `--warning`                                |

## Type

Inter Variable first, then the system stack (Notra's components render in the system UI font; Inter keeps Linux and Windows consistent and covers æøå). Tabular numbers (`tabular-nums`) in tables, counts and dates.

| Role                                                | Size / line                    | Weight                | Notes                              |
| --------------------------------------------------- | ------------------------------ | --------------------- | ---------------------------------- |
| Entry title (editor)                                | 24 / 32                        | 500                   | tracking -0.01em, borderless field |
| Page title (settings pages)                         | 20 / 28                        | 500                   | tracking -0.01em                   |
| Dialog title, section title                         | 18 / 24                        | 500                   |                                    |
| Bar title, card heading, labels, menu-free emphasis | 14 / 20                        | 500                   |                                    |
| Body, inputs, menu rows, table cells                | 14 / 20                        | 400                   |                                    |
| Editor prose                                        | 15 / 24                        | 400                   | `--fg-secondary`                   |
| Small button, compact select                        | 12.8 / 19.2                    | 500                   | Notra `text-compact`               |
| Meta, help, badges (sm), kbd                        | 12 / 16                        | 400 (badges, kbd 500) |                                    |
| Mono                                                | 12 / 16 or 12.5 / 20 in blocks | 400                   |                                    |

**Floor (Lasse, 2026-12-08: "alt ser så zoomed ud"):** body, nav, table and form text is at least 14px and never 12–13px as the default; sidebar rows and controls are 32–36px; the bar title is at least 14px weight 500. Only meta text (counts, timestamps, hints, badges, kbd) may be 12–13px. Keep the root font-size at the browser's 16px and put the 14px UI size on `body` (`--text-ui`): Tailwind's spacing and control heights are in rem, so a 14px root shrinks every row and button by 12.5% and the whole app reads as zoomed out.

Never weight 600/700, never `uppercase`, letter-spacing 0 below 18px. The Notra kit itself uses 600 for headings; we override to 500.

## Spacing and sizing

4px grid (Tailwind default `--spacing: 0.25rem`).

| Thing                       | Value                                                                       |
| --------------------------- | --------------------------------------------------------------------------- |
| Control heights             | xs 24 · sm 28 · default 32 · lg 36; inputs share these heights              |
| Control padding             | 10px inline (xs 8, lg 12); icon 16px; gap 6px (xs 4)                        |
| Menu / command / select row | min 32px, padding 6px 10px, gap 8px; popup padding 4px                      |
| Sidebar row                 | 32px, padding 0 8px, gap 8px; sub-rows 28px                                 |
| Table                       | header 40px, rows 48px, cell padding 0 16px                                 |
| Bars                        | 48px (sidebar header and panel bar share this height and centre line)       |
| Sidebar                     | 256px, padding 8px; icon rail 48px                                          |
| Inspector                   | 320px, padding 16px, property rows 32px with a 96px key column              |
| Reading column              | 672px max (Notra `--container-content`)                                     |
| Shell inset                 | 8px from top, right and bottom of the window                                |
| Field stack                 | label → control 8px; control → help 8px; between fields 24px                |
| Dialog                      | padding 24px, gap 20px, footer padding 16px 24px, width 400px (max 384–512) |

## Radius

Squircle corners with `corner-shape: squircle` (Chrome 139+). The `rounded-<token>` utilities set it; browsers without support get a round radius at about 62% of the squircle value (how Paper approximates it).

| Token   | Squircle | Fallback | Used on                                             |
| ------- | -------- | -------- | --------------------------------------------------- |
| kbd     | 4        | 2.5      | Kbd chips, tooltip key chips                        |
| check   | 6        | 4        | Checkbox                                            |
| item    | 10       | 6        | Menu, select, command and sidebar rows              |
| control | 12       | 8        | Buttons, inputs, select triggers, segmented tabs    |
| tooltip | 10       | 6        | Tooltip                                             |
| popover | 14       | 9        | Menus, select popup, toast, command palette         |
| card    | 14       | 9        | Inner card of a dualtone shell; alerts; code blocks |
| shell   | 16       | 10       | Card and table shells, the inset app panel          |
| dialog  | 20       | 12       | Dialogs, sheets                                     |
| full    | 999      | 999      | Badges, chips, avatars, radios, switches            |

Inner radius = outer minus padding: a 2px-padded table shell (16) holds 13px cell corners; a 2px segmented track (12) holds 10px tabs.

## Elevation

| Token            | Value                                                                             | Used on                                           |
| ---------------- | --------------------------------------------------------------------------------- | ------------------------------------------------- |
| `shadow-control` | 0 1px 2px black 40%                                                               | Solid buttons, select trigger                     |
| `shadow-field`   | inset 0 1px 2px black 35%                                                         | Inputs, textareas (recessed)                      |
| `shadow-card`    | inset 0 1px 0 white 5%, inset ring white 1.5%, inset 0 12px 18px -16px white 3.5% | Raised inner cards (Notra dark table-card shadow) |
| `shadow-panel`   | 0 0 0 1px `--line`, 0 1px 2px black 40%                                           | Inset app panel                                   |
| `shadow-popover` | 0 0 0 1px ink 12%, 0 2px 4px black 30%, 0 16px 32px -8px black 60%                | Menus, select, toast, command, combobox           |
| `shadow-dialog`  | 0 0 0 1px ink 12%, 0 24px 64px -16px black 70%                                    | Dialogs                                           |

Never a coloured glow, never a radial wash behind content.

## Motion

| Interaction                        | Change                                             | Duration            | Easing                               |
| ---------------------------------- | -------------------------------------------------- | ------------------- | ------------------------------------ |
| Hover / focus on controls          | colour, background, box-shadow                     | 150ms               | `--motion-ease-standard` (.4,0,.2,1) |
| Menu, select, tooltip open         | opacity 0→1, scale .97→1 from `--transform-origin` | 150ms (out 100ms)   | `--motion-ease-out` (.23,1,.32,1)    |
| Dialog open                        | opacity, scale .96→1; backdrop opacity             | 200ms (out 150ms)   | ease-out                             |
| Button label swap in               | opacity 0→1, translateY .45em→0, blur 4→0          | 280ms               | (.23,1,.32,1)                        |
| Button label swap out              | opacity 1→0, translateY 0→-.45em, blur 0→4         | 360ms               | (.45,0,.25,1)                        |
| Loading dots                       | opacity .45↔1, translateY 0↔-.3em, staggered       | 1s loop             | ease-in-out                          |
| Segmented tab change               | indicator position, label                          | 200ms               | (.22,1,.36,1)                        |
| Sidebar collapse to rail           | width; labels opacity                              | 400ms / 150ms       | (.25,.5,.15,1)                       |
| Shimmer text (Saving…, Searching…) | background-position 100%→0%                        | 1.7s loop, seamless | linear                               |

Respect `prefers-reduced-motion`: transitions off, shimmer static. Keyboard-triggered actions (⌘K, ⌘S) don't animate the triggering control. No looping glow or light sweep around surfaces (Notra's Edge Light is excluded).

## Icons

Lunicons only (https://lunicons.app), outline style, never Lucide or another set. Icons are vendored as React components in `src/components/icons/` with `npx lunicons-cli add <names> --format react --style outline --dir src/components/icons` and committed, so builds and CI never need the license key. The key is the `LUNICONS_KEY` env var on the machine that adds icons; it is never committed, written to a config file or logged, and icons are never fetched at runtime.

Drawn on a 24px grid with a 2px stroke; render them at 16px in controls, menus and rows (14px in xs buttons and breadcrumbs) so the stroke reads at about 1.33px, like the kit. Colour is `currentColor`: idle icons are `text-fg-icon`, icons inside buttons follow the button text. Every vendored icon carries `aria-hidden="true"`; an icon-only button gets an `aria-label`.

## Components

All values are dark-mode values. "Kit" = Paper artboard measurement; "registry" = ui.usenotra.com class names.

### Button

Base: inline-flex, centre, gap 6px, height 32, padding 0 10px, `rounded-control`, 1px transparent border (keeps widths equal across variants), text 14/20 weight 500, icons 16px in currentColor.

| Variant      | Rest                                      | Hover                  | Use                                                  |
| ------------ | ----------------------------------------- | ---------------------- | ---------------------------------------------------- |
| primary      | `bg-accent text-accent-fg shadow-control` | `bg-accent-hover`      | The one primary action per screen                    |
| neutral      | `bg-fill-strong text-fg`                  | `bg-fill-strong-hover` | Secondary actions (Preview, View all), "…" menus     |
| inverse      | `bg-fg text-ground shadow-control`        | ink 90%                | Rare high-emphasis non-primary (onboarding Continue) |
| ghost        | transparent, `text-fg`                    | `bg-fill`              | Toolbar buttons, Add field                           |
| ghost-muted  | `text-fg-muted`                           | `text-fg bg-fill`      | Cancel, quiet actions                                |
| danger       | `bg-danger-solid text-fg shadow-control`  | `--danger-solid-hover` | Page/section-level delete and its confirm button     |
| danger-ghost | `text-danger`                             | `bg-danger/12`         | Per-row and icon deletes, Revoke                     |
| link         | `text-link`, no padding                   | underline, offset 3px  | Inline in help and empty states                      |

Sizes: xs 24 (px 8, 12/16, icon 14, gap 4), sm 28 (px 10, 13/20), default 32, lg 36 (px 12), icon = square of the height. Focus-visible: `ring-3 ring-ring` (3px ink 20%). Disabled: opacity 50%, no pointer events. Loading: label swaps to three 4px dots (motion table), width held; `aria-busy`. Progress (uploads): fill from the left, then fade (Notra `progress` prop).

Rules: a delete/remove/revoke trigger is always red, on the page and in its dialog. Buttons in one row share one size. One primary per bar.

### Input, textarea, input group

Recessed surface (registry `FIELD_SURFACE`): height 32 (sm 28, lg 36), padding 0 10px (sm 8, lg 12), `rounded-control`, 1px `border-line-strong`, background `--panel` mixed with 8% black, `shadow-field`, text 14/20, placeholder `text-fg-subtle`.

States: hover border `line-hover`; focus-visible border `line-focus`, background `--panel`, `ring-3 ring-ring`; invalid border `danger-strong`/60, ring `danger-strong`/25, help text turns `text-danger`; disabled opacity 50%, cursor not-allowed.

Textarea: same surface, padding 8px 10px, `field-sizing: content`, min 64px, max 240px, no resize handle. Input group: same surface on the wrapper, focus ring on the wrapper when the inner control is focused; addons (prefix like `kladde.dev/blog/`, icons, kbd) in `text-fg-subtle` with 10px inline padding.

Field: label 14/14 weight 500 `text-fg` → 8px → control → 8px → help 12/16 `text-fg-muted`. Required fields mark with a muted "Required" in help, never a red asterisk.

### Select and combobox

Always the kit's select built on Base UI, never a native `<select>`.

Trigger: neutral button surface (`bg-fill-strong shadow-control`), height 32, padding 0 10px, gap 6px, `justify-between`, value 14/20 weight 400, chevrons-up-down 16px `text-fg-icon`. Compact property variant (inspector rows): ghost, height 28, 12.8/19.2.

Popup: `bg-overlay rounded-popover shadow-popover`, padding 4px, min-width = trigger, max-height min(24rem, available). Group label 12/16 weight 500 `text-fg-subtle`, padding 8px 10px 4px. Item 32px, padding 6px 34px 6px 10px, `rounded-item`; highlighted `bg-fill-selected text-fg`; selected shows a 16px check at right 10px; disabled opacity 50%. Separator 1px `bg-line`, margin 4px 6px. Combobox: an input-group trigger; matched characters in `text-highlight`; chips for multi-select are sm badges with a remove ✕.

### Checkbox, radio, switch

Neutral, not accent (Lasse's rule for toggles).

- Checkbox 16px, `rounded-check`, 1px ink 25% border on `bg-fill`; checked: `bg-fg` with a 12px check in `--ground`, stroke 3; check draws in with stroke-dashoffset 200ms. Indeterminate: a 8px dash.
- Radio 16px circle, same rest state; checked: `bg-fg` with a 6px `--ground` dot.
- Switch 32×18 track, `bg-fill-strong` with `inset 0 1px 2px black 30%`, 14px thumb #E5E5E5; checked: track `bg-fg`, thumb `--ground`, moves 14px in 200ms (.23,1,.32,1).
- All: focus `ring-3 ring-ring`, invalid border `danger-strong`, disabled 50%. Label 14/20 with 8px gap.

### Dropdown menu

Same surface as the select popup, width 224px default. Rows: optional 16px icon (`text-fg-icon`), label 14/20 `text-fg`, trailing shortcut 12px `text-fg-subtle` or a chevron for submenus. Group labels sentence case (the registry's uppercase eyebrow is overridden). Destructive row: icon and label `text-danger`, always last, after a separator. Highlight `bg-fill-selected` (Notra dark adds an inset 4% top line; we drop it, flat rule).

### Command palette (⌘K)

Dialog-positioned at `top: min(15vh, 8rem)`, width 560 (sm:max-w-lg), `bg-overlay rounded-popover shadow-popover`, overflow hidden. Input row 48px, padding 0 14px, gap 8px, search icon, `border-b border-line`, esc kbd at right. List max-height 320px, padding 4px, rows as menu rows with `text-highlight` on matches and a right-aligned muted context (collection name). Footer 36px with kbd hints in `text-fg-subtle`. Groups: Entries, Collections, Actions.

### Tooltip and kbd

Tooltip: inverted, `bg-fg text-ground`, 12/16, padding 6px 10px (registry `px-2.5 py-1`), `rounded-tooltip`, shadow 0 6px 16px -4px black 50%, max-width 320. Open delay 600ms, instant between neighbours. Key chips inside: ground 10% fill, `rounded-kbd`, weight 500.

Kbd: min 20×20, padding 0 5px, `rounded-kbd`, inset 1px `line-strong`, 12/16 weight 500 `text-fg-muted`. Glyphs ⌘ ⇧ ⌥ ↵ ↑ ↓ esc.

### Dialog

Backdrop `bg-backdrop`, no blur. Panel `bg-dialog rounded-dialog shadow-dialog`, width 400 (max `calc(100% - 2rem)`), padding 24, gap 20. Title 18/24 weight 500 (registry is semibold; overridden), description 14/20 `text-fg-muted` 8px below. Close: ghost icon-sm at top 16 right 16. Footer: `border-t border-line`, padding 16px 24px, bled to the edges, actions right-aligned: ghost-muted Cancel, then the action. A destructive confirm uses the danger button; its label repeats the verb ("Delete entry", never "OK"). Variants: `overflow="body"` with a scrolling body (max 85svh) for long forms; stacked dialogs scale the one behind to 95% (registry `use-dialog-stack`).

### Toast (Sonner)

Bottom-right, gap 8, width 356. Surface `bg-overlay rounded-popover shadow-popover`, padding 12, gap 10, items centred. Icon tile 24px, 8px radius: neutral `bg-fill-selected`, or tone/12 with tone icon (success circle-check, error circle-x, warning triangle, info i, loading spinner). Title 14/20 weight 500; description 12.8 `text-fg-muted`. Action: neutral xs button; cancel: ghost xs. Close appears on hover as a 20px round button at the top-left corner.

Copy-to-clipboard never toasts; the control shows "Copied" or a check in place for 1.5s.

### Alert (inline)

Full width, `rounded-card`, padding 14, gap 10, `bg-fill` with inset 1px `line`. Tone icon tile 24px (tone/12). Text 14/20, links `text-fg` weight 500 with an underline at ink 30%. Used for "This entry has changes that aren't published", schema warnings, API key shown once.

### Badge

Full pill (`rounded-full`). sm: height 20, padding 0 8px, 12/16 weight 500. md: height 24, padding 0 10px, 14/20 weight 500. Optional 6px dot or 14px icon, gap 4. Neutral: `bg-fill-selected text-fg-secondary`. Tones: tone text on tone 12%. Faint: no fill, inset 1px `line-strong`, `text-fg-subtle`.

Entry status map (use these everywhere: lists, inspector, toasts):

| Status                   | Badge               |
| ------------------------ | ------------------- |
| Draft                    | neutral             |
| Published                | success, with dot   |
| Changes not published    | warning             |
| Scheduled · date         | info, calendar icon |
| Archived                 | faint               |
| Failed (webhook, import) | danger              |

### Tabs

Segmented (Notra icon tabs): track height 32, padding 2, gap 2, `rounded-control`, `bg-fill` with inset 1px `line`. Tab height 28, padding 0 10px, gap 6px, radius control − 2, label 14/20 weight 500 `text-fg-muted`; active `bg-fill-selected text-fg` with 0 1px 2px black 30% and inset 1px `line`. Indicator glides 200ms. Use for view switches inside a page (Entries / Schema / Webhooks, All / Mine).

Underline (gap, not in kit): 20px gap, labels 14/20 weight 500 `text-fg-muted`, active `text-fg` with a 1px `--fg` line on the `border-line` baseline. Use for entry editor sections (Content / SEO / History).

### Table (dualtone)

Shell `bg-ground rounded-shell` with inset 1px `line`, padding 2. Header row sits on the shell: 40px, 14/20 weight 400 `text-fg-muted`, sort chevrons `text-fg-icon`. Body is one raised card (`bg-raised shadow-card`, radius shell − 3 = 13, inset 1px `line`): rows 48px, cells padding 0 16px, row dividers 1px `line`, hover `bg-fill`, selected `bg-fill-selected`. Title column weight 500 and truncates; numbers and dates right-aligned, tabular, `text-fg-muted`. First column 44px for the checkbox. Footer (pager) on the shell: padding 8px 10px 6px 14px, "n selected · total" 12px muted left, "Page x of y" + ghost/neutral icon-sm chevrons right. Bulk actions replace the footer text when rows are selected.

Empty: the empty-state block (see Empty states) inside the shell; a filtered table that comes back empty is one muted line. Loading: 6 skeleton rows of `bg-fill` bars, no spinner.

### Card (dualtone instrument)

Shell `bg-ground rounded-shell`, inset 1px `line`. Header on the shell: min 48px, padding 12px 14px 10px, title 14/20 weight 500, optional hint icon, right side meta 12px muted + neutral sm action. Inner card `bg-raised rounded-card shadow-card` with inset 1px `line`, padding 16; readout rows 40px, `justify-between`, label weight 500, value `text-fg-muted`, dividers 1px `line`. Never nest another bordered panel inside the inner card.

### Sidebar

Inset variant: the sidebar sits on `--ground` with no border; width 256, padding 8, collapses to a 48px icon rail (400ms).

- Workspace row 48px: 28px logo tile (`bg-fg text-ground`, `rounded-control`), name 14/20 weight 500 over the domain 12/16 muted, chevrons-up-down at right; opens the workspace switcher menu.
- Search 32px: inset 1px `line`, search icon, "Search…" `text-fg-subtle`, ⌘K kbd at right; opens the command palette.
- Group labels 12/16 weight 500 `text-fg-subtle`, padding 8px 8px 4px.
- Rows 32px, padding 0 8px, gap 8, `rounded-item`, icon 16 `text-fg-icon`, label `text-fg-secondary`, count 12px `text-fg-subtle` right. Hover `bg-fill text-fg`; current `bg-fill-selected text-fg` with the icon in `text-fg` (Notra tints the current row violet; we stay neutral). Nested rows: 28px with a 1px `line` guide at 15px.
- Footer, pinned to the bottom: Schema, API keys, Webhooks, then the user row (40px: 24px avatar + first name + chevrons) that opens Account, Sign out.

### Page bar

48px, padding 0 10px 0 16px, `border-b border-line`, gap 8. Left: title or breadcrumb (parents `text-fg-muted`, chevron 14px, current `text-fg` weight 500, truncates), count `text-fg-subtle`, save state ("Saved · 4 min ago", 12px `text-fg-subtle`, shimmer while saving). Right: neutral/ghost actions, "…" neutral icon button, one primary last. All controls 32px.

### Inspector (entry properties)

320px, `border-l border-line` inside the panel, padding 16. Section title 14/20 weight 500, then property rows: 32px min, grid `96px minmax(0,1fr)`, gap 8, key `text-fg-muted`, value `text-fg` truncating with ellipsis on one shared value column. Editing happens in place on click (compact selects, inline inputs); no pencil icons. Sections divided by a 1px `line` with 12px margins. Delete entry sits at the bottom as danger-ghost, aligned to the text edge.

### Empty states

A page or a whole list that has nothing yet gets a centred block: a 44px icon tile (`rounded-card`, `bg-fill-selected`, inset 1px `line`, 20px Lunicons icon in `text-fg-muted`), a 16/24 weight 500 title, one 14px muted line (max 360px) and at most one primary action 20px below. On a page it sits in the upper third (`padding-top: min(18vh, 160px)`), never alone in the middle of the panel; a page whose empty state carries the primary action drops it from the bar, so there is still one primary. A filtered list that comes back empty ("No drafts.") stays one muted line.

### Loading and empty states

Busy controls use their own loading state; lists use skeletons (`bg-fill`, `rounded-item`); text in progress uses the shimmer. Spinners only inside toasts and icon tiles. Empty states follow the Empty states section: a centred block for an empty page or list, one muted line for an empty filter.

### Code block

`bg-ground rounded-card`, inset 1px `line`, padding 14px 16px, Geist Mono 12.5/20, syntax tokens above. Optional header shell with the language in 12px muted and a quiet "Copy" text action (muted, no fill, foreground on hover, "Copied" for 1.5s).

## CMS shell

```mermaid
flowchart LR
  W[Window · ground #141414] --> S[Sidebar 256 · no border]
  W --> P[Inset panel · panel #191919 · 8px inset · radius 16]
  P --> B[Bar 48 · title · one primary]
  P --> C[Content]
  C --> L[Collection list · dualtone table]
  C --> E[Entry editor · 672 column + 320 inspector]
```

Window: `bg-ground`, full height. The main panel is inset 8px from the top, right and bottom, `rounded-shell shadow-panel bg-panel`, overflow hidden. The sidebar header and the panel bar are both 48px from y = 8, so they share one centre line and their bottom edges align.

### Collection list (/collections/:id)

1. Bar: collection name (weight 500) + entry count (subtle); right: "…" (collection settings, export, delete collection) and primary "New <singular>".
2. Tools row, padding 16px 16px 12px, gap 8: filter input 260px with search icon, status select (neutral, "Status All"), spacer, segmented All / Mine. All 32px.
3. Dualtone table, 16px side padding: checkbox, Title, Status badge, Author, Updated (relative, right). Click a row → editor; ⌘-click → new tab. Pager in the shell footer, 25 rows per page, or infinite scroll.
4. Empty collection: the table shell holds the empty-state block (icon, "No entries yet", one line, primary "New entry").

### Entry editor (/collections/:id/:entryId)

1. Bar: breadcrumb Collection › Entry title; save state; right: neutral "Preview" (eye icon), neutral "…" (duplicate, move, history, delete), primary "Publish" or "Publish changes" (disabled when nothing changed; "Unpublish" lives in the menu).
2. Document column: padding 40px 48px, centred 672px column, 24px between fields. Title as a borderless 24/32 weight 500 input. Fields by schema type: text and slug (input group), rich text (toolbar row of ghost sm 28px buttons above prose 15/24, divider `line`), media (dropzone: 1px dashed `line-hover`, `rounded-card`, padding 18, upload icon, muted text with a link "browse", formats 12px right), reference (combobox), boolean (switch), date (input + calendar popover), JSON (code block editor).
3. Inspector 320px: Status, Slug, Author, Publish date, Tags, Created; then History (version, who, when; click to compare); danger-ghost "Delete entry" at the bottom.
4. Autosave every few seconds; ⌘S saves now; leaving with unsaved changes asks via dialog.

### History (/collections/:id/entries/:entryId/history, /collections/:id/schema/history)

1. Bar: breadcrumb Collection › Entry (or Schema) › History; one primary "Restore this version" only when an older version is selected, behind a confirm dialog that says what changes (a published entry's API response changes at once).
2. Versions column on the left, 320px (`w-inspector`), `border-r border-line`, padding 8 (below `md` it stacks above the diff, capped at 40svh, with a bottom border): rows `rounded-item` padding 8px 10px, the label (message, or one written from what changed: "Edited Title and Body", "Published") 14px `text-fg` truncating, then 12px `text-fg-subtle` meta "Author · 4 min ago · 3f2a1b9" (short id in mono). Selected row `bg-fill-selected`; the newest carries a neutral "Current" badge.
3. Diff column: the 672px content column. Header: the label at 18/28 weight 500, a 14px muted line with author, full date and short id, then "Compared with" and a sm select (previous version by default, or any other version).
4. One block per changed field: the label 14/20 weight 500 with an Added / Removed / Moved sm badge, over a `bg-ground rounded-card` box with an inset 1px `line`, padding 12px 16px. Text and slug: inline word diff, deletions struck through. Markdown: line diff with a 24px `+`/`−` gutter, line tints `diff-inserted-line`/`diff-removed-line` and word highlights `diff-inserted`/`diff-removed` inside them, unchanged runs folded to two lines of context ("12 unchanged lines", 12px subtle). Other values: old → new as `del`/`ins` chips. Unchanged fields are not shown.
5. The entry inspector has a History section between the dates and API: the three newest versions as the same rows (each opens History on it) and a "View all history" link. The schema bar has a neutral "History" button.

### Branches

1. Sidebar: a 32px branch row right under the workspace switcher: branch icon, the branch name ("main" on main), chevrons. On a branch the row is `bg-fill-selected` and the icon `text-info`. Its menu lists main and every open branch (name, "3 changes" 12px subtle, check on the current one), then "New branch…" and, on a branch, a danger "Delete <branch>…".
2. Banner: while on a branch, a strip across the top of the panel above the page bar: min 40px, `bg-info/8`, `border-b border-line`, branch icon in `text-info`, "You're on **name**." plus a muted hint from `md` up, and a ghost sm "Switch to main" on the right. Hue here is status (principle 1), not chrome.
3. New branch: a 400px dialog with one mono input (lowercase, spaces become dashes); creating it switches to it. Deleting asks with the danger confirm and returns to main.
4. Settings → Public API → Branch previews: a name input + neutral "Create token", the new token shown once in a code line with a warning line above it, then the token list (name, "Last used …" 12px subtle, red ghost "Revoke" per row).

### Projects

1. Sidebar: a 32px project row under the workspace and branch rows: cube icon, the project's name, chevrons. Its menu lists every project (default first; name, "3 collections" 12px subtle, check on the current one), then "New project…" for admins and owners and "Project settings". New project is a 400px dialog: name, an API slug derived from it (mono, `/p/` prefix) and an optional description; creating it switches to it.
2. Overview (`/`): the bar holds the project's name and, for admins, the primary "New collection". The 672px column has the name (20/28) over the description (muted), then the collections in a dualtone shell: 48px rows with a folder icon, the name (weight 500), the slug (mono 12px subtle, hidden on phones) and the entry count right-aligned. A project without collections keeps the empty-state block.
3. Settings → Project: name, slug and description (disabled for members, with a 12px subtle note), the project's public API base as a code line, then "Delete project" as a solid danger section. Delete asks for the typed name in a dialog whose danger confirm stays disabled until it matches. The default project carries a neutral "Default" badge and has no delete.
4. Elsewhere a project shows only when there is more than one: a project select after the type select in Media, a "Project" property in the file inspector, project headings over the change request documents, and "Switch to …" actions in ⌘K. Custom domains always show the project picker.

### Change requests (/change-requests, /change-requests/:number)

1. Sidebar: a "Change requests" row under Media with the open count (12px subtle). The branch strip gets a neutral sm "Open change request" (or "View #3" when one is open).
2. List: a segmented Open / Merged / Closed, then the dualtone shell with one row per request: "#3 Title" weight 500, a 12px subtle line "branch · author · time", approvals count, and a status badge (Open info, Merged success, Closed neutral).
3. Detail: bar "Change requests › #3", right: "…" (Close request), neutral Approve, primary Merge (disabled until every conflict is settled; it confirms with the number of documents and that the public API serves them at once). Content column: title 18/28, status line, description, a warning line while conflicts remain, one card per document (dualtone shell: name, collection, Added/Changed/Deleted/Conflict badge; inner card with the History diff of main → merged result), then the conversation and a comment box. Inspector (320, stacks under the content below `lg`): branch, author, opened, approvals.
4. Conflicts: a `bg-warning/8` block per field with two choice cards, "Keep main's version" and "Use the branch's version" (each previews its value; selected = `bg-fill-selected` with an ink ring and a check), plus "Write a different value", which swaps in a textarea. A delete-versus-change conflict is the same two choices for the whole document.

### Settings → Workspace

A "Workspace" tab after Account. One `bg-ground rounded-card` box with an inset 1px `line`, padding 16: the setting's name (weight 500) and a muted help line on the left, the neutral switch on the right. Non-owners see the switch disabled and a 12px subtle "Only workspace owners can change this." While open work blocks turning it off, a divided list under it: a warning line, then each open change request as a link and each branch without one with a "Switch to it" link.

### Settings pages (Schema, API keys, Webhooks, Members)

Same shell. Bar title 14/20 weight 500. Content in the 672px column with 20/28 weight 500 section titles and dualtone cards for lists (API keys, webhooks, fields). Revoke and delete per row are danger-ghost; "Delete collection" at the end of the schema page is solid danger.

### Phones and tablets

Desktop (1024px and up) is the reference layout; everything below only adds overrides, so desktop never changes.

- **Below 768px (`max-md:`):**
  - The sidebar is an off-canvas drawer from the left: 288px wide, max viewport minus 56px. It has a backdrop and you can swipe it closed. It traps focus, and any link tap closes it.
  - The page bar becomes the top bar: a 44px menu button, the title (no breadcrumb parent) and the page's primary action, 56px tall plus the top safe area.
  - The work panel loses its 8px inset and radius. Page content uses 16px side padding.
- **Entry editor:** below 1024px (`max-lg:`) it is one column, with the inspector under the fields. Below 768px the actions and the save status move to a bottom action bar, padded clear of the home indicator.
- **Phone layouts:**
  - The collection table becomes stacked rows: title and updated time on the first line, then the status badge and slug.
  - Form grids are one column, and settings tabs scroll sideways.
  - The media grid has 2 columns, and the file inspector is a full-screen sheet.
  - ⌘K is a full-screen sheet with Cancel.
- **Touch (`coarse:`, i.e. `pointer: coarse`):**
  - Inputs are 16px so iOS doesn't zoom.
  - Every button has an invisible hit area of at least 44×44. Controls are 40px tall on phones.
  - There's no tap highlight, controls don't double-tap-zoom or select their label on long press, and the page itself doesn't rubber-band.

### Keyboard

⌘K command palette · ⌘S save · ⌘↵ publish · N new entry in the current collection · / focus the filter · esc closes overlays · ↑↓ move in lists and menus.

## Gaps in the kit the admin needs

The Paper kit is a dashboard kit for an AI-visibility product; these CMS pieces are not drawn there. The registry covers some; the rest need designing on the system above.

| Need                                                         | Kit / registry                                        | Plan                                                                                           |
| ------------------------------------------------------------ | ----------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| Text input, textarea, label, input group                     | Registry only                                         | Specified above                                                                                |
| Checkbox, radio, switch                                      | Registry only                                         | Specified above, neutral checked state                                                         |
| Dialog, command palette, alert                               | Registry only                                         | Specified above                                                                                |
| Toasts                                                       | Paper capture failed (open state shows triggers only) | Built from registry `notra-sonner`                                                             |
| Rich-text editor (toolbar, blocks, slash menu, link popover) | Missing                                               | Ghost sm toolbar + dropdown menu anatomy; pick an editor (Tiptap / Lexical) in the build brief |
| Date / time picker                                           | Registry `calendar` exists, not in Paper              | Use registry calendar in a popover                                                             |
| Media library grid, upload progress, image detail            | Missing                                               | Dropzone above; grid of `rounded-card` thumbnails; button `progress` for uploads               |
| Multi-select tags, reference picker                          | Combobox only                                         | Combobox + removable sm badges                                                                 |
| Breadcrumbs                                                  | Missing                                               | Bar breadcrumb above                                                                           |
| Underline tabs                                               | Missing                                               | Specified above                                                                                |
| Side sheet (mobile nav, quick edit)                          | Missing                                               | Built: Base UI Drawer from the left, see Phones and tablets                                    |
| Version diff / history compare                               | Missing                                               | Built: see History below. Tokens `diff-inserted`/`diff-removed` (+ `-line` tints)              |
| Schema field builder (drag reorder)                          | Missing                                               | Card rows with a grip icon, 40px rows                                                          |
| Pagination standalone                                        | Inside table only                                     | Reuse the table footer                                                                         |
| Skeleton                                                     | Shimmer only                                          | `bg-fill` bars                                                                                 |
| Avatar                                                       | Sidebar only                                          | 24px circle, `bg-fill-strong`, initial 12px weight 500                                         |
| Login screen                                                 | Missing                                               | Centred 360px card on `--ground`, one primary                                                  |

## Decisions (where sources conflicted)

1. **Backgrounds:** Cursor (#141414 chrome, #191919 work) over TASTE's #0A0A0A near-black and its #111111 inset shell. Per the brief.
2. **Neutrals:** Cursor's ink (#F5F5F5) with TASTE's alpha-step structure and values (100/82/62/54/48/34 text, 8/14 lines, 5 fill). Where Cursor names a role, its alpha matches a TASTE step (borders 8%, strong 14%) or adds one (selected 8%, focus 20%).
3. **Primary action:** Cursor's blue #1372DA, against TASTE's "never a blue accent; primary is off-white". Lasse asked for Cursor Dark colours for this product, and the blue is Cursor Dark's own button. Blue is limited to the primary button and inline links; focus, selection, toggles, nav and badges stay neutral (TASTE and Cursor agree there). To switch to TASTE's off-white primary, set `--accent: var(--fg); --accent-hover: rgb(var(--ink-rgb)/.9); --accent-fg: var(--ground)`.
4. **Primary hover:** #257CDC (accent + 8% ink) instead of Cursor's #288AFC, which drops white text to 3.1:1 and reads as a brightness jump. Primary text is #FFFFFF, not Cursor's #F5F5F5 (4.3:1 → 4.7:1).
5. **Flat controls:** Notra's gradient + inset-rim "Depth" buttons, checkboxes, switches, menus and toasts are flattened (TASTE: flat fills; the depth exception covers only Vestergaard-kit products).
6. **Weights and case:** Notra headings at 600 and uppercase menu labels are overridden to 500 and sentence case.
7. **Radius:** Notra's squircle values for controls (12), menus (14), shells (16). TASTE's "controls about 10px" is read as satisfied by a 12px squircle (renders like ~7.5px round). Badges are full pills (TASTE, newer than the kit rule) instead of Notra's 6px squircle chips. Dialogs 20 (TASTE large containers).
8. **Toggles neutral:** checked checkbox/radio/switch use `--fg`, not the accent (TASTE: toggles and selected filters are neutral).
9. **Overlays darker than the panel:** follows Cursor (menus #141414 over the #191919 editor) instead of Notra's lighter popover.
10. **Status hues:** Cursor's (green #73D697, amber #F9B25A, red #FF7F7A, blue #8FBFFF) replace Notra's oklch ones.

## Lint checks worth adding

- Ban raw hex and `rgb(` in `*.tsx` class strings and styles; only tokens.
- Ban `uppercase`, `font-semibold`, `font-bold`, `bg-linear-`/`bg-gradient-`, `hover:brightness`, `shadow-[inset_0_1px_0_rgba(255,255,255` in components.
- Ban native `<select>`.
- Ban `toast(` inside copy-to-clipboard handlers.
