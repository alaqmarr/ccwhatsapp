# Classic Concepts Desk Design System (`chat.ccapl.cc`)

## 1. Design Philosophy
Built around the familiar speed and calm clarity of WhatsApp Web so staff members can focus directly on customer conversations without SaaS clutter, countdown stress, or technical noise.

- **Light-mode first:** Clean white panels (`#ffffff`), calm neutral chrome (`#f0f2f5`), and warm parchment chat canvas (`#efeae2`).
- **Plain everyday English:** Clear, human labels (`Chats`, `Send`, `Reply`, `Details`, `Done`). Zero technical jargon in staff views, zero em-dashes or double-hyphens.
- **No stressful timers:** Client wait-time counters and alarm badges are omitted; chats show natural message timestamps (`10:14 AM` IST) and clean unread indicators.

## 2. Color Tokens
| Token | Value | Usage |
| --- | --- | --- |
| `--cc-brand` | `#00a884` | Primary WhatsApp teal-green actions, active states, send button |
| `--cc-brand-hover` | `#008069` | Hover/pressed teal-green & accessible link text |
| `--cc-brand-tint` | `#e7fce3` | Soft active pills, subtle selection highlight |
| `--cc-wa-unread` | `#25d366` | Unread count dot & live WhatsApp badge |
| `--cc-canvas` | `#efeae2` | Chat conversation background |
| `--cc-bubble-out` | `#d9fdd3` | Outgoing staff & system bubbles |
| `--cc-bubble-in` | `#ffffff` | Incoming customer bubbles |
| `--cc-chrome` | `#f0f2f5` | Headers, search bars, tab tracks |
| `--cc-border` | `#d1d7db` | Crisp 1px dividers |
| `--cc-ink` | `#111b21` | Primary readable text |
| `--cc-muted` | `#54656f` | Secondary metadata & timestamps |

## 3. Typography & Hierarchy
- **UI Body & Inputs:** `Plus Jakarta Sans`, minimum `16px` on coarse touch inputs to prevent iOS Safari zoom.
- **Headings & Metric Numerals:** `Outfit` with `tabular-nums lining-nums` on timestamps, counts, and currency values (`₹`).
- **Codes & IDs:** `JetBrains Mono` strictly for phones, tracking numbers, and short links (`ccapl.cc`).

## 4. Motion, Spring Physics & Concentric Geometry
- **Damped harmonic-oscillator spring curves (GPU-composited CSS `linear()`):**
  - `--spring-snappy`: critically damped spring (`240ms`) for tactile press release, popovers, and menus
  - `--spring-fluid`: gentle under-damped spring (`280-300ms`) for modals, toasts, and card lifts
  - `--ease-out: cubic-bezier(0.23, 1, 0.32, 1)` & `--ease-drawer: cubic-bezier(0.32, 0.72, 0, 1)` for sheets and fast press compression (`90ms`)
- **Optical pill math (`.cc-pill`, `.cc-pill-sm`, `.cc-pill-lg`):**
  - Uses true semicircular cap radius `--pill: calc(var(--py) + 0.5lh)` instead of `999px`
  - Pulls leading/trailing icons concentrically into the cap via `--edge: calc(var(--py) - var(--px))`
  - Compensates text label corner loss via `--edge: calc(var(--r) * (1 - pi / 4) * var(--r) / var(--pill))`
  - Adapts automatically for icon-left, icon-right, text-only, and icon-only pills
- **Concentric corner-radius math (`R_outer = R_inner + padding`):**
  - `16px` popovers (`rounded-2xl`) with `6px` padding (`p-1.5`) contain `10px` inner rows (`rounded-[10px]`)
  - `12px` cards (`rounded-xl`) with `4px` inset contain `8px` inner chips (`rounded-lg`)
- **Optical elevation:** Layered `0.5px` contact ring + soft ambient shadow (`--shadow-bubble`, `--shadow-popover`, `--shadow-float`) paired with translucent glass headers (`.cc-chrome-glass`).
- **Strict GPU-composited properties only:** Animate `transform`, `opacity`, and `clip-path`. Never `transition-all` or layout properties (`width`, `height`, `top`, `left`).
- **Zero delay for high-frequency actions:** Keyboard palette (`Cmd/Ctrl + K`), in-chat search (`Ctrl + F`), filter switching, and virtualized thread selection respond at `0ms`.
- **Accessibility:** Honor `@media (prefers-reduced-motion: reduce)` and `@media (prefers-reduced-transparency: reduce)`.

## 5. Meta Astryx Integration (`github.com/meta/astryx`)
- **Packages:** `@astryxdesign/core`, `@astryxdesign/theme-neutral`, `@stylexjs/stylex`, and `@astryxdesign/cli`.
- **Cascade Layer Order:** `@layer reset, theme, base, astryx-base, astryx-theme, components, utilities;` declared at the very top of `apps/web/src/app/globals.css` before Tailwind CSS, `@astryxdesign/core/reset.css`, `@astryxdesign/core/astryx.css`, and `@astryxdesign/theme-neutral/theme.css`.
- **Root Theme Provider:** `apps/web/src/app/layout.tsx` wraps the app in Astryx `<Theme theme={themes[defaultThemeSlug]}>` (`apps/web/src/lib/astryx-themes.ts`) paired with Classic Concepts brand variables (`--cc-brand: #00a884`) inherited via CSS cascade.
- **Shared Astryx Primitives (`packages/ui` & `apps/web`):** Use Astryx `Button`, `Banner`, `Badge`, `Card`, `EmptyState`, `Skeleton`, and `Tooltip` where appropriate while keeping WhatsApp-native ergonomics and zero em-dashes.
