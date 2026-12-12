/**
 * Studio side of the agent tools: each one maps to store actions, so whatever an
 * agent does is exactly what a click would do, and the user watches it happen.
 * Definitions (names, schemas) live in protocol.ts.
 */
import { useWorkspace, MAX_PERSONAS, type Brief, type Outcome, type ViewMode } from '../stores/workspace';
import { useSettings } from '../stores/settings';
import { useEditor } from '../stores/editor';
import { STYLES, findStyle } from '../lib/styles';
import { suggestConcepts } from '../lib/ai';
import { blobToBase64, exportForYouTube, extensionFor, normaliseUpload, prepareReference, rectMask } from '../lib/images';
import { extractVideoId, fetchThumbnail, fetchVideoTitle } from '../lib/youtube';
import { listProjects } from '../lib/db';
import type { AspectRatio, Generation, ModelId, Resolution } from '../lib/types';
import type { LayerDoc } from '../lib/layers/types';
import type { AddReferenceArgs, ToolContent, ToolResult } from './protocol';
import { ToolError, buildLayerPatch, reorderIndex, summarizeDoc, summarizeLayer } from './layers';

export { ToolError };

type Args = Record<string, unknown>;
type Handler = (args: Args) => Promise<ToolResult>;

// ─── Helpers ─────────────────────────────────────────────

const ws = () => useWorkspace.getState();

function json(value: unknown): ToolContent {
  return { type: 'text', text: JSON.stringify(value, null, 2) };
}
function ok(value: unknown, extra: ToolContent[] = []): ToolResult {
  return { content: [json(value), ...extra] };
}

function str(args: Args, key: string): string | undefined {
  const v = args[key];
  if (v === undefined || v === null) return undefined;
  if (typeof v !== 'string') throw new ToolError(`"${key}" must be a string`);
  return v;
}
function oneOf<T extends string | number>(args: Args, key: string, values: readonly T[]): T | undefined {
  const v = args[key];
  if (v === undefined || v === null) return undefined;
  if (!values.includes(v as T)) throw new ToolError(`"${key}" must be one of ${values.join(', ')}`);
  return v as T;
}
function bool(args: Args, key: string): boolean | undefined {
  const v = args[key];
  if (v === undefined || v === null) return undefined;
  if (typeof v !== 'boolean') throw new ToolError(`"${key}" must be a boolean`);
  return v;
}
function strings(args: Args, key: string): string[] | undefined {
  const v = args[key];
  if (v === undefined || v === null) return undefined;
  if (!Array.isArray(v) || v.some((x) => typeof x !== 'string')) throw new ToolError(`"${key}" must be an array of strings`);
  return v as string[];
}

/** The generation an id points to, or the selected one. */
function target(args: Args): Generation {
  const id = str(args, 'id') ?? ws().selectedId;
  if (!id) throw new ToolError('No thumbnail selected: pass an id (see get_state).');
  const gen = ws().generations.find((g) => g.id === id);
  if (!gen) throw new ToolError(`Unknown thumbnail "${id}" in the current project (see get_state, or open_project).`);
  return gen;
}

function summary(g: Generation) {
  return {
    id: g.id,
    kind: g.kind,
    parentId: g.parentId,
    prompt: g.prompt.length > 240 ? `${g.prompt.slice(0, 240)}…` : g.prompt,
    size: `${g.width}×${g.height}`,
    model: g.params.model,
    createdAt: new Date(g.createdAt).toISOString(),
    favorite: !!g.favorite,
    score: g.score?.overall,
    layered: !!g.doc,
    layers: g.doc?.layers.length,
  };
}

async function preview(blob: Blob, full = false): Promise<ToolContent> {
  if (full) return { type: 'image', ...(await blobToBase64(blob)) };
  const url = await prepareReference(blob, 768, 150_000);
  const comma = url.indexOf(',');
  return { type: 'image', data: url.slice(comma + 1), mimeType: url.slice(5, url.indexOf(';')) };
}

