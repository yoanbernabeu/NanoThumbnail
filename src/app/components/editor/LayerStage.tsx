import { useEffect, useRef } from 'react';
import Konva from 'konva';
import { SafeZones } from '../canvas/SafeZones';
import { MaskLayer, type MaskTool } from '../canvas/MaskLayer';
import { fit, useElementSize } from '../../hooks/use-element-size';
import { useEditor } from '../../stores/editor';
import { useWorkspace } from '../../stores/workspace';
import { loadAssets, type LayerAssets } from '../../lib/layers/assets';
import { ensureFonts, fontsOf } from '../../lib/layers/font-loader';
import { createLayerNode, updateLayerNode } from '../../lib/layers/konva-nodes';
import type { Layer, LayerDoc } from '../../lib/layers/types';
import type { Generation } from '../../lib/types';

/**
 * Interactive layer canvas. Konva is driven imperatively with the same node
 * builders as the export (`lib/layers/render.ts`), so what you see is exactly
 * what gets exported. Lazy-loaded: Konva only ships when a layered image is open.
 */

/** Room around the frame so transform handles stay reachable at the edges. */
const PAD = 28;
/** Snap distance, in screen pixels. */
const SNAP_PX = 6;
const GUIDE_COLOR = '#ff2d87';

function isTyping(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null;
  return !!el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT' || el.isContentEditable);
}

function draggable(layer: Layer, selected: boolean): boolean {
  if (layer.locked || !layer.visible) return false;
  // A background follows the mouse only once picked: otherwise every miss-click drags it.
  return layer.kind === 'image' && layer.role === 'background' ? selected : true;
}

