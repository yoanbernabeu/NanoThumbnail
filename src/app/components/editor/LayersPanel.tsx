import { useEffect, useRef, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  Copy,
  CopyPlus,
  Eye,
  EyeOff,
  GripVertical,
  ImageIcon,
  Lock,
  Minus,
  Plus,
  Redo2,
  Trash2,
  Type,
  Undo2,
  Unlock,
} from 'lucide-react';
import { Button } from '../ui/button';
import { Input } from '../ui/input';
import { ScrollArea } from '../ui/scroll-area';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../ui/select';
import { Toggle } from '../ui/toggle';
import { Tooltip, TooltipContent, TooltipTrigger } from '../ui/tooltip';
import { Section } from '../Section';
import { ColorInput, EffectBlock, NumberInput, PropRow, SliderInput } from './controls';
import { LayerAiInline } from './LayerAiPanel';
import { useBlobUrl } from '../../hooks/use-blob-url';
import type { Generation } from '../../lib/types';
import { useEditor, useSelectedLayer } from '../../stores/editor';
import { selectedGeneration, useWorkspace } from '../../stores/workspace';
import { FONT_CATALOG, findFont } from '../../lib/layers/fonts';
import { allCatalogFonts, ensureFonts } from '../../lib/layers/font-loader';
import type { BlendMode, Effects, ImageLayer, Layer, LayerDoc, TextLayer, TextLine } from '../../lib/layers/types';
import { useT, type TKey } from '../../i18n';
import { cn } from '../../lib/utils';

const BLENDS: BlendMode[] = ['normal', 'multiply', 'screen', 'overlay', 'darken', 'lighten', 'color-dodge', 'color-burn', 'hard-light', 'soft-light', 'difference', 'luminosity'];

const DEFAULT_SHADOW = { color: '#000000', opacity: 0.6, blur: 24, dx: 0, dy: 10 };
const DEFAULT_STROKE = { color: '#000000', width: 8 };
const DEFAULT_GLOW = { color: '#ffffff', opacity: 0.8, blur: 30 };

function IconTip({ label, children }: { label: string; children: React.ReactElement }) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>{children}</TooltipTrigger>
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  );
}

// ─── Layer list ──────────────────────────────────────────

function LayerThumb({ layer }: { layer: Layer }) {
  const url = useBlobUrl(layer.kind === 'image' ? layer.blob : undefined);
  if (layer.kind === 'text') {
    return (
      <span className="flex size-9 shrink-0 items-center justify-center rounded bg-muted ring-1 ring-border">
        <Type className="size-4 text-muted-foreground" />
      </span>
    );
  }
  return (
    <span className="checkerboard flex size-9 shrink-0 items-center justify-center overflow-hidden rounded ring-1 ring-border">
      {url ? <img src={url} alt="" className="max-h-full max-w-full object-contain" /> : <ImageIcon className="size-4" />}
    </span>
  );
}

