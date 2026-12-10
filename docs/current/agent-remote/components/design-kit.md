# Design kit: tokens, shared components and the guards that keep them
Module: tokens `agent-client-web/src/theme/tokens.ts` (generates `theme.css`) and `agent-remote-lab/src/ui/tokens.css` (legacy names, same values); components `agent-client-web/src/primitives/*` (Button, Field family, SaveBar, Section, Stat, Badge, DataTable, PinnedBanner, Disclosure and ActivityGroup, EmptyState, Notice, Skeleton, Dialog, SegmentedControl, Toggle, Card, Sheet, MarkerLine) and `agent-remote-lab/src/ui/*` (ListRow, SettingsRow family, Menu and OverflowMenu, IconButton). Audit and plan: `docs/superpowers/reviews/2026-11-30-ui-design-audit.md` (phase 0).

| Clauses | Gaps when written | Closed by a test | Not tested, with the reason |
|---:|---:|---:|---:|
| 24 | 0 | 24 | 0 |

## Purpose
- K1. There is one accent, the brand orange `#ff7f45`: primary buttons, the selected segment, toggles that are on, the focus ring, native checkboxes (`accent-color`) and the legacy `--ui-accent*` names all read it. Text in the accent uses the darker `--orchard-link` (AA on every surface). Ink on the orange is dark. No rendered control is system blue. (Tests: `tokens.test.ts` of both packages, `design-kit.spec.ts`.)
- K2. Feature code composes the kit and writes no bare `<button>`, `<input>`, `<select>`, `<textarea>` or `<table>`; the kit holds them. (Tests: `raw-controls.test.ts`, `scripts/lib/raw-controls.test.mjs`.)

## Guarantees
- K3. Scales are tokens: type steps caption 12, footnote 13, callout 13.5, body 14.5, headline 16, title 20; radii control 8, card 14, panel 22, pill; layout `--orchard-inset-card` 16, `gap-section` 24, `gap-field` 12, `gap-title` 8, control heights 28/36/40 (phone)/44 (coarse), rows 48/64, pane header 56; elevation flat, card (hairline), popover; `control-border` is 3:1 on every surface, `link`, `warning`, `success`, `danger-text` 4.5:1, both themes. (Tests: `tokens.test.ts`, `design-kit.spec.ts` contrast.)
- K4. A stylesheet writes font sizes and radii as tokens: the literal px allowlist only falls, and the kit stylesheets hold none. (Tests: `style-literals.test.ts`, `scripts/lib/style-literals.test.mjs`.)
- K5. Button: primary, secondary, plain, destructive; regular 36 px, small 28 px, 44 px on a coarse pointer; the label never wraps; never submits a form unless `type="submit"`. (Tests: `kit.test.tsx`, `design-kit.spec.ts`.)
- K6. Field wires its label, hint, error, `required` and validity to the control inside it without the caller passing an id; number and money inputs are text with the right keypad, right-aligned tabular digits and a prefix or suffix; a text area grows to `maxRows`; a copy field confirms in place; a field box is 36 px (40 on a phone) with the brand focus ring. (Tests: `Field.test.tsx`, `design-kit.spec.ts`.)
- K7. SaveBar: Save is disabled until the form changed and while saving, Discard shows with a change, "Saved" confirms until the next change; on a phone it sticks to the foot of the form. (Tests: `kit.test.tsx`, `design-kit.spec.ts`.)
- K8. SettingsRow: in a card narrower than 520 px the control goes under the name; a SwitchRow never stacks and its switch stays whole; every row starts on the card inset (`data-inset`). (Tests: `SettingsRow.test.tsx`, `design-kit.spec.ts`.)
- K9. ListRow: 48 px, 64 px with a subtitle; the title keeps 60% of the row, the trailing meta is capped at 40% and shrinks first; Badge is at most 40% of its row, shrinks before the name beside it and, with `collapse`, becomes a dot below 520 px. (Tests: `ListRow.test.tsx`, `design-kit.spec.ts`.)
- K10. DataTable is a table above 600 px of its own width and a list of cards (label and value pairs, actions at the foot, no mid-word breaks) below it, or scrolls sideways under a fade with `collapse="scroll"`; roles are explicit. In a card the label is a real element hidden from assistive technology, so a cell's accessible name is its value alone ("claude-haiku-4-5", not "Modelclaude-haiku-4-5") and the label and value sit at the two ends of the line. (Tests: `kit.test.tsx`, `design-kit.spec.ts`.)
- K11. SegmentedControl: segments are equal and never cut a label; when they do not fit side by side they stack in one column. (Tests: `design-kit.spec.ts`.)
- K12. PinnedBanner is in the column's flow (40 px, 44 on a coarse pointer): content starts below it, and its expansion is bounded and scrolls inside. Dialog is one markup: a centred window on a desktop (small or medium), a full-width bottom sheet on a phone at either size, with the same header, body, footer, focus and dismissal. OverflowMenu lists destructive actions last and asks before running one with `confirm`. (Tests: `kit.test.tsx`, `OverflowMenu.test.tsx`, `design-kit.spec.ts`.)
- K13. EmptyState, Notice (danger announced as an alert, the others politely), Skeleton (hidden from assistive technology; still under reduced motion), Stat/StatStrip and Disclosure/ActivityGroup render their states from props. (Tests: `kit.test.tsx`.)