async function withPreviews(outcomes: Outcome<Generation>[], previews: boolean): Promise<ToolResult> {
  const created = outcomes.flatMap((o) => (o.value ? [summary(o.value)] : []));
  const errors = outcomes.flatMap((o) => (o.error ? [o.error] : []));
  if (!created.length) return { content: [json({ errors: errors.length ? errors : ['Nothing was generated.'] })], isError: true };
  const images = previews ? await Promise.all(outcomes.flatMap((o) => (o.value ? [preview(o.value.blob)] : []))) : [];
  return ok({ created, errors: errors.length ? errors : undefined }, images);
}

function region(args: Args): { x: number; y: number; width: number; height: number } | undefined {
  const r = args.region as { x: number; y: number; width: number; height: number } | undefined;
  if (r === undefined || r === null) return undefined;
  if (typeof r !== 'object' || [r.x, r.y, r.width, r.height].some((n) => typeof n !== 'number' || n < 0 || n > 1)) {
    throw new ToolError('"region" values are fractions between 0 and 1.');
  }
  return r;
}

// ─── Layers ──────────────────────────────────────────────

/** A layered generation (selected in the studio, since layer actions act on the selection) and its doc. */
function layered(args: Args): { gen: Generation; doc: LayerDoc } {
  const gen = target(args);
  if (!gen.doc) {
    throw new ToolError(
      `Thumbnail "${gen.id}" has no layers (flat image). Call make_editable to get an editable layered copy (30–90 s, Gemini credits), or use edit_thumbnail.`,
    );
  }
  if (gen.id !== ws().selectedId) ws().select(gen.id);
  return { gen, doc: gen.doc };
}

function layerOf(doc: LayerDoc, args: Args) {
  const layerId = str(args, 'layer_id');
  if (!layerId) throw new ToolError('"layer_id" is required (see get_layers).');
  const layer = doc.layers.find((l) => l.id === layerId);
  if (!layer) throw new ToolError(`Unknown layer "${layerId}" (see get_layers).`);
  return layer;
}

/** After a manual edit: wait for the flattened render, then report the doc (or one layer) and a preview. */
async function afterManualEdit(genId: string, args: Args, report: (doc: LayerDoc) => Record<string, unknown>): Promise<ToolResult> {
  await useEditor.getState().flush();
  const gen = ws().generations.find((g) => g.id === genId);
  if (!gen?.doc) throw new ToolError('The thumbnail disappeared while editing.');
  const images = (bool(args, 'previews') ?? true) ? [await preview(gen.blob)] : [];
  return ok({ id: gen.id, ...report(gen.doc) }, images);
}

/** AI layer actions: pending manual edits are saved first; the store creates one new version and selects it. */
async function aiLayer(args: Args, run: () => Promise<Outcome<Generation>>): Promise<ToolResult> {
  await useEditor.getState().flush();
  const outcome = await run();
  const result = await withPreviews([outcome], bool(args, 'previews') ?? true);
  if (!result.isError && outcome.value?.doc) {
    result.content.splice(1, 0, { type: 'text', text: 'The new version is selected and is what layer tools now target. Call get_layers before placing or restyling layers.' });
  }
  return result;
}

function requireKey(): string {
  const key = useSettings.getState().apiKey();
  if (!key) throw new ToolError('No API key set in the studio. Ask the user to add one in Settings.');
  return key;
}

const BRIEF_KEYS = ['videoTitle', 'brief', 'overlayText', 'textMode', 'styleId'] as const;

function applyBrief(args: Args): void {
  const patch: Partial<Brief> = {};
  for (const key of BRIEF_KEYS) {
    const value = key === 'textMode' ? oneOf(args, key, ['render', 'space'] as const) : str(args, key);
    if (value !== undefined) (patch as Record<string, string>)[key] = value;
  }
  if (patch.styleId && !findStyle(patch.styleId)) throw new ToolError(`Unknown styleId "${patch.styleId}" (see list_styles).`);
  if (Object.keys(patch).length) ws().setBrief(patch);
}

// ─── Tools ───────────────────────────────────────────────