function LayerRow({ layer, index, doc }: { layer: Layer; index: number; doc: LayerDoc }) {
  const t = useT();
  const { layerId, selectLayer, updateLayer, moveLayer } = useEditor();
  const [renaming, setRenaming] = useState(false);
  const [over, setOver] = useState(false);
  const selected = layer.id === layerId;
  const subtitle = layer.kind === 'text' ? layer.lines.map((l) => l.text).join(' ') : t(`layers.role.${layer.role}` as TKey);

  return (
    <div
      role="button"
      tabIndex={0}
      draggable={!renaming}
      onClick={() => selectLayer(layer.id)}
      onKeyDown={(e) => e.key === 'Enter' && selectLayer(layer.id)}
      onDragStart={(e) => {
        e.dataTransfer.setData('text/x-layer', layer.id);
        e.dataTransfer.effectAllowed = 'move';
      }}
      onDragOver={(e) => {
        if (!e.dataTransfer.types.includes('text/x-layer')) return;
        e.preventDefault();
        setOver(true);
      }}
      onDragLeave={() => setOver(false)}
      onDrop={(e) => {
        e.preventDefault();
        setOver(false);
        const id = e.dataTransfer.getData('text/x-layer');
        if (id && id !== layer.id) moveLayer(id, index);
      }}
      className={cn(
        'group flex items-center gap-2 rounded-md border border-transparent p-1 pr-1.5 text-left outline-none transition-colors hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring/50',
        selected && 'border-primary/40 bg-accent',
        over && 'border-primary border-dashed',
        !layer.visible && 'opacity-50',
      )}
    >
      <GripVertical className="size-3.5 shrink-0 cursor-grab text-muted-foreground/60" />
      <LayerThumb layer={layer} />
      <span className="min-w-0 flex-1">
        {renaming ? (
          <Input
            autoFocus
            defaultValue={layer.name}
            className="h-6 px-1.5 text-xs"
            onClick={(e) => e.stopPropagation()}
            onBlur={(e) => {
              updateLayer(layer.id, { name: e.target.value.trim() || layer.name });
              setRenaming(false);
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
              if (e.key === 'Escape') setRenaming(false);
            }}
          />
        ) : (
          <span className="block truncate text-xs font-medium" onDoubleClick={() => setRenaming(true)}>
            {layer.name}
          </span>
        )}
        <span className="block truncate text-[11px] text-muted-foreground">{subtitle}</span>
      </span>
      <IconTip label={layer.locked ? t('layers.unlock') : t('layers.lock')}>
        <Button
          variant="ghost"
          size="icon-xs"
          className={cn(!layer.locked && 'opacity-0 group-hover:opacity-100 focus-visible:opacity-100')}
          onClick={(e) => {
            e.stopPropagation();
            updateLayer(layer.id, { locked: !layer.locked });
          }}
        >
          {layer.locked ? <Lock /> : <Unlock />}
        </Button>
      </IconTip>
      <IconTip label={layer.visible ? t('layers.hide') : t('layers.show')}>
        <Button
          variant="ghost"
          size="icon-xs"
          onClick={(e) => {
            e.stopPropagation();
            updateLayer(layer.id, { visible: !layer.visible });
          }}
        >
          {layer.visible ? <Eye /> : <EyeOff />}
        </Button>
      </IconTip>
    </div>
  );
  void doc;
}

// ─── Inspector ───────────────────────────────────────────

function EffectsSection({ layer }: { layer: Layer }) {
  const t = useT();
  const updateLayer = useEditor((s) => s.updateLayer);
  const fx = layer.effects;
  const set = (patch: Partial<Effects>) => updateLayer(layer.id, { effects: { ...fx, ...patch } });

  return (
    <Section title={t('layers.effects')}>
      <div className="space-y-1.5">
        <EffectBlock title={t('layers.shadow')} enabled={!!fx.shadow} onToggle={(on) => set({ shadow: on ? DEFAULT_SHADOW : undefined })}>
          {fx.shadow && (
            <>
              <PropRow label={t('layers.color')}>
                <ColorInput label={t('layers.color')} value={fx.shadow.color} onChange={(color) => set({ shadow: { ...fx.shadow!, color } })} />
              </PropRow>
              <PropRow label={t('layers.opacity')}>
                <SliderInput label={t('layers.opacity')} min={0} max={1} step={0.01} display={(v) => v * 100} suffix="%" value={fx.shadow.opacity} onChange={(opacity) => set({ shadow: { ...fx.shadow!, opacity } })} />
              </PropRow>
              <PropRow label={t('layers.blur')}>
                <SliderInput label={t('layers.blur')} min={0} max={120} value={fx.shadow.blur} onChange={(blur) => set({ shadow: { ...fx.shadow!, blur } })} />
              </PropRow>
              <PropRow label={t('layers.offset')}>
                <NumberInput label="X" value={fx.shadow.dx} onChange={(dx) => set({ shadow: { ...fx.shadow!, dx } })} suffix="x" />
                <NumberInput label="Y" value={fx.shadow.dy} onChange={(dy) => set({ shadow: { ...fx.shadow!, dy } })} suffix="y" />
              </PropRow>
            </>
          )}
        </EffectBlock>

        <EffectBlock
          title={layer.kind === 'text' ? t('layers.outline') : t('layers.sticker')}
          enabled={!!fx.stroke}
          onToggle={(on) => set({ stroke: on ? DEFAULT_STROKE : undefined })}
        >
          {fx.stroke && (
            <>
              <PropRow label={t('layers.color')}>
                <ColorInput label={t('layers.color')} value={fx.stroke.color} onChange={(color) => set({ stroke: { ...fx.stroke!, color } })} />
              </PropRow>
              <PropRow label={t('layers.width')}>
                <SliderInput label={t('layers.width')} min={1} max={40} value={fx.stroke.width} onChange={(width) => set({ stroke: { ...fx.stroke!, width } })} />
              </PropRow>
            </>
          )}
        </EffectBlock>

        <EffectBlock title={t('layers.glow')} enabled={!!fx.glow} onToggle={(on) => set({ glow: on ? DEFAULT_GLOW : undefined })}>
          {fx.glow && (
            <>
              <PropRow label={t('layers.color')}>
                <ColorInput label={t('layers.color')} value={fx.glow.color} onChange={(color) => set({ glow: { ...fx.glow!, color } })} />
              </PropRow>
              <PropRow label={t('layers.opacity')}>
                <SliderInput label={t('layers.opacity')} min={0} max={1} step={0.01} display={(v) => v * 100} suffix="%" value={fx.glow.opacity} onChange={(opacity) => set({ glow: { ...fx.glow!, opacity } })} />
              </PropRow>
              <PropRow label={t('layers.blur')}>
                <SliderInput label={t('layers.blur')} min={0} max={120} value={fx.glow.blur} onChange={(blur) => set({ glow: { ...fx.glow!, blur } })} />
              </PropRow>
            </>
          )}
        </EffectBlock>
      </div>
    </Section>
  );
}