- K15. Settings pages are lists of `SettingsSection`s: every direct child of a section's card (row, note, body, form, list, actions) carries `data-inset="card"` and starts on the 16 px card inset; every input, select or text area sits in a Field (or is a Checkbox or Copy field) that names it; budget, price and time-zone forms save through SaveBar and a table of figures (usage, prices) is a DataTable that becomes cards on a phone; a block with no content leaves no band and a section with none leaves no card. (Tests: `settings-structure.test.tsx`, `settings-pages.spec.ts`, `raw-controls.test.ts` for the Settings and Computers feature files.)
- K16. Every field, select and text area has a border of at least 3:1 against what is behind it in both themes (WCAG 1.4.11), and a left-rail button with a shortcut (Chats, Windows, Search) names it in its tooltip. (Tests: `design-kit.spec.ts` border contrast in both themes, `NavigationRail.test.tsx`.)
- K17. A control that cannot be used here (push notifications on a browser that blocks them) shows disabled with its reason beneath it, never as a row without a control; on a phone a computer's page has one back control, the page's own. (Tests: `AssistantSettings.test.tsx`, `settings-pages.spec.ts`.)
- K18. The guides' screenshots are rendered from the Relay-free fixture pages by one command, `pnpm docs:guide-images` (desktop 1440 x 900 and phone 390 x 844, light, English and Chinese, the guide's cast of Atlas, Reviewer and Windows Worker), and every image the guides and the README link exists. (Check: `node scripts/guide-images.mjs --links`.)
- K19. A focus ring is for the keyboard: until a key is pressed (`data-input-modality`), a control the page or a tap focused shows none. A role tag on a roster row is never cut to make room for the message, only the message ellipsises, and an ask's words start on the same edge as its bot's name. The Settings head stays on top while the page scrolls, and the Settings column starts at the left of the pane from 761 px up. (Tests: `conversation-polish.spec.ts`, `roster-rows.spec.ts`, `settings-pages.spec.ts`.)

