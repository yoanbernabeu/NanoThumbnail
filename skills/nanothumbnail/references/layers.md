# Layered thumbnails

A layered thumbnail is a stack of editable layers instead of one flat bitmap: a background image, cut-out subjects and elements, and the title as **real text** (font, color, outline…). The studio renders the stack into the image you see; every change re-renders it.

`get_state` marks them: `layered: true`, `layers: <count>`.

## Getting layers

- **New thumbnails**: `set_output({ model: "nano-banana-3", layered: true })`, then `generate`. Needs the **Gemini API** provider (`get_state` → `output.provider`); otherwise `set_output` refuses — ask the user to switch provider in Settings rather than falling back silently. Nano Banana 3 is slower (30–90 s per image).
- **Existing flat image** (older work, Pro/2 results, a remix): `make_editable({ id })` decomposes it into a new layered version. One AI call (Gemini key). Do it once, then work on the layered version.

## Reading the stack

`get_layers({ id })` returns the document size (e.g. 1920×1080 units, regardless of the image's pixel size: always read it, never assume) and the layers **bottom → top** (index 0 = background):

- image layers: `role` (background | subject | element), `x`, `y` (top-left), `width`, `height` (already scaled), `scale`, `rotation`;
- text layers: `lines` (text, `fontSize`, `dx`/`dy` offsets of each baseline from the layer origin `x`, `y`), `font`, `weight`, `fill` (hex or gradient), `effects`, and `bboxApprox` — a rough box (glyph widths are estimated) good enough to check it clears a face or the bottom-right badge zone.

Call it again after any AI layer tool: the new version is selected and positions may have moved.

## Choosing the tool

| Change | Tool | Cost |
|---|---|---|
| Wording, line breaks, size, font, color, outline, shadow, glow | `update_layer` | instant, free |
| Move, resize, rotate, hide, opacity, blend | `update_layer` | instant, free |
| Stack order | `reorder_layer` (`front`, `back`, `forward`, `backward`, index) | instant, free |
| Delete / copy a layer | `remove_layer` / `duplicate_layer` | instant, free |
| Oops | `undo_layers` / `redo_layers` (manual changes only) | instant |
| Alternative wordings or a translation of a title | `suggest_titles` then `update_layer({ lines })` | cheap text call |
| Change what a subject/object looks like | `edit_layer({ layer_id, instruction, region? })` | AI, new version |
| New background, same subjects and text | `regenerate_background({ instruction })` | AI, new version |
| Add an arrow, emoji, prop… | `add_element({ description })` then place it with `update_layer` | AI, new version |
| A layer looks soft after enlarging | `upscale_layer({ layer_id })` | AI, new version |
| Global change (lighting, mood) | `edit_thumbnail` (keeps layers; no `region` on layered images) | AI, new version |

**Never spend an AI call on a text change.** Misspelling, wrong word, too small, wrong color: all `update_layer`.

## update_layer cookbook

- Reword, keep the style: `{ layer_id, lines: ["ONLY 1", "WORKS"] }` — existing lines keep their size and position; extra lines copy the last one and stack below.
- Emphasise one line: `{ line_sizes: [140, 80] }` (first line first).
- Punchier type: `{ font: "Anton" }` — fonts: Montserrat, Poppins, Inter (700–900), Archivo Black, Anton, Bebas Neue, Oswald, Bangers, Luckiest Guy, Permanent Marker. Weight snaps to what the font has.
- Color: `{ fill: "#ffd400" }` or `{ gradient: { from: "#ffe000", to: "#ff7a00", angle: 90 } }`.
- Legibility: `{ stroke: { color: "#000000", width: 10 } }`, `{ shadow: { opacity: 0.7, blur: 20, dy: 8 } }`, `{ glow: { color: "#00e5ff", blur: 30 } }`. Partial objects merge with the current effect; `null` removes it.
- Placement: `x`/`y` in document units; `scale` is absolute (1 = original) and grows from the layer's origin, so shift `x`/`y` to keep it centred. Keep text out of the bottom-right corner (YouTube's duration badge).

Each manual change returns the updated layer and a preview; pass `previews: false` when chaining several quick tweaks and look once at the end (`view_thumbnail`).

## A/B testing a layered design

1. Settle the base design on one version.
2. `duplicate_as_variant` (free copy, now selected), change one thing on it with `update_layer` (other wording, color, font…).
3. Repeat for up to 4 variants, then `rank_thumbnails` with their ids, and `set_view({ view: "feed" })` so the user sees them in context.

Same image, different text, zero generation cost: this is the cheapest way to test packaging ideas.
