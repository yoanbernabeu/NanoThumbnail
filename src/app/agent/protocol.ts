/**
 * Agent bridge: shared between the studio (browser) and the local MCP server (mcp/).
 * Pure data, no DOM or Node APIs: the MCP server bundles this file as-is.
 *
 *   agent ──MCP/stdio──▶ nanothumbnail-mcp ──WebSocket──▶ studio tab ──▶ store actions
 *
 * The server only relays; API keys, projects and images stay in the browser.
 */

export const PROTOCOL_VERSION = 1;
export const DEFAULT_PORT = 17821;

/** Close codes sent by the server. */
export const CLOSE_BAD_TOKEN = 4001;
export const CLOSE_REPLACED = 4002;

// ─── Pairing ─────────────────────────────────────────────

export interface Pairing {
  port: number;
  token: string;
}

/** `<port>:<token>`: the pairing code, also passed to the studio as `#agent=<code>`. */
export function parsePairing(code: string): Pairing | null {
  const m = code.trim().match(/^(\d{2,5}):([\w-]{16,128})$/);
  if (!m) return null;
  const port = Number(m[1]);
  return port > 0 && port < 65536 ? { port, token: m[2] } : null;
}

// ─── Messages ────────────────────────────────────────────

/** studio → server, first message after the socket opens. */
export interface HelloMessage {
  type: 'hello';
  token: string;
  protocol: number;
}

/** server → studio */
export interface WelcomeMessage {
  type: 'welcome';
  protocol: number;
}

/** server → studio */
export interface CallMessage {
  type: 'call';
  id: string;
  tool: string;
  args: Record<string, unknown>;
}

/** studio → server */
export interface ResultMessage {
  type: 'result';
  id: string;
  result: ToolResult;
}

export type StudioMessage = HelloMessage | ResultMessage;
export type ServerMessage = WelcomeMessage | CallMessage;

export type ToolContent = { type: 'text'; text: string } | { type: 'image'; data: string; mimeType: string };

export interface ToolResult {
  content: ToolContent[];
  isError?: boolean;
  /** A file for the server to write to disk (exports); never shown to the agent as-is. */
  file?: { data: string; mimeType: string; name: string };
}

// ─── Tools ───────────────────────────────────────────────

type JSONSchema = Record<string, unknown>;

export interface ToolDef {
  name: string;
  description: string;
  inputSchema: JSONSchema;
}

const obj = (properties: Record<string, JSONSchema> = {}, required: string[] = []): JSONSchema => ({
  type: 'object',
  properties,
  required,
  additionalProperties: false,
});
const str = (description: string, extra: JSONSchema = {}): JSONSchema => ({ type: 'string', description, ...extra });
const id = str('Thumbnail (generation) id, e.g. "g_…". Defaults to the image selected in the studio.');
const layerId = str('Layer id from get_layers.');
const num = (description: string, extra: JSONSchema = {}): JSONSchema => ({ type: 'number', description, ...extra });
const previews = { type: 'boolean', description: 'Return a preview image of the result (default true).' };
const hex = (description: string): JSONSchema => str(`${description} Hex, e.g. "#ffd400".`, { pattern: '^#([0-9a-fA-F]{3}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$' });
const REGION = obj(
  {
    x: { type: 'number', minimum: 0, maximum: 1, description: 'Left edge, fraction of the width.' },
    y: { type: 'number', minimum: 0, maximum: 1, description: 'Top edge, fraction of the height.' },
    width: { type: 'number', minimum: 0, maximum: 1 },
    height: { type: 'number', minimum: 0, maximum: 1 },
  },
  ['x', 'y', 'width', 'height'],
);
const nullable = (schema: JSONSchema): JSONSchema => ({ anyOf: [schema, { type: 'null' }] });
const AI_COST = 'AI call: 30–90 s and API credits (Gemini key).';

const BRIEF_FIELDS: Record<string, JSONSchema> = {
  videoTitle: str('Title of the YouTube video (context for the model, not drawn on the image).'),
  brief: str('The thumbnail idea: who, what, emotion, composition, setting. Any language.'),
  overlayText: str('Text to show on the thumbnail. Keep it to 3-4 words; empty for no text.'),
  textMode: str('"render": the model draws overlayText. "space": leave clean space for text added later.', {
    enum: ['render', 'space'],
  }),
  styleId: str('Style preset id from list_styles, or "" for none.'),
};

/** Tools executed by the studio. The MCP server adds its own (open_studio) and rewrites
 * add_reference (reads files/URLs) and export_thumbnail (writes files). */
