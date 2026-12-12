# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project Overview

NanoThumbnail is a free, open-source, local-first studio to generate, edit and test YouTube thumbnails with Google's Nano Banana models (Pro / 2 / 3), BYOK via Replicate, Google Gemini or OpenRouter. Since v3, Nano Banana 3 (Gemini only) produces **layered** thumbnails edited layer by layer.

**Stack**: Astro 7 (static), React 19 island for `/app`, shadcn/ui + Radix + Tailwind v4, Zustand, IndexedDB (`idb`), Konva (layer editor, lazy-loaded), Vitest. Deployed on Netlify.

## Commands

```bash
npm run dev        # http://localhost:4321 (Gemini/OpenRouter work; Replicate needs `netlify dev` for the proxy)
npm run build      # → dist/
npm test           # Vitest
npm run typecheck  # tsc --noEmit (src + netlify)
npm run check      # typecheck + test + build (CI)
```

## Architecture

- `src/app/` — the studio, a single React island (`<App client:only="react" />` in `src/pages/app.astro`).
  - `stores/workspace.ts` — core state & actions: projects, generations (with `parentId` lineage), jobs (abortable), brief, refs, personas, brand kit, edit/region-edit, score/rank.
  - `stores/editor.ts` — manual layer editing of the selected generation: selected layer, per-generation undo/redo, debounced save that re-renders the flattened `blob`. AI layer actions (`editLayer`, `regenerateBackground`, `addElement`, `upscaleLayer`, `editLayered`, `makeEditable`) live in `workspace.ts` and always create a new version.
  - `stores/settings.ts` — provider, keys (localStorage or sessionStorage), output params, theme, lang. Keys: `nt_prefs`, `nt_key_<provider>`, `nano_lang`.
  - `lib/providers.ts` — Replicate (via proxy, `Prefer: wait`, backoff polling, cancel on abort) Gemini (direct, `x-goog-api-key`) and OpenRouter (direct, OpenAI-style chat completions). `generateImage`, `generateText`, `generateJSON`.
  - `lib/layers/` — the layered document. `types.ts` (`LayerDoc`, stored as optional `Generation.doc`; `Generation.blob` is its flattened render at `FLATTEN_RATIO`), `svg-import.ts` (Nano Banana 3 `SVG_LAYERING` output → `LayerDoc`, with a flat fallback), `konva-nodes.ts` + `render.ts` (one Konva renderer for editor and export: what you see is what exports), `fonts.ts` + `font-loader.ts` (10 bundled @fontsource fonts registered via FontFace — CSS imports would be dropped by `inlineStylesheets: 'always'`), `layer-ai.ts` (AI on one layer: transparent output at the same framing, then trimmed). Konva must only be imported from `lib/layers/` and `components/editor/` (lazy chunks).
  - `lib/prompt.ts` — prompt builder following Google's Nano Banana guidance (declared image roles, identity lock, "change only X" edits). Covered by tests.
  - `lib/ai.ts` — critique, ranking, concepts, channel style analysis (Gemini 3 Flash).
  - `lib/images.ts` — canvas helpers: reference downscaling, YouTube export (1280×720 ≤ 2 MB), mask highlight/merge for region edits.
  - `lib/db.ts` — IndexedDB `NanoThumbnail` (stores Blobs). `lib/migrate.ts` imports v1 data (`NanoThumbnailDB`) once.
  - `lib/styles.ts` — 14 style presets.
  - `i18n/` — typed dictionaries; `useT()` in components, `t()` elsewhere. `fr.ts` must satisfy the `en.ts` shape.
  - `components/ui/` — shadcn components (generated; `cn` comes from `@/app/lib/utils`).
  - `components/editor/` — `LayerStage` (imperative Konva stage, lazy), `LayersPanel` (list + inspector), `LayerAiPanel` (AI actions in the Edit tab).
- `src/components/site/Landing.astro` + `src/site/i18n.ts` — static landing, pre-rendered in fr (`/`) and en (`/en/`), no client JS. Images live in `src/assets/` and go through `<Image>` (responsive srcset). The style gallery (`src/assets/gallery/`) holds one thumbnail per preset in `lib/styles.ts`, generated in the studio: `<id>.webp` (FR or language-neutral text) and `<id>-en.webp` when the text differs in English. Styles: `src/styles/site.css` (scans only the site, inlined) vs `tailwind.css` (studio); shared tokens in `tokens.css`.
- SEO/GEO: `SiteLayout.astro` (Open Graph per language `public/og-{fr,en}.jpg`, hreflang, JSON-LD WebApplication + FAQPage), `src/pages/sitemap.xml.ts`, `src/pages/llms.txt.ts` and `llms-full.txt.ts` (generated from `src/site/i18n.ts` via `src/site/llms.ts`), `public/robots.txt` (AI crawlers allowed). Landing currently scores 100/100/100/100 on Lighthouse (mobile and desktop).
- `src/app/agent/` + `mcp/` — AI agent bridge. `mcp/` (npm workspace `nanothumbnail-mcp`, bundled with esbuild) is a stdio MCP server that relays tool calls over a WebSocket on `127.0.0.1:17821` to the studio tab (`agent/bridge.ts`, paired with a token via `#agent=<port>:<token>`). Tool definitions are shared in `agent/protocol.ts` (pure, no DOM/Node); handlers in `agent/tools.ts` (layer helpers in `agent/layers.ts`) call the store actions (`generate`/`edit`/`score`/`rankPicked` return an `Outcome` for this). Adding a tool: define it in `STUDIO_TOOLS`, implement it in `handlers`. `skills/nanothumbnail/` is the companion agent skill (skills.sh format: `SKILL.md` + `references/`); keep it in sync with the tool list.
- `netlify/functions/replicate-proxy.ts` — relays only create/poll/cancel Replicate routes, only for the site origin (`netlify/lib/origin.ts`). Tested.
- `public/sw.js` — service worker (network-first pages, cache-first hashed assets). Bump `VERSION` when changing its logic.

## Conventions

- Adding UI text: add the key to both `src/app/i18n/en.ts` and `fr.ts` (typecheck enforces parity).
- New shadcn components: `npx shadcn@latest add <name>`; check the import of `cn` afterwards, and note that a stale `deno.lock` in the repo makes the CLI try to use Deno.
- CSP is emitted by Astro (`security.csp` in `astro.config.mjs`). Any new external origin (image CDN, API) must be added to `img-src`/`connect-src` there.
- Don't put API keys in URLs; don't cache anything under `/.netlify/` in the service worker.
- Old data must keep working: `Generation.doc` is optional, Pro / Nano Banana 2 stay available on every provider, no IndexedDB migration for layers.
