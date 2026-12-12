import { create } from 'zustand';
import * as db from '../lib/db';
import { FLATTEN_RATIO, type Layer, type LayerDoc } from '../lib/layers/types';
import type { Generation } from '../lib/types';
import { revokeBlobUrl, useWorkspace } from './workspace';

/**
 * Manual editing of a layered thumbnail (`Generation.doc`).
 *
 * Manual edits change the current version in place (debounced save + flattened
 * re-render); AI edits create a new version and live in the workspace store.
 * Undo history is per generation and kept in memory only.
 */

const HISTORY_LIMIT = 100;
/** Edits closer than this (a drag, a slider) form one undo step. */
const COALESCE_MS = 500;
const SAVE_DELAY_MS = 500;

interface History {
  past: LayerDoc[];
  future: LayerDoc[];
  lastPush: number;
}

interface EditorState {
  layerId: string | null;
  /** Bumped on every change so components can re-read canUndo/canRedo. */
  revision: number;
  /** Generation ids whose flattened image is being re-rendered. */
  rendering: string[];

  selectLayer: (id: string | null) => void;
  updateLayer: (id: string, patch: Partial<Layer>) => void;
  /** Replace the whole document (reorder, add, remove…), as one undo step. */
  setDoc: (doc: LayerDoc, opts?: { coalesce?: boolean }) => void;
  addLayer: (layer: Layer, index?: number) => void;
  removeLayer: (id: string) => void;
  duplicateLayer: (id: string) => void;
  moveLayer: (id: string, toIndex: number) => void;
  undo: () => void;
  redo: () => void;
  canUndo: () => boolean;
  canRedo: () => boolean;
  /** Fork the current state into a new version (A/B variants of the same design). */
  duplicateAsVariant: () => Promise<Generation | undefined>;
  /** Wait for pending saves (before export, scoring, closing the tab…). */
  flush: () => Promise<void>;
}

const histories = new Map<string, History>();
function historyOf(genId: string): History {
  let h = histories.get(genId);
  if (!h) {
    h = { past: [], future: [], lastPush: 0 };
    histories.set(genId, h);
  }
  return h;
}

function current(): Generation | undefined {
  const ws = useWorkspace.getState();
  return ws.generations.find((g) => g.id === ws.selectedId);
}

/** Swap a generation in the workspace list without touching IndexedDB. */
function replaceInWorkspace(gen: Generation) {
  const ws = useWorkspace.getState();
  useWorkspace.setState({ generations: ws.generations.map((g) => (g.id === gen.id ? gen : g)) });
}

// ─── Debounced save + flatten ────────────────────────────

const timers = new Map<string, ReturnType<typeof setTimeout>>();
const inflight = new Map<string, Promise<void>>();
/** Latest doc seen per generation, so a slow render never overwrites a newer edit. */
const latestDoc = new Map<string, LayerDoc>();

async function flatten(genId: string): Promise<void> {
  const doc = latestDoc.get(genId);
  if (!doc) return;
  useEditor.setState((s) => ({ rendering: [...new Set([...s.rendering, genId])] }));
  try {
    const { renderDoc } = await import('../lib/layers/render');
    const { blob, width, height } = await renderDoc(doc, { pixelRatio: FLATTEN_RATIO });
    if (latestDoc.get(genId) !== doc) return; // edited meanwhile: the next save renders again
    const gen = useWorkspace.getState().generations.find((g) => g.id === genId);
    if (!gen) return;
    // The score described the previous image.
    const updated: Generation = { ...gen, doc, blob, width, height, score: undefined };
    await db.putGeneration(updated);
    revokeBlobUrl(gen.blob);
    replaceInWorkspace(updated);
  } finally {
    useEditor.setState((s) => ({ rendering: s.rendering.filter((id) => id !== genId) }));
  }
}

function scheduleSave(genId: string, doc: LayerDoc) {
  latestDoc.set(genId, doc);
  clearTimeout(timers.get(genId));
  timers.set(
    genId,
    setTimeout(() => {
      timers.delete(genId);
      const run = (inflight.get(genId) ?? Promise.resolve()).then(() => flatten(genId)).catch((e) => console.error('[editor] save failed', e));
      inflight.set(genId, run);
    }, SAVE_DELAY_MS),
  );
}