export const STUDIO_TOOLS: ToolDef[] = [
  {
    name: 'get_state',
    description:
      'Snapshot of the studio: current project, brief, output settings, attached references, people (personas), running jobs and the most recent thumbnails with their ids, lineage, scores and whether they have editable layers (layered, layers = count). Call this first.',
    inputSchema: obj({ limit: { type: 'integer', minimum: 1, maximum: 100, description: 'Max thumbnails listed (default 20).' } }),
  },
  {
    name: 'list_styles',
    description: 'The style presets available for styleId, with what each is good for.',
    inputSchema: obj(),
  },
  {
    name: 'list_projects',
    description: 'All projects (each project holds its own thumbnails).',
    inputSchema: obj(),
  },
  {
    name: 'open_project',
    description: 'Switch the studio to another project.',
    inputSchema: obj({ id: str('Project id.') }, ['id']),
  },
  {
    name: 'new_project',
    description: 'Create a project and switch to it. Use one project per video.',
    inputSchema: obj({ name: str('Project name, typically the video title.') }),
  },
  {
    name: 'rename_project',
    description: 'Rename the current project.',
    inputSchema: obj({ name: str('New name.') }, ['name']),
  },
  {
    name: 'set_brief',
    description: 'Fill in the brief (only the fields you pass change). The user sees it update live.',
    inputSchema: obj(BRIEF_FIELDS),
  },
  {
    name: 'set_output',
    description: 'Output settings for the next generations.',
    inputSchema: obj({
      model: str(
        '"nano-banana-pro" (best quality, text), "nano-banana-2" (faster, cheaper) or "nano-banana-3" (editable layers and transparency; Gemini API provider only, slower: 30–90 s).',
        { enum: ['nano-banana-pro', 'nano-banana-2', 'nano-banana-3'] },
      ),
      layered: {
        type: 'boolean',
        description:
          'With nano-banana-3: produce editable layers (background, subjects, title as real text) instead of a flat image. Default true.',
      },
      aspectRatio: str('16:9 for YouTube thumbnails.', { enum: ['16:9', '9:16', '4:3', '1:1', '21:9'] }),
      resolution: str('Output resolution.', { enum: ['1K', '2K', '4K'] }),
      count: { type: 'integer', enum: [1, 2, 4], description: 'Variations per generate call.' },
    }),
  },
  {
    name: 'add_reference',
    description:
      'Attach a reference image to the brief (a product, a scene, a style example…). Max 14 images including people. Pass exactly one of path or url.',
    inputSchema: obj({
      path: str('Absolute path of a local image file.'),
      url: str('http(s) URL of an image.'),
      label: str('What the image is, e.g. "the product", "style to imitate". Helps the model use it right.'),
    }),
  },
  {
    name: 'remove_references',
    description: 'Detach reference images from the brief (all of them if ids is omitted).',
    inputSchema: obj({ ids: { type: 'array', items: { type: 'string' }, description: 'Reference ids from get_state.' } }),
  },
  {
    name: 'remix_youtube',
    description: "Attach an existing YouTube video's thumbnail as a reference (to remix or restyle it).",
    inputSchema: obj({ url: str('YouTube video URL or id.') }, ['url']),
  },
  {
    name: 'set_people',
    description:
      'Choose which saved people (personas, see get_state) appear in the thumbnail. Their photos are sent with an identity lock. Max 5.',
    inputSchema: obj({ ids: { type: 'array', items: { type: 'string' }, description: 'Persona ids; [] for none.' } }, ['ids']),
  },
  {
    name: 'suggest_concepts',
    description: 'Ask the studio for 3 distinct thumbnail concepts (brief, overlay text, style) from a title and a rough idea.',
    inputSchema: obj({
      videoTitle: str('Defaults to the brief video title.'),
      idea: str('Rough idea; defaults to the brief.'),
    }),
  },
  {
    name: 'generate',
    description:
      'Generate thumbnails from the brief (fields passed here are saved to the brief first). Waits until done (30-90 s) and returns the new ids with small previews. Costs API credits on the user key.',
    inputSchema: obj({
      ...BRIEF_FIELDS,
      count: { type: 'integer', enum: [1, 2, 4], description: 'Variations (defaults to the output setting).' },
      previews: { type: 'boolean', description: 'Return preview images (default true).' },
    }),
  },
  {
    name: 'edit_thumbnail',
    description:
      'Edit a thumbnail with a plain instruction ("make the background red", "remove the text"). Everything else is kept. With region, only that rectangle changes. Creates a new thumbnail linked to its parent. On a layered image (get_state: layered) prefer update_layer (text, colors, position: instant and free), edit_layer (one layer) or regenerate_background; called here it edits the whole image and keeps the layers (no region on layered images: use edit_layer with region).',
    inputSchema: obj(
      {
        id,
        instruction: str('What to change, one thing at a time works best.'),
        region: REGION,
        previews,
      },
      ['instruction'],
    ),
  },
  // ─── Layers (Generation.doc) ──────────────────────────
  {
    name: 'get_layers',
    description:
      'Layers of a layered thumbnail, bottom → top: id, name, kind (image|text), role (background|subject|element), visibility, position and size in document units (doc width×height, e.g. 1920×1080: always read it, never assume), effects; for text: lines with font sizes, font, weight, fill and an approximate bbox. Call before any layer tool. Flat image → make_editable first.',
    inputSchema: obj({ id }),
  },
  {
    name: 'update_layer',
    description:
      'Change a layer directly, instantly and for free (no AI): text, font, colors, effects, position, size, visibility. Use this for every text change (wording, size, color, font): never regenerate or AI-edit an image to change its text. Only the fields you pass change; the user can undo it. Coordinates are document units (see get_layers).',
    inputSchema: obj(
      {
        id,
        layer_id: layerId,
        name: str('Layer name.'),
        visible: { type: 'boolean' },
        locked: { type: 'boolean', description: 'Locked layers cannot be dragged by the user.' },
        opacity: num('0–1.', { minimum: 0, maximum: 1 }),
        blend: str('Blend mode.', {
          enum: ['normal', 'multiply', 'screen', 'overlay', 'darken', 'lighten', 'color-dodge', 'color-burn', 'hard-light', 'soft-light', 'difference', 'luminosity'],
        }),
        x: num('Image: left edge. Text: origin the line offsets are relative to.'),
        y: num('Image: top edge. Text: origin the line offsets are relative to.'),
        scale: num('Absolute scale factor (1 = original size), applied from the layer origin (x, y): adjust x/y to keep it centered.', { minimum: 0.05, maximum: 20 }),
        rotation: num('Degrees.', { minimum: -360, maximum: 360 }),
        lines: {
          type: 'array',
          items: { type: 'string' },
          minItems: 1,
          description: 'Text only. New text, one string per line. Existing lines keep their size and position; extra lines copy the last line and stack below.',
        },
        line_sizes: { type: 'array', items: { type: 'number', minimum: 4, maximum: 1000 }, description: 'Text only. Font size per line (document units), first lines first.' },
        font: str('Text only. One of: Montserrat, Poppins, Inter, Archivo Black, Anton, Bebas Neue, Oswald, Bangers, Luckiest Guy, Permanent Marker.'),
        weight: num('Text only. Snapped to the weights the font has (e.g. Montserrat 700/800/900).'),
        fill: hex('Text only. Solid text color.'),
        gradient: obj({ from: hex('Start color.'), to: hex('End color.'), angle: num('Degrees, 90 = top → bottom (default).') }, ['from', 'to']),
        uppercase: { type: 'boolean', description: 'Text only.' },
        italic: { type: 'boolean', description: 'Text only.' },
        letter_spacing: num('Text only. Extra space between letters, document units.', { minimum: -50, maximum: 200 }),
        shadow: nullable(
          obj({ color: hex('Shadow color.'), opacity: num('0–1.'), blur: num('Blur radius.'), dx: num('X offset.'), dy: num('Y offset.') }),
        ),
        stroke: nullable(obj({ color: hex('Outline color.'), width: num('Outline width.') })),
        glow: nullable(obj({ color: hex('Glow color.'), opacity: num('0–1.'), blur: num('Glow radius.') })),
        previews,
      },
      ['layer_id'],
    ),
  },
  {
    name: 'reorder_layer',
    description: 'Move a layer in the stack (instant, free). Keep the background at the bottom.',
    inputSchema: obj(
      {
        id,
        layer_id: layerId,
        position: {
          anyOf: [
            { type: 'string', enum: ['front', 'back', 'forward', 'backward'] },
            { type: 'integer', minimum: 0, description: 'Index, 0 = bottom.' },
          ],
        },
        previews,
      },
      ['layer_id', 'position'],
    ),
  },
  {
    name: 'remove_layer',
    description: 'Delete a layer (instant, free, undoable with undo_layers). To hide it temporarily, update_layer {visible: false} instead.',
    inputSchema: obj({ id, layer_id: layerId, previews }, ['layer_id']),
  },
  {
    name: 'duplicate_layer',
    description: 'Copy a layer just above itself, offset by 24 units; returns the new layer id.',
    inputSchema: obj({ id, layer_id: layerId, previews }, ['layer_id']),
  },
  {
    name: 'undo_layers',
    description: 'Undo the last manual layer change (update/reorder/remove/duplicate) on this thumbnail. AI edits are separate versions: they are not undone here.',
    inputSchema: obj({ id, previews }),
  },
  {
    name: 'redo_layers',
    description: 'Redo the last undone manual layer change.',
    inputSchema: obj({ id, previews }),
  },
  {
    name: 'duplicate_as_variant',
    description:
      'Copy a layered thumbnail as a new version (free), to try an alternative (other wording, colors) on the copy and compare both with rank_thumbnails.',
    inputSchema: obj({ id, previews }),
  },
  {
    name: 'make_editable',
    description: `Decompose a flat thumbnail into editable layers (background, subjects, text as real text) as a new version. ${AI_COST} Use it on older or non-layered images before layer tools.`,
    inputSchema: obj({ id, previews }),
  },
  {
    name: 'edit_layer',
    description: `Redraw one image layer with AI ("make him smile", "turn the laptop red"); other layers stay untouched. New version. ${AI_COST} Not for text layers: use update_layer.`,
    inputSchema: obj({ id, layer_id: layerId, instruction: str('What to change on this layer.'), region: REGION, previews }, ['layer_id', 'instruction']),
  },
  {
    name: 'regenerate_background',
    description: `Replace only the background layer, keeping subjects and text. New version. ${AI_COST}`,
    inputSchema: obj({ id, instruction: str('The new background, e.g. "a dark server room with blue neon". Omit for a fresh take.'), previews }),
  },
  {
    name: 'add_element',
    description: `Generate a new cut-out element layer (an arrow, an emoji, a logo-like object…) and add it on top. New version. ${AI_COST} Then place it with update_layer.`,
    inputSchema: obj({ id, description: str('The element, e.g. "a big red curved arrow pointing left".'), previews }, ['description']),
  },
  {
    name: 'upscale_layer',
    description: `Re-render one image layer at higher resolution (when it looks soft after scaling up). New version. ${AI_COST}`,
    inputSchema: obj({ id, layer_id: layerId, previews }, ['layer_id']),
  },
  {
    name: 'suggest_titles',
    description:
      'Suggest alternative wordings for a text layer (cheap text call). Each suggestion is a list of lines: apply one with update_layer {lines}.',
    inputSchema: obj({ id, layer_id: layerId, translate_to: str('Translate the current text instead of rewording it.', { enum: ['en', 'fr'] }) }, ['layer_id']),
  },
  {
    name: 'view_thumbnail',
    description: 'Look at a thumbnail, with its prompt, lineage and score.',
    inputSchema: obj({
      id,
      size: str('"preview" (768 px, default) or "full".', { enum: ['preview', 'full'] }),
    }),
  },
  {
    name: 'select_thumbnail',
    description: 'Show this thumbnail in the studio canvas (also the default target of edit_thumbnail).',
    inputSchema: obj({ id }, ['id']),
  },
  {
    name: 'set_favorite',
    description: 'Star or unstar a thumbnail.',
    inputSchema: obj({ id, favorite: { type: 'boolean' } }, ['favorite']),
  },
  {
    name: 'score_thumbnail',
    description:
      'Critique a thumbnail as a YouTube packaging expert: 0-100 score, 6 criteria, strengths, improvements and ready-to-apply edit instructions.',
    inputSchema: obj({ id }),
  },
  {
    name: 'rank_thumbnails',
    description: 'Rank 2 to 4 thumbnails by likely click-through, with reasons. Also shows them side by side in the studio.',
    inputSchema: obj({ ids: { type: 'array', items: { type: 'string' }, minItems: 2, maxItems: 4 } }, ['ids']),
  },
  {
    name: 'export_thumbnail',
    description: 'Save a thumbnail to disk. "youtube" = 1280×720 JPEG under 2 MB, ready to upload.',
    inputSchema: obj({
      id,
      path: str('Destination file or directory (default: current directory).'),
      format: str('Default "youtube".', { enum: ['youtube', 'original'] }),
    }),
  },
  {
    name: 'set_view',
    description: 'Change what the user sees: the image, a YouTube feed mock-up (how it looks among other videos), or the picked thumbnails side by side.',
    inputSchema: obj({
      view: str('Canvas view.', { enum: ['image', 'feed', 'compare'] }),
      safeZones: { type: 'boolean', description: 'Overlay the zones YouTube covers (duration badge…).' },
    }),
  },
  {
    name: 'cancel_jobs',
    description: 'Cancel every running generation.',
    inputSchema: obj(),
  },
];

/** Studio-side shape of add_reference once the server has read the file. */
export interface AddReferenceArgs {
  data: string;
  mimeType: string;
  label?: string;
}
