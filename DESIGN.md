# Classic Concepts Desk Design System (`chat.ccapl.cc`)

## 1. Design Philosophy
Built around the familiar speed and calm clarity of WhatsApp Web so staff members can focus directly on customer conversations without SaaS clutter, countdown stress, or technical noise.

- **Light-mode first:** Clean white panels (`#ffffff`), calm neutral chrome (`#f0f2f5`), and warm parchment chat canvas (`#efeae2`).
- **Plain everyday English:** Clear, human labels (`Chats`, `Send`, `Reply`, `Details`, `Done`). Zero technical jargon in staff views, zero em-dashes or double-hyphens.
- **No stressful timers:** Client wait-time counters and alarm badges are omitted; chats show natural message timestamps (`10:14 AM` IST) and clean unread indicators.

## 2. Color Tokens
| Token | Value | Usage |
| --- | --- | --- |
| `--cc-brand` | `#008069` | Primary accessible WhatsApp teal-green for buttons, active accents, links (`>= 4.5:1` on white) |
| `--cc-brand-hover` | `#006b57` | Hover/pressed primary teal-green |
| `--cc-brand-ring` | `#00a884` | Focus rings, live status dots, borders (non-text accents) |
| `--cc-brand-tint` | `#e8f5f0` | Soft active pills, selected nav items, subtle highlights |
| `--cc-wa-unread` | `#25d366` | Unread count dot & live WhatsApp badge |
| `--cc-canvas` | `#efeae2` | Chat conversation background |
| `--cc-bubble-out` | `#d9fdd3` | Outgoing staff & system bubbles |
| `--cc-bubble-in` | `#ffffff` | Incoming customer bubbles |
| `--cc-chrome` | `#f0f2f5` | Headers, search bars, tab tracks |
| `--cc-border` | `#d1d7db` | Crisp 1px dividers |
| `--cc-ink` | `#111b21` | Primary readable text |
| `--cc-muted` | `#54656f` | Secondary metadata & timestamps |

## 3. Typography & Hierarchy
- **UI Body, Headings & Inputs:** `Geist` (`--font-geist-sans`), clean neo-grotesque hierarchy with tight negative tracking (`-0.025em`) on page titles and `tabular-nums lining-nums` on timestamps, KPI numerals, counts, and currency values (`₹`). Minimum `16px` on coarse touch inputs via unlayered `@media (pointer: coarse)` to prevent iOS Safari zoom.
- **Codes & IDs:** `Geist Mono` (`--font-geist-mono`) strictly for phone numbers, order numbers, tracking numbers, and short links (`ccapl.cc`).

## 4. Motion, Corner System & Surface Rules
- **Damped harmonic-oscillator spring curves (GPU-composited CSS `linear()`):**
  - `--spring-snappy`: critically damped spring (`240ms`) for tactile press release, popovers, and menus
  - `--spring-fluid`: gentle under-damped spring (`280-300ms`) for modals, toasts, and transform progress bars
  - `--ease-out: cubic-bezier(0.23, 1, 0.32, 1)` & `--ease-drawer: cubic-bezier(0.32, 0.72, 0, 1)` for sheets and fast press compression (`90ms`)
- **Crisp button & card geometry (Hallmark modern-minimal + Astryx medium corners):**
  - Buttons (`.cc-btn`, `.cc-btn-sm`, `.cc-btn-primary`, `.cc-btn-secondary`): `rounded-lg` (`8px` radius), `40px` / `34px` comfortable height, high-contrast `#008069` primary fill or crisp `#ffffff` secondary border.
  - True pills (`.cc-pill`, `.cc-pill-sm`, `.cc-pill-lg`): reserved for filter chips, segmented tabs, and status tags with positive balanced padding and semicircular `--pill` cap radius.
  - Static cards (`.cc-card-surface`) stay flat without hover lift; only clickable cards add `.cc-card-interactive`.
  - Popovers separate `.cc-popover-surface` (glass panel) from `.cc-popover-in` (entrance animation).
- **Concentric corner-radius math (`R_outer = R_inner + padding`):**
  - `16px` popovers (`rounded-2xl`) with `6px` padding (`p-1.5`) contain `10px` inner rows (`rounded-[10px]`)
  - `12px` cards (`rounded-xl`) with `4px` inset contain `8px` inner chips (`rounded-lg`)
- **Strict GPU-composited properties only:** Animate `transform`, `opacity`, and `clip-path`. Progress bars animate `transform: scaleX(...)` via `.cc-progress-fill`. Never `transition-all` or layout properties (`width`, `height`, `top`, `left`).
- **Accessibility:** Honor `@media (prefers-reduced-motion: reduce)` and `@media (prefers-reduced-transparency: reduce)`.

## 5. Meta Astryx Integration (`github.com/meta/astryx`)
- **Packages & Theme:** `@astryxdesign/core`, `@stylexjs/stylex`, and compiled custom theme `ccdesk` (`apps/web/src/themes/ccdesk/`, source specs in `themes/ccdesk/`).
- **Cascade Layer Order:** `@layer reset, theme, base, astryx-base, astryx-theme, components, utilities;` declared at the very top of `apps/web/src/app/globals.css` before Tailwind CSS, `@astryxdesign/core/reset.css`, `@astryxdesign/core/astryx.css`, and `../themes/ccdesk/ccdesk.css`.
- **Root Theme Provider:** `apps/web/src/app/layout.tsx` wraps the app in Astryx `<Theme theme={themes[defaultThemeSlug]} mode="light">` (`apps/web/src/lib/astryx-themes.ts`).
- **Shared Astryx Primitives (`packages/ui` & `apps/web`):** Use Astryx `Button`, `Banner`, `Badge`, `Card`, `EmptyState`, `Skeleton`, and `Tooltip` where appropriate while keeping WhatsApp-native ergonomics and zero em-dashes.