function TextSection({ layer }: { layer: TextLayer }) {
  const t = useT();
  const updateLayer = useEditor((s) => s.updateLayer);
  const set = (patch: Partial<TextLayer>) => updateLayer(layer.id, patch);
  const setLine = (i: number, patch: Partial<TextLine>) => set({ lines: layer.lines.map((l, j) => (j === i ? { ...l, ...patch } : l)) });
  const firstInput = useRef<HTMLInputElement>(null);
  const font = findFont(layer.fontFamily);
  const gradient = typeof layer.fill === 'object' ? layer.fill : null;
  const spacing = layer.lines[0]?.letterSpacing ?? 0;

  // The font menu previews each family in itself.
  useEffect(() => {
    ensureFonts(allCatalogFonts());
  }, []);

  // Double-click on a text in the canvas jumps here.
  useEffect(() => {
    const onEdit = (e: Event) => {
      if ((e as CustomEvent<string>).detail === layer.id) firstInput.current?.select();
    };
    window.addEventListener('nt:edit-text', onEdit);
    return () => window.removeEventListener('nt:edit-text', onEdit);
  }, [layer.id]);

  return (
    <Section title={t('layers.text')}>
      <div className="space-y-1.5">
        {layer.lines.map((line, i) => (
          <div key={i} className="flex items-center gap-1.5">
            <Input
              ref={i === 0 ? firstInput : undefined}
              value={line.text}
              onChange={(e) => setLine(i, { text: e.target.value })}
              className="h-8 flex-1 text-sm"
              aria-label={t('layers.lineN', { n: i + 1 })}
            />
            <NumberInput className="w-16 flex-none" label={t('layers.size')} value={line.fontSize} min={4} max={600} onChange={(fontSize) => setLine(i, { fontSize })} suffix="px" />
            <Button
              variant="ghost"
              size="icon-xs"
              disabled={layer.lines.length <= 1}
              onClick={() => set({ lines: layer.lines.filter((_, j) => j !== i) })}
              aria-label={t('layers.removeLine')}
            >
              <Minus />
            </Button>
          </div>
        ))}
        <Button
          variant="ghost"
          size="xs"
          onClick={() => {
            const last = layer.lines[layer.lines.length - 1];
            set({ lines: [...layer.lines, { ...last, text: t('layers.newLine'), dy: last.dy + last.fontSize * 1.05 }] });
          }}
        >
          <Plus /> {t('layers.addLine')}
        </Button>
      </div>

      <PropRow label={t('layers.font')}>
        <Select
          value={layer.fontFamily}
          onValueChange={(family) => {
            const spec = findFont(family);
            const weight = spec?.weights.reduce((b, w) => (Math.abs(w - layer.fontWeight) < Math.abs(b - layer.fontWeight) ? w : b), spec.weights[0]);
            set({ fontFamily: family, fontWeight: weight ?? layer.fontWeight });
          }}
        >
          <SelectTrigger size="sm" className="h-7 w-full text-xs">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {FONT_CATALOG.map((f) => (
              <SelectItem key={f.family} value={f.family} style={{ fontFamily: `"${f.family}"`, fontWeight: f.weights[f.weights.length - 1] }}>
                {f.family}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </PropRow>
      {font && font.weights.length > 1 && (
        <PropRow label={t('layers.weight')}>
          <Select value={String(layer.fontWeight)} onValueChange={(w) => set({ fontWeight: Number(w) })}>
            <SelectTrigger size="sm" className="h-7 w-full text-xs">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {font.weights.map((w) => (
                <SelectItem key={w} value={String(w)}>
                  {w}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </PropRow>
      )}
      <PropRow label={t('layers.style')}>
        <Toggle size="sm" variant="outline" className="h-7 px-2 text-xs italic" pressed={layer.italic} onPressedChange={(italic) => set({ italic })}>
          I
        </Toggle>
        <Toggle size="sm" variant="outline" className="h-7 px-2 text-xs" pressed={layer.uppercase} onPressedChange={(uppercase) => set({ uppercase })}>
          AA
        </Toggle>
      </PropRow>
      <PropRow label={t('layers.spacing')}>
        <SliderInput
          label={t('layers.spacing')}
          min={-20}
          max={40}
          step={0.5}
          value={spacing}
          onChange={(letterSpacing) => set({ lines: layer.lines.map((l) => ({ ...l, letterSpacing })) })}
        />
      </PropRow>
      <PropRow label={t('layers.fill')}>
        <Toggle
          size="sm"
          variant="outline"
          className="h-7 px-2 text-xs"
          pressed={!!gradient}
          onPressedChange={(on) =>
            set({ fill: on ? { gradient: [typeof layer.fill === 'string' ? layer.fill : '#ffffff', '#ffb800'], angle: 90 } : (gradient?.gradient[0] ?? '#ffffff') })
          }
        >
          {t('layers.gradient')}
        </Toggle>
      </PropRow>
      {gradient ? (
        <>
          <PropRow label={t('layers.from')}>
            <ColorInput label={t('layers.from')} value={gradient.gradient[0]} onChange={(c) => set({ fill: { ...gradient, gradient: [c, gradient.gradient[1]] } })} />
          </PropRow>
          <PropRow label={t('layers.to')}>
            <ColorInput label={t('layers.to')} value={gradient.gradient[1]} onChange={(c) => set({ fill: { ...gradient, gradient: [gradient.gradient[0], c] } })} />
          </PropRow>
          <PropRow label={t('layers.angle')}>
            <SliderInput label={t('layers.angle')} min={0} max={360} value={gradient.angle} suffix="°" onChange={(angle) => set({ fill: { ...gradient, angle } })} />
          </PropRow>
        </>
      ) : (
        <PropRow label={t('layers.color')}>
          <ColorInput label={t('layers.color')} value={layer.fill as string} onChange={(fill) => set({ fill })} />
        </PropRow>
      )}
    </Section>
  );
}

function LayoutSection({ layer }: { layer: Layer }) {
  const t = useT();
  const updateLayer = useEditor((s) => s.updateLayer);
  const set = (patch: Partial<Layer>) => updateLayer(layer.id, patch);
  return (
    <Section title={t('layers.layout')}>
      <PropRow label={t('layers.position')}>
        <NumberInput label="X" value={layer.x} onChange={(x) => set({ x })} suffix="x" />
        <NumberInput label="Y" value={layer.y} onChange={(y) => set({ y })} suffix="y" />
      </PropRow>
      <PropRow label={t('layers.scale')}>
        <NumberInput
          label={t('layers.scale')}
          value={layer.scaleX * 100}
          min={1}
          suffix="%"
          onChange={(v) => {
            const ratio = layer.scaleY / layer.scaleX;
            set({ scaleX: v / 100, scaleY: (v / 100) * ratio });
          }}
        />
        <NumberInput label={t('layers.rotation')} value={layer.rotation} suffix="°" onChange={(rotation) => set({ rotation })} />
      </PropRow>
      <PropRow label={t('layers.opacity')}>
        <SliderInput label={t('layers.opacity')} min={0} max={1} step={0.01} display={(v) => v * 100} suffix="%" value={layer.opacity} onChange={(opacity) => set({ opacity })} />
      </PropRow>
      <PropRow label={t('layers.blend')}>
        <Select value={layer.blend} onValueChange={(blend) => set({ blend: blend as BlendMode })}>
          <SelectTrigger size="sm" className="h-7 w-full text-xs">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {BLENDS.map((b) => (
              <SelectItem key={b} value={b}>
                {t(`layers.blends.${b}` as TKey)}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </PropRow>
    </Section>
  );
}

function Inspector({ layer, doc, gen }: { layer: Layer; doc: LayerDoc; gen: Generation }) {
  const t = useT();
  const { removeLayer, duplicateLayer, moveLayer } = useEditor();
  const index = doc.layers.findIndex((l) => l.id === layer.id);
  return (
    <div className="space-y-6">
      <div className="flex items-center gap-1">
        <span className="min-w-0 flex-1 truncate text-sm font-medium">{layer.name}</span>
        <IconTip label={t('layers.forward')}>
          <Button variant="ghost" size="icon-xs" disabled={index >= doc.layers.length - 1} onClick={() => moveLayer(layer.id, index + 1)}>
            <ArrowUp />
          </Button>
        </IconTip>
        <IconTip label={t('layers.backward')}>
          <Button variant="ghost" size="icon-xs" disabled={index <= 0} onClick={() => moveLayer(layer.id, index - 1)}>
            <ArrowDown />
          </Button>
        </IconTip>
        <IconTip label={`${t('layers.duplicate')} (⌘D)`}>
          <Button variant="ghost" size="icon-xs" onClick={() => duplicateLayer(layer.id)}>
            <Copy />
          </Button>
        </IconTip>
        <IconTip label={t('layers.delete')}>
          <Button variant="ghost" size="icon-xs" onClick={() => removeLayer(layer.id)}>
            <Trash2 />
          </Button>
        </IconTip>
      </div>
      {layer.kind === 'image' && <LayerAiInline layer={layer} gen={gen} />}
      {layer.kind === 'text' && <TextSection layer={layer} />}
      {layer.kind === 'text' && <LayerAiInline layer={layer} gen={gen} />}
      <EffectsSection layer={layer} />
      <LayoutSection layer={layer} />
      {layer.kind === 'image' && <ImageInfo layer={layer} />}
    </div>
  );
}

function ImageInfo({ layer }: { layer: ImageLayer }) {
  const t = useT();
  return (
    <p className="text-xs text-muted-foreground">
      {t(`layers.role.${layer.role}` as TKey)} · {Math.round(layer.width * layer.scaleX)}×{Math.round(layer.height * layer.scaleY)}
    </p>
  );
}

// ─── Panel ───────────────────────────────────────────────

export function LayersPanel() {
  const t = useT();
  const gen = useWorkspace(selectedGeneration);
  const editor = useEditor();
  const layer = useSelectedLayer();
  const busy = editor.rendering.includes(gen?.id ?? '');
  const doc = gen?.doc;
  if (!doc) return null;
  // Top of the stack first, like every layer panel.
  const ordered = doc.layers.map((l, i) => ({ l, i })).reverse();

  return (
    <div className="flex h-full flex-col">
      <div className="flex items-center gap-1 border-b px-3 py-1.5">
        <IconTip label={`${t('layers.undo')} (⌘Z)`}>
          <Button variant="ghost" size="icon-sm" disabled={!editor.canUndo()} onClick={editor.undo}>
            <Undo2 />
          </Button>
        </IconTip>
        <IconTip label={`${t('layers.redo')} (⇧⌘Z)`}>
          <Button variant="ghost" size="icon-sm" disabled={!editor.canRedo()} onClick={editor.redo}>
            <Redo2 />
          </Button>
        </IconTip>
        <span className="ml-1 text-xs text-muted-foreground">{busy ? t('layers.saving') : t('layers.saved')}</span>
        <IconTip label={t('layers.variantHint')}>
          <Button variant="ghost" size="xs" className="ml-auto" onClick={() => editor.duplicateAsVariant()}>
            <CopyPlus /> {t('layers.variant')}
          </Button>
        </IconTip>
      </div>
      <ScrollArea className="min-h-0 flex-1">
        <div className="space-y-6 p-4">
          <Section title={t('layers.title')}>
            <div className="space-y-0.5">
              {ordered.map(({ l, i }) => (
                <LayerRow key={l.id} layer={l} index={i} doc={doc} />
              ))}
            </div>
          </Section>
          {layer ? <Inspector layer={layer} doc={doc} gen={gen!} /> : <p className="text-xs text-muted-foreground">{t('layers.pickHint')}</p>}
        </div>
      </ScrollArea>
    </div>
  );
}