export const useEditor = create<EditorState>((set, get) => {
  /** Apply a new doc to the selected generation, recording history. */
  function commit(next: LayerDoc, coalesce: boolean) {
    const gen = current();
    if (!gen?.doc) return;
    const h = historyOf(gen.id);
    const now = Date.now();
    if (!coalesce || now - h.lastPush > COALESCE_MS) {
      h.past.push(gen.doc);
      if (h.past.length > HISTORY_LIMIT) h.past.shift();
    }
    h.lastPush = now;
    h.future = [];
    replaceInWorkspace({ ...gen, doc: next });
    scheduleSave(gen.id, next);
    set({ revision: get().revision + 1 });
  }

  function withDoc(fn: (doc: LayerDoc) => LayerDoc | null, coalesce = false) {
    const doc = current()?.doc;
    if (!doc) return;
    const next = fn(doc);
    if (next) commit(next, coalesce);
  }

  return {
    layerId: null,
    revision: 0,
    rendering: [],

    selectLayer: (id) => {
      // A painted zone belongs to the layer it was painted for.
      if (id !== get().layerId && useWorkspace.getState().maskMode) useWorkspace.getState().setMaskMode(false);
      set({ layerId: id });
    },

    updateLayer: (id, patch) =>
      withDoc(
        (doc) => ({ ...doc, layers: doc.layers.map((l) => (l.id === id ? ({ ...l, ...patch } as Layer) : l)) }),
        true,
      ),

    setDoc: (doc, opts) => withDoc(() => doc, opts?.coalesce ?? false),

    addLayer: (layer, index) => {
      withDoc((doc) => {
        const layers = [...doc.layers];
        layers.splice(index ?? layers.length, 0, layer);
        return { ...doc, layers };
      });
      set({ layerId: layer.id });
    },

    removeLayer: (id) => {
      withDoc((doc) => ({ ...doc, layers: doc.layers.filter((l) => l.id !== id) }));
      if (get().layerId === id) set({ layerId: null });
    },

    duplicateLayer: (id) => {
      const doc = current()?.doc;
      const index = doc?.layers.findIndex((l) => l.id === id) ?? -1;
      if (!doc || index < 0) return;
      const source = doc.layers[index];
      const copy = { ...source, id: crypto.randomUUID(), name: `${source.name} 2`, x: source.x + 24, y: source.y + 24 } as Layer;
      get().addLayer(copy, index + 1);
    },

    moveLayer: (id, toIndex) =>
      withDoc((doc) => {
        const from = doc.layers.findIndex((l) => l.id === id);
        const to = Math.max(0, Math.min(doc.layers.length - 1, toIndex));
        if (from < 0 || from === to) return null;
        const layers = [...doc.layers];
        const [moved] = layers.splice(from, 1);
        layers.splice(to, 0, moved);
        return { ...doc, layers };
      }),

    undo: () => {
      const gen = current();
      if (!gen?.doc) return;
      const h = historyOf(gen.id);
      const prev = h.past.pop();
      if (!prev) return;
      h.future.push(gen.doc);
      h.lastPush = 0;
      replaceInWorkspace({ ...gen, doc: prev });
      scheduleSave(gen.id, prev);
      set({ revision: get().revision + 1 });
    },

    redo: () => {
      const gen = current();
      if (!gen?.doc) return;
      const h = historyOf(gen.id);
      const next = h.future.pop();
      if (!next) return;
      h.past.push(gen.doc);
      h.lastPush = 0;
      replaceInWorkspace({ ...gen, doc: next });
      scheduleSave(gen.id, next);
      set({ revision: get().revision + 1 });
    },

    canUndo: () => {
      const gen = current();
      return !!gen && (histories.get(gen.id)?.past.length ?? 0) > 0;
    },
    canRedo: () => {
      const gen = current();
      return !!gen && (histories.get(gen.id)?.future.length ?? 0) > 0;
    },

    duplicateAsVariant: async () => {
      await get().flush();
      const gen = current();
      if (!gen?.doc) return;
      const variant: Generation = {
        ...gen,
        id: db.uid('g_'),
        parentId: gen.id,
        kind: 'layers',
        createdAt: Date.now(),
        favorite: false,
        score: undefined,
      };
      await db.putGeneration(variant);
      useWorkspace.setState({ generations: [variant, ...useWorkspace.getState().generations], selectedId: variant.id });
      return variant;
    },

    flush: async () => {
      for (const [genId, timer] of timers) {
        clearTimeout(timer);
        timers.delete(genId);
        inflight.set(genId, (inflight.get(genId) ?? Promise.resolve()).then(() => flatten(genId)));
      }
      await Promise.all(inflight.values());
    },
  };
});

/** The selected layer of the selected generation, if any. */
export function useSelectedLayer(): Layer | undefined {
  const layerId = useEditor((s) => s.layerId);
  const doc = useWorkspace((s) => s.generations.find((g) => g.id === s.selectedId)?.doc);
  return doc?.layers.find((l) => l.id === layerId);
}

// A layer id only makes sense within its generation.
useWorkspace.subscribe((s, prev) => {
  if (s.selectedId !== prev.selectedId && useEditor.getState().layerId) useEditor.setState({ layerId: null });
});