export default function LayerStage({
  gen,
  mask,
}: {
  gen: Generation & { doc: LayerDoc };
  /** Region brush over the selected layer; it sits above the stage and takes the pointer. */
  mask?: { tool: MaskTool; brushSize: number; clearSignal: number };
}) {
  const doc = gen.doc;
  const safeZones = useWorkspace((s) => s.safeZones);
  const layerId = useEditor((s) => s.layerId);
  const [boxRef, box] = useElementSize<HTMLDivElement>();
  const size = fit(doc.width / doc.height, { width: box.width - 48, height: box.height - 48 });
  const scale = size.width / doc.width;

  const containerRef = useRef<HTMLDivElement>(null);
  const stageRef = useRef<Konva.Stage | null>(null);
  const contentRef = useRef<Konva.Layer | null>(null);
  const uiRef = useRef<Konva.Layer | null>(null);
  const trRef = useRef<Konva.Transformer | null>(null);
  const groupsRef = useRef(new Map<string, Konva.Group>());
  const assetsRef = useRef<LayerAssets | null>(null);
  const docRef = useRef(doc);
  docRef.current = doc;
  const scaleRef = useRef(scale);
  scaleRef.current = scale;

  // ─── Stage lifecycle ───────────────────────────────────
  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    const stage = new Konva.Stage({ container, width: 1, height: 1 });
    const content = new Konva.Layer();
    const ui = new Konva.Layer();
    const tr = new Konva.Transformer({
      rotateAnchorOffset: 24,
      anchorSize: 9,
      anchorCornerRadius: 2,
      borderStroke: GUIDE_COLOR,
      anchorStroke: GUIDE_COLOR,
      keepRatio: true,
      // Shift frees the ratio, like most design tools.
      enabledAnchors: ['top-left', 'top-right', 'bottom-left', 'bottom-right', 'middle-left', 'middle-right', 'top-center', 'bottom-center'],
      ignoreStroke: true,
    });
    ui.add(tr);
    stage.add(content, ui);
    stage.on('mousedown touchstart', (e) => {
      if (e.target === stage) useEditor.getState().selectLayer(null);
    });
    stageRef.current = stage;
    contentRef.current = content;
    uiRef.current = ui;
    trRef.current = tr;
    const groups = groupsRef.current;
    return () => {
      stage.destroy();
      groups.clear();
      stageRef.current = contentRef.current = uiRef.current = trRef.current = null;
    };
  }, []);

  useEffect(() => {
    const stage = stageRef.current;
    if (!stage || !size.width) return;
    stage.size({ width: size.width + 2 * PAD, height: size.height + 2 * PAD });
    stage.scale({ x: scale, y: scale });
    stage.position({ x: PAD, y: PAD });
    // Layers may hang off the frame (a subject cropped by the edge): show only what exports.
    contentRef.current?.clip({ x: 0, y: 0, width: doc.width, height: doc.height });
    stage.batchDraw();
  }, [size.width, size.height, scale, doc.width, doc.height]);

  // ─── Sync layers → nodes ───────────────────────────────
  function commitTransform(id: string, group: Konva.Group) {
    useEditor.getState().updateLayer(id, {
      x: group.x(),
      y: group.y(),
      scaleX: group.scaleX(),
      scaleY: group.scaleY(),
      rotation: group.rotation(),
    });
  }

  function clearGuides() {
    uiRef.current?.find('.guide').forEach((n) => n.destroy());
  }

  /** Snap the dragged layer's edges/centre to the frame's edges, thirds and centre. */
  function snap(group: Konva.Group) {
    const content = contentRef.current;
    const ui = uiRef.current;
    if (!content || !ui) return;
    clearGuides();
    const { width: W, height: H } = docRef.current;
    const threshold = SNAP_PX / scaleRef.current;
    const box = group.getClientRect({ relativeTo: content, skipShadow: true });
    const axes = [
      { targets: [0, W / 3, W / 2, (2 * W) / 3, W], edges: [box.x, box.x + box.width / 2, box.x + box.width], horizontal: false },
      { targets: [0, H / 3, H / 2, (2 * H) / 3, H], edges: [box.y, box.y + box.height / 2, box.y + box.height], horizontal: true },
    ];
    for (const axis of axes) {
      let best: { delta: number; at: number } | null = null;
      for (const target of axis.targets) {
        for (const edge of axis.edges) {
          const delta = target - edge;
          if (Math.abs(delta) < threshold && (!best || Math.abs(delta) < Math.abs(best.delta))) best = { delta, at: target };
        }
      }
      if (!best) continue;
      if (axis.horizontal) group.y(group.y() + best.delta);
      else group.x(group.x() + best.delta);
      const points = axis.horizontal ? [0, best.at, W, best.at] : [best.at, 0, best.at, H];
      ui.add(new Konva.Line({ name: 'guide', points, stroke: GUIDE_COLOR, strokeWidth: 1 / scaleRef.current, dash: [4 / scaleRef.current, 4 / scaleRef.current], listening: false }));
    }
  }

  function sync() {
    const content = contentRef.current;
    const assets = assetsRef.current;
    if (!content || !assets) return;
    const groups = groupsRef.current;
    const current = docRef.current;
    const selected = useEditor.getState().layerId;
    const seen = new Set<string>();

    current.layers.forEach((layer, index) => {
      seen.add(layer.id);
      let group = groups.get(layer.id);
      if (!group) {
        const g: Konva.Group = createLayerNode(layer, assets);
        group = g;
        g.on('mousedown touchstart', () => useEditor.getState().selectLayer(layer.id));
        g.on('dragmove', () => snap(g));
        g.on('dragend', () => {
          clearGuides();
          commitTransform(layer.id, g);
        });
        g.on('transformend', () => commitTransform(layer.id, g));
        g.on('dblclick dbltap', () => {
          const l = docRef.current.layers.find((x) => x.id === layer.id);
          if (l?.kind === 'text') window.dispatchEvent(new CustomEvent('nt:edit-text', { detail: layer.id }));
        });
        g.on('mouseenter', () => {
          const stage = stageRef.current;
          if (stage && g.draggable()) stage.container().style.cursor = 'move';
        });
        g.on('mouseleave', () => {
          const stage = stageRef.current;
          if (stage) stage.container().style.cursor = 'default';
        });
        content.add(g);
        groups.set(layer.id, g);
      } else {
        updateLayerNode(group, layer, assets);
      }
      const node: Konva.Group = group;
      node.zIndex(index);
      node.draggable(draggable(layer, layer.id === selected));
    });

    for (const [id, group] of groups) {
      if (!seen.has(id)) {
        group.destroy();
        groups.delete(id);
      }
    }

    const tr = trRef.current;
    const target = selected ? groups.get(selected) : undefined;
    const layer = current.layers.find((l) => l.id === selected);
    tr?.nodes(target && layer && !layer.locked && layer.visible ? [target] : []);
    content.batchDraw();
    uiRef.current?.batchDraw();
  }

  // Assets and fonts must be ready before nodes can be (re)built.
  useEffect(() => {
    let cancelled = false;
    Promise.all([loadAssets(doc), ensureFonts(fontsOf(doc))]).then(([assets]) => {
      if (cancelled) return;
      assetsRef.current = assets;
      sync();
    });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [doc]);

  useEffect(sync, [layerId]); // eslint-disable-line react-hooks/exhaustive-deps

  // ─── Keyboard ──────────────────────────────────────────
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (isTyping(e.target) || document.querySelector('[role="dialog"]')) return;
      const editor = useEditor.getState();
      const mod = e.metaKey || e.ctrlKey;
      const key = e.key.toLowerCase();
      if (mod && key === 'z') {
        e.preventDefault();
        if (e.shiftKey) editor.redo();
        else editor.undo();
        return;
      }
      if (mod && key === 'y') {
        e.preventDefault();
        editor.redo();
        return;
      }
      const layer = docRef.current.layers.find((l) => l.id === editor.layerId);
      if (!layer) return;
      if (e.key === 'Escape') {
        editor.selectLayer(null);
      } else if (e.key === 'Delete' || e.key === 'Backspace') {
        e.preventDefault();
        editor.removeLayer(layer.id);
      } else if (mod && key === 'd') {
        e.preventDefault();
        editor.duplicateLayer(layer.id);
      } else if (e.key.startsWith('Arrow') && !layer.locked) {
        e.preventDefault();
        const step = e.shiftKey ? 10 : 1;
        const dx = e.key === 'ArrowLeft' ? -step : e.key === 'ArrowRight' ? step : 0;
        const dy = e.key === 'ArrowUp' ? -step : e.key === 'ArrowDown' ? step : 0;
        editor.updateLayer(layer.id, { x: layer.x + dx, y: layer.y + dy });
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  return (
    <div ref={boxRef} className="flex size-full items-center justify-center">
      <div
        className="relative rounded-lg shadow-lg ring-1 ring-border"
        style={{ width: size.width, height: size.height, visibility: size.width ? 'visible' : 'hidden' }}
      >
        {safeZones && (
          <div className="pointer-events-none absolute inset-0 z-10 overflow-hidden rounded-lg">
            <SafeZones aspectRatio={gen.params.aspectRatio} />
          </div>
        )}
        <div ref={containerRef} className="absolute" style={{ left: -PAD, top: -PAD, width: size.width + 2 * PAD, height: size.height + 2 * PAD }} />
        {mask && (
          <div className="absolute inset-0 z-20 overflow-hidden rounded-lg">
            <MaskLayer width={gen.width} height={gen.height} tool={mask.tool} brushSize={mask.brushSize} clearSignal={mask.clearSignal} />
          </div>
        )}
      </div>
    </div>
  );
}