export const handlers: Record<string, Handler> = {
  get_state: async (args) => {
    const s = ws();
    const settings = useSettings.getState();
    const limit = typeof args.limit === 'number' ? Math.max(1, Math.min(100, args.limit)) : 20;
    const project = s.projects.find((p) => p.id === s.projectId);
    return ok({
      project: project && { id: project.id, name: project.name },
      brief: s.brief,
      output: {
        provider: settings.provider,
        apiKeySet: !!settings.apiKey(),
        model: settings.model,
        aspectRatio: settings.aspectRatio,
        resolution: settings.resolution,
        count: settings.count,
      },
      references: s.refs.map((r) => ({ id: r.id, source: r.source, label: r.label })),
      people: s.personas.map((p) => ({
        id: p.id,
        name: p.name,
        description: p.description,
        photos: p.photos.length,
        selected: s.personaIds.includes(p.id),
      })),
      brandKit: { enabled: s.brand.enabled, channelName: s.brand.channelName || undefined },
      jobs: s.jobs.map((j) => ({ id: j.id, kind: j.kind, status: j.status, seconds: Math.round(j.elapsed / 1000), error: j.error })),
      view: s.view,
      selectedId: s.selectedId,
      pickedIds: s.pickedIds,
      totalThumbnails: s.generations.length,
      thumbnails: s.generations.slice(0, limit).map(summary),
    });
  },

  list_styles: async () => {
    const lang = useSettings.getState().lang;
    return ok(STYLES.map((st) => ({ id: st.id, name: st.name[lang], goodFor: st.hint[lang] })));
  },

  list_projects: async () => {
    const current = ws().projectId;
    const projects = await listProjects();
    return ok(projects.map((p) => ({ id: p.id, name: p.name, current: p.id === current, updatedAt: new Date(p.updatedAt).toISOString() })));
  },

  open_project: async (args) => {
    const id = str(args, 'id');
    if (!id || !ws().projects.some((p) => p.id === id)) throw new ToolError(`Unknown project "${id}" (see list_projects).`);
    await ws().openProject(id);
    return ok({ opened: id, thumbnails: ws().generations.length });
  },

  new_project: async (args) => {
    await ws().newProject(str(args, 'name')?.trim() || undefined);
    return ok({ created: ws().projectId });
  },

  rename_project: async (args) => {
    const name = str(args, 'name')?.trim();
    if (!name) throw new ToolError('"name" is required');
    await ws().renameProject(name);
    return ok({ renamed: ws().projectId, name });
  },

  set_brief: async (args) => {
    applyBrief(args);
    return ok({ brief: ws().brief });
  },

  set_output: async (args) => {
    const patch = {
      model: oneOf<ModelId>(args, 'model', ['nano-banana-pro', 'nano-banana-2', 'nano-banana-3']),
      layered: bool(args, 'layered'),
      aspectRatio: oneOf<AspectRatio>(args, 'aspectRatio', ['16:9', '9:16', '4:3', '1:1', '21:9']),
      resolution: oneOf<Resolution>(args, 'resolution', ['1K', '2K', '4K']),
      count: oneOf(args, 'count', [1, 2, 4] as const),
    };
    const { provider } = useSettings.getState();
    if (patch.model === 'nano-banana-3' && provider !== 'gemini') {
      throw new ToolError(`nano-banana-3 needs the Gemini API provider (current: ${provider}). Ask the user to switch it in Settings.`);
    }
    useSettings.getState().set(Object.fromEntries(Object.entries(patch).filter(([, v]) => v !== undefined)));
    const settings = useSettings.getState();
    const { model, aspectRatio, resolution, count } = settings;
    return ok({ model, layered: settings.layeredActive(), aspectRatio, resolution, count });
  },

  add_reference: async (args) => {
    const { data, mimeType, label } = args as unknown as AddReferenceArgs;
    if (typeof data !== 'string' || !mimeType?.startsWith('image/')) throw new ToolError('Not an image.');
    const bytes = Uint8Array.from(atob(data), (c) => c.charCodeAt(0));
    const blob = await normaliseUpload(new Blob([bytes], { type: mimeType }));
    if (!ws().addRef(blob, 'upload', label || undefined)) throw new ToolError('Reference limit reached (14 images).');
    const ref = ws().refs[ws().refs.length - 1];
    return ok({ added: ref.id, references: ws().refs.length });
  },

  remove_references: async (args) => {
    const ids = strings(args, 'ids');
    if (ids) ids.forEach((id) => ws().removeRef(id));
    else ws().clearRefs();
    return ok({ references: ws().refs.map((r) => ({ id: r.id, label: r.label })) });
  },

  remix_youtube: async (args) => {
    const videoId = extractVideoId(str(args, 'url') ?? '');
    if (!videoId) throw new ToolError('Not a YouTube URL.');
    const [thumb, title] = await Promise.all([fetchThumbnail(videoId), fetchVideoTitle(videoId)]);
    if (!thumb) throw new ToolError('Could not load this video thumbnail.');
    if (!ws().addRef(thumb, 'youtube', title ? `YouTube: ${title}` : 'YouTube thumbnail')) {
      throw new ToolError('Reference limit reached (14 images).');
    }
    const ref = ws().refs[ws().refs.length - 1];
    return ok({ added: ref.id, videoTitle: title }, [await preview(thumb)]);
  },

  set_people: async (args) => {
    const ids = strings(args, 'ids') ?? [];
    const known = new Set(ws().personas.map((p) => p.id));
    const unknown = ids.filter((id) => !known.has(id));
    if (unknown.length) throw new ToolError(`Unknown people: ${unknown.join(', ')} (see get_state).`);
    if (ids.length > MAX_PERSONAS) throw new ToolError(`At most ${MAX_PERSONAS} people.`);
    useWorkspace.setState({ personaIds: [...new Set(ids)] });
    return ok({ selected: ws().personaIds });
  },

  suggest_concepts: async (args) => {
    const apiKey = requireKey();
    const { provider, lang } = useSettings.getState();
    const concepts = await suggestConcepts(
      { provider, apiKey },
      {
        videoTitle: str(args, 'videoTitle') ?? ws().brief.videoTitle,
        idea: str(args, 'idea') ?? ws().brief.brief,
        lang,
        styles: STYLES.map((st) => ({ id: st.id, name: st.name.en })),
      },
    );
    return ok({ concepts, hint: 'Apply one with generate({ brief, overlayText, styleId }).' });
  },

  generate: async (args) => {
    // Validate before touching the brief: a failed call must not wipe what the user typed.
    if (!(str(args, 'brief') ?? ws().brief.brief).trim()) throw new ToolError('The brief is empty: pass "brief".');
    const count = oneOf(args, 'count', [1, 2, 4] as const);
    requireKey();
    applyBrief(args);
    if (count) useSettings.getState().set({ count });
    return withPreviews(await ws().generate(), bool(args, 'previews') ?? true);
  },

  edit_thumbnail: async (args) => {
    const instruction = str(args, 'instruction')?.trim();
    if (!instruction) throw new ToolError('"instruction" is required');
    const gen = target(args);
    const rect = region(args);
    requireKey();
    if (gen.id !== ws().selectedId) ws().select(gen.id);
    // Whole-image edit of a layered image: the store keeps it layered (and has no region mode for it).
    if (gen.doc && rect) {
      throw new ToolError('This thumbnail is layered: for a local change use edit_layer with layer_id and region (or update_layer for text).');
    }
    if (gen.doc) return aiLayer(args, () => ws().editLayered(instruction));
    const mask = rect ? rectMask(gen.width, gen.height, rect) : undefined;
    return withPreviews(await ws().edit(instruction, { mask }), bool(args, 'previews') ?? true);
  },

  // ─── Layers ─────────────────────────────────────────

  get_layers: async (args) => {
    const gen = target(args);
    if (!gen.doc) {
      throw new ToolError(`Thumbnail "${gen.id}" has no layers (flat image). Call make_editable to get an editable layered copy (30–90 s, Gemini credits).`);
    }
    return ok({ id: gen.id, ...summarizeDoc(gen.doc) });
  },

  update_layer: async (args) => {
    const { gen, doc } = layered(args);
    const layer = layerOf(doc, args);
    const patch = buildLayerPatch(layer, args);
    useEditor.getState().selectLayer(layer.id);
    useEditor.getState().updateLayer(layer.id, patch);
    return afterManualEdit(gen.id, args, (d) => {
      const index = d.layers.findIndex((l) => l.id === layer.id);
      return { layer: summarizeLayer(d.layers[index], index) };
    });
  },

  reorder_layer: async (args) => {
    const { gen, doc } = layered(args);
    const layer = layerOf(doc, args);
    useEditor.getState().moveLayer(layer.id, reorderIndex(doc, layer.id, args.position));
    return afterManualEdit(gen.id, args, (d) => ({ order: d.layers.map((l, i) => `${i}: ${l.name} (${l.id})`) }));
  },

  remove_layer: async (args) => {
    const { gen, doc } = layered(args);
    const layer = layerOf(doc, args);
    if (doc.layers.length < 2) throw new ToolError('This is the only layer left.');
    useEditor.getState().removeLayer(layer.id);
    return afterManualEdit(gen.id, args, (d) => ({ removed: layer.id, layers: d.layers.length }));
  },

  duplicate_layer: async (args) => {
    const { gen, doc } = layered(args);
    const layer = layerOf(doc, args);
    const index = doc.layers.indexOf(layer);
    useEditor.getState().duplicateLayer(layer.id);
    return afterManualEdit(gen.id, args, (d) => ({ created: summarizeLayer(d.layers[index + 1], index + 1) }));
  },

  undo_layers: async (args) => {
    const { gen } = layered(args);
    if (!useEditor.getState().canUndo()) throw new ToolError('Nothing to undo on this thumbnail (history is kept per thumbnail while the tab is open).');
    useEditor.getState().undo();
    return afterManualEdit(gen.id, args, (d) => ({ undone: true, canUndo: useEditor.getState().canUndo(), layers: d.layers.length }));
  },

  redo_layers: async (args) => {
    const { gen } = layered(args);
    if (!useEditor.getState().canRedo()) throw new ToolError('Nothing to redo on this thumbnail.');
    useEditor.getState().redo();
    return afterManualEdit(gen.id, args, (d) => ({ redone: true, canRedo: useEditor.getState().canRedo(), layers: d.layers.length }));
  },

  duplicate_as_variant: async (args) => {
    layered(args);
    const variant = await useEditor.getState().duplicateAsVariant();
    if (!variant) throw new ToolError('Could not duplicate this thumbnail.');
    const images = (bool(args, 'previews') ?? true) ? [await preview(variant.blob)] : [];
    return ok({ created: summary(variant), hint: 'The variant is now selected: change it with update_layer, then compare with rank_thumbnails.' }, images);
  },

  make_editable: async (args) => {
    const gen = target(args);
    if (gen.doc) throw new ToolError(`Thumbnail "${gen.id}" already has layers (see get_layers).`);
    if (gen.id !== ws().selectedId) ws().select(gen.id);
    return aiLayer(args, () => ws().makeEditable(gen.id));
  },

  edit_layer: async (args) => {
    const instruction = str(args, 'instruction')?.trim();
    if (!instruction) throw new ToolError('"instruction" is required');
    const { gen, doc } = layered(args);
    const layer = layerOf(doc, args);
    if (layer.kind === 'text') throw new ToolError(`"${layer.name}" is a text layer: change it with update_layer (lines, font, fill, effects), no AI needed.`);
    const rect = region(args);
    const mask = rect ? rectMask(gen.width, gen.height, rect) : undefined;
    return aiLayer(args, () => ws().editLayer(layer.id, instruction, { mask }));
  },

  regenerate_background: async (args) => {
    const instruction = str(args, 'instruction')?.trim() ?? '';
    const { doc } = layered(args);
    if (!doc.layers.some((l) => l.kind === 'image' && l.role === 'background')) throw new ToolError('This thumbnail has no background layer.');
    return aiLayer(args, () => ws().regenerateBackground(instruction));
  },

  add_element: async (args) => {
    const description = str(args, 'description')?.trim();
    if (!description) throw new ToolError('"description" is required');
    layered(args);
    return aiLayer(args, () => ws().addElement(description));
  },

  upscale_layer: async (args) => {
    const { doc } = layered(args);
    const layer = layerOf(doc, args);
    if (layer.kind !== 'image') throw new ToolError('Only image layers can be upscaled (text is always sharp).');
    return aiLayer(args, () => ws().upscaleLayer(layer.id));
  },

  suggest_titles: async (args) => {
    const { doc } = layered(args);
    const layer = layerOf(doc, args);
    if (layer.kind !== 'text') throw new ToolError(`"${layer.name}" is not a text layer.`);
    const translateTo = oneOf(args, 'translate_to', ['en', 'fr'] as const);
    await useEditor.getState().flush();
    const { value, error } = await ws().suggestTitles(layer.id, translateTo ? { translateTo } : undefined);
    if (!value) throw new ToolError(error ?? 'No suggestion.');
    return ok({
      layer_id: layer.id,
      current: layer.lines.map((l) => l.text),
      suggestions: value,
      hint: 'Apply one with update_layer({ layer_id, lines }).',
    });
  },

  view_thumbnail: async (args) => {
    const gen = target(args);
    const full = oneOf(args, 'size', ['preview', 'full'] as const) === 'full';
    const byId = new Map(ws().generations.map((g) => [g.id, g]));
    const ancestors: string[] = [];
    for (let p = gen.parentId; p; p = byId.get(p)?.parentId) ancestors.unshift(p);
    return ok(
      {
        ...summary(gen),
        prompt: gen.prompt,
        fullPrompt: gen.fullPrompt,
        videoTitle: gen.videoTitle,
        lineage: ancestors,
        children: ws().generations.filter((g) => g.parentId === gen.id).map((g) => g.id),
        score: gen.score,
      },
      [await preview(gen.blob, full)],
    );
  },

  select_thumbnail: async (args) => {
    const gen = target(args);
    ws().select(gen.id);
    if (ws().view === 'compare') ws().setView('image');
    return ok({ selected: gen.id });
  },

  set_favorite: async (args) => {
    const gen = target(args);
    const favorite = bool(args, 'favorite') ?? true;
    if (!!gen.favorite !== favorite) await ws().toggleFavorite(gen.id);
    return ok({ id: gen.id, favorite });
  },

  score_thumbnail: async (args) => {
    const gen = target(args);
    requireKey();
    const { value, error } = await ws().score(gen.id);
    if (!value) throw new ToolError(error ?? 'Scoring failed.');
    return ok({ id: gen.id, ...value, createdAt: undefined });
  },

  rank_thumbnails: async (args) => {
    const ids = [...new Set(strings(args, 'ids') ?? [])];
    if (ids.length < 2 || ids.length > 4) throw new ToolError('Pass 2 to 4 ids.');
    ids.forEach((id) => target({ id }));
    requireKey();
    useWorkspace.setState({ pickedIds: ids, ranking: null });
    ws().setView('compare');
    const { value, error } = await ws().rankPicked();
    if (!value) throw new ToolError(error ?? 'Ranking failed.');
    return ok({
      ranking: value.order.map((i, rank) => ({ rank: rank + 1, id: ids[i], reason: value.reasons[i] })),
      winnerWhy: value.winnerWhy,
    });
  },

  export_thumbnail: async (args) => {
    const gen = target(args);
    const youtube = (oneOf(args, 'format', ['youtube', 'original'] as const) ?? 'youtube') === 'youtube';
    const blob = youtube ? await exportForYouTube(gen.blob) : gen.blob;
    const { data, mimeType } = await blobToBase64(blob);
    return {
      content: [json({ id: gen.id, format: youtube ? 'youtube' : 'original', bytes: blob.size })],
      file: { data, mimeType, name: `thumbnail-${gen.id}${youtube ? '-youtube' : ''}.${extensionFor(blob)}` },
    };
  },

  set_view: async (args) => {
    const view = oneOf<ViewMode>(args, 'view', ['image', 'feed', 'compare']);
    const safeZones = bool(args, 'safeZones');
    if (view) ws().setView(view);
    if (safeZones !== undefined) ws().setSafeZones(safeZones);
    return ok({ view: ws().view, safeZones: ws().safeZones });
  },

  cancel_jobs: async () => {
    const running = ws().jobs.filter((j) => j.status === 'running').length;
    ws().cancelAll();
    return ok({ canceled: running });
  },
};

export async function runTool(name: string, args: Args): Promise<ToolResult> {
  const handler = handlers[name];
  if (!handler) return { content: [{ type: 'text', text: `Unknown tool "${name}".` }], isError: true };
  try {
    return await handler(args ?? {});
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return { content: [{ type: 'text', text: message }], isError: true };
  }
}
