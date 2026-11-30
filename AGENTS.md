# Classic Concepts Customer & Order Desk Rules (chat.ccapl.cc)

## Domain
- Official platform domain: **`chat.ccapl.cc`** (`https://chat.ccapl.cc`) (with `whatsapp.ccapl.cc` supported as a secondary alias).
- Webhook URL: `https://chat.ccapl.cc/api/webhooks/whatsapp`
- Custom short links: `https://ccapl.cc/<6-char-id>` (with `/l/[code]` backwards-compatible)

## UI / UX Rules
1. **No AI design patterns**: Avoid neon purple/indigo gradients, sparkles, bubbly pills, shouty micro-caps, or generic AI SaaS templates.
2. **Full page width**: Always span the full browser width (`w-full`) without cramped centered narrow containers.
3. **Light mode first**: Clean, readable light surfaces (`bg-white`, `bg-neutral-50`, `border-neutral-200`, `text-neutral-900`) everywhere.
4. **Layman terms & zero irrelevant technical showoff text**: Never expose technical jargon that staff or admins do not care about (never write things like "running on SQLite WAL mode", "VACUUM INTO", "SSE sockets", "RBAC", "@cc/workers", etc. in the UI). Use simple everyday English.
5. **Zero em-dashes (`—`), spaced en-dashes (` – `), or `--`** anywhere in UI or ACRIO copy.

## Architecture & Database
- Modular workspace packages: `@cc/workers`, `@cc/queue`, `@cc/rbac`, `@cc/auth`, `@cc/storage`, `@cc/connections`, `@cc/sockets`, `@cc/ui`, `@cc/database`, `@cc/web`.
- **Database**: Strictly use `@libsql/client` + `drizzle-orm/libsql` (never `better-sqlite3`).
- **Pricing Confidentiality**:
  - Client / Admin / Superadmin see ONLY `₹0.95` per Marketing message and `₹0.30` for all other messages (including Auth, Order Updates & Support).
  - Only `DEV` sees actual Meta wholesale costs and net margin.

<!-- ASTRYX:START -->
Astryx v0.7.17 · 174 components
CLI: run every command as `npx astryx <cmd>` (shown below as `astryx ...`).

SETUP (once, in app entry e.g. main.tsx) — without these, components render unstyled:
  import "@astryxdesign/core/reset.css";
  import "@astryxdesign/core/astryx.css";

WORKFLOW — start every page from a template, never from scratch:
1. `astryx build "<idea>"` — names the template to scaffold from and the parts it lacks.
2. `astryx template <name> <path>` — scaffold it; keep its frame, gap and padding; replace the content.
3. `astryx component <Name>` to read props before using one; `astryx template <Block>` prints a block example to read for a part it lacks. Astryx names differ from other libraries: buttons, badges, tokens and tabs take their text in `label` (Text, Heading and Link take children), booleans start with `is` or `has` (`isOpen`, `isDisabled`), and every input takes `value` and `onChange`.
Changing an existing page? Keep it: skip step 2 and add components inside its sections; read a block example when it helps.
Before you deliver a build, run `astryx doctor --built <dir>`; don't deliver it if it fails.

RULES:
- No <div> — components handle all layout and spacing.
- Read `astryx docs layout` before changing a template's frame.
- Dense data = rows (Table, List/Item), not Card-wrapped lists. Badge = counts only.
- Style with component props first, then Tailwind utilities backed by tokens. No raw hex/px.
- THEMES: palettes and custom colors go through the theme, never :root overrides; so does a denser or roomier app (`editor set <name> spacing tight`), never gap and padding changes page by page. A change to one kind of part (the sidebar, its selected item, the gaps in a form) is a theme change too, not props on one page: `editor how "<ask>"` names the `set … --on <part>` line. No app yet: `astryx experimental theme preview app <dir>` makes a starter app that shows the theme. To make or change a theme (colors, fonts, corners, spacing, a look from a picture), prefer the experimental theme editor over hand-written theme files: `astryx experimental theme editor new <name> --like neutral`, then `editor set <name> <thing> <value>` or `editor how "<what you want>"`; wire it with `astryx theme add <name>`; after each change look at it with `astryx experimental theme editor show <name> --png` (takes pictures of real components) and open the PNGs it writes; a theme change is not done until you have looked at the pictures. In code, extend an imported theme to customize it; `theme eject <slug>` only forks source. See `astryx docs theme`.
- SELF-CHECK: re-read the file; replace any style={{…}}, raw <div>/<span>, imported .css/@apply, or hardcoded/arbitrary value (bg-[#fff], p-[13px]) with the component or a token-backed utility.

`astryx help` lists every command. Key ones beyond the workflow:
  search "<query>"   find any component / hook / doc / template
  discover <words>   integrations you could add
  docs <topic>       getting-started, principles, tokens, theme … (`astryx docs` lists all)
  docs cli           commands and API reference
  docs authoring     build an integration package, and every field it holds
  upgrade --from <old version> --apply   run after a dependency bump
To remove this block, run `astryx init --remove-agents`, which removes it from the agent files at the project root and in the folder you run it in; from any other file it leaves, delete everything from ASTRYX:START to ASTRYX:END.
<!-- ASTRYX:END -->