- K20. The presence dot (`PresenceDot`, agent-client-web) is a fixed-size disc on the corner of a bot's avatar (12 px on a 36 px avatar or larger, 10 px below), ringed by the surface so it reads on any picture. Online is green (`--orchard-online`), dormant a hollow ring in `--orchard-control-border`, working a brand-coloured ring with a core, needs you a filled brand disc with an exclamation in the ink-on-brand colour, offline `--orchard-control-border` at 55% opacity. It adds no accent and no token. A state change changes the disc's colour only, never its size or place, so no row or header moves. (Tests: `PresenceDot.test.tsx`, `presence.spec.ts` > "draws one dot on each bot's avatar...".)
- K21. Every dot has its words as its accessible name and its tooltip (`presenceTitle`: state, then the offline reason, then the Resting mark), so colour is never the only signal; the roster row repeats them in its description because a button's children do not speak. (Tests: `PresenceDot.test.tsx`, `BotRoster.test.tsx` > "draws the %s dot...", `presence.spec.ts`.)
- K22. The working dot pulses a ring only while the page's motion state allows (`useMotionState`: not reduced, page visible); under reduced motion, from the system or the device's choice, nothing on the dot animates, and no other state ever does. The pulse and the delegated-work halo's breath are a ring on the dot's `::after` that animates only `transform` and `opacity`; the dot's own box shadow never animates. (Tests: `PresenceDot.test.tsx` > "pulses only while working...", `presence.spec.ts` > "motion".)
- K23. An open page that only waits spends nothing on decoration. Every animation that loops on a visible element animates only `transform` and `opacity`, so the compositor plays it without layout or paint; at most 24 loop at once; no SVG SMIL animation exists; a still page lays out at most 5 times a second in Chromium. Avatars are still at rest: a working one bobs, one that needs you pops once, and the shape squashes softly once when its bot starts or stops working and on hover; an avatar off screen or in a hidden view does not move. The Orchard mark glances and sways once when it appears and again on hover. (Tests: `idle-motion.spec.ts`, `AssistantAvatar.test.tsx`, `motion.test.ts`.)
- K24. `MarkerLine` is a quiet centred line that opens what it stands for, such as an exchange with another bot. It uses footnote type in the secondary grey with a chevron at the end. Pressed or hovered, it sits on a fill capsule, on which the secondary grey stays AA. `current` keeps an outlined capsule while what it opens is on screen, and `unread` adds the brand dot and a bolder name. Its hit area reaches 44 px on a coarse pointer. The verb never gives way: the name and the notes after it end with an ellipsis. `AssistantAvatar` takes `kind`, which draws the bot's own work with the bot's recipe. A sub-session is filled with the colour mixed into the surface and outlined in it. A subagent is outlined only, with eyes in the text colour. From 20 px each carries a branch or spark badge at the bottom right. (Tests: `AssistantAvatar.test.tsx`, `AgentTimeline.exchanges.test.tsx`, `two-party-threads.spec.ts`.)

## Errors and refusals
- K14. The key surfaces are compared by pixels at desktop 1440 x 900 and phone 390 x 844, light and dark, English (and Chinese for the longest labels), threshold 0.2%, baselines per platform in `e2e/components/__screenshots__/`; a platform without baselines skips instead of failing, and only a task that says so updates them. (Tests: `visual-surfaces.spec.ts`.)

| Clause | Test(s) that prove it |
|---|---|
| K1 | `tokens.test.ts`, `design-kit.spec.ts` |
| K2 | `raw-controls.test.ts` |
| K3 | `tokens.test.ts`, `design-kit.spec.ts` |
| K4 | `style-literals.test.ts` |
| K5, K6, K7 | `kit.test.tsx`, `Field.test.tsx`, `design-kit.spec.ts` |
| K8 | `SettingsRow.test.tsx`, `design-kit.spec.ts` |
| K9, K10, K11, K12 | `ListRow.test.tsx`, `kit.test.tsx`, `OverflowMenu.test.tsx`, `design-kit.spec.ts` |
| K13 | `kit.test.tsx` |
| K14 | `visual-surfaces.spec.ts` |
| K15 | `settings-structure.test.tsx`, `settings-pages.spec.ts` |
| K16 | `design-kit.spec.ts`, `NavigationRail.test.tsx` |
| K17 | `AssistantSettings.test.tsx`, `settings-pages.spec.ts` |
| K18 | `scripts/guide-images.mjs --links` |
| K19 | `conversation-polish.spec.ts`, `roster-rows.spec.ts`, `settings-pages.spec.ts` |
| K20 | `PresenceDot.test.tsx`, `presence.spec.ts` |
| K21 | `PresenceDot.test.tsx`, `BotRoster.test.tsx`, `presence.spec.ts` |
| K22 | `PresenceDot.test.tsx`, `presence.spec.ts` |
| K23 | `idle-motion.spec.ts`, `AssistantAvatar.test.tsx`, `motion.test.ts` |
| K24 | `AssistantAvatar.test.tsx`, `AgentTimeline.exchanges.test.tsx`, `two-party-threads.spec.ts` |
