import { useState } from 'react';
import { ArrowUp, ImagePlus, Languages, Layers, Loader2, Maximize2, Plus, Sparkles, Type, Wand2, X } from 'lucide-react';
import { Button } from '../ui/button';
import { Input } from '../ui/input';
import { Textarea } from '../ui/textarea';
import { Section } from '../Section';
import { useEditor, useSelectedLayer } from '../../stores/editor';
import { useWorkspace } from '../../stores/workspace';
import { useSettings } from '../../stores/settings';
import type { Generation } from '../../lib/types';
import type { ImageLayer, Layer, TextLayer } from '../../lib/layers/types';
import { useT, type TKey } from '../../i18n';

/**
 * AI tools of a layered thumbnail, in the Edit tab. With a layer selected,
 * instructions target that layer only; without, they edit the whole thumbnail
 * and the result comes back as layers.
 */

const BACKGROUND_EDITS = ['darker', 'blur', 'neon', 'studio', 'gradient'] as const;
const SUBJECT_EDITS = ['surprised', 'smile', 'pointing', 'lighting', 'outfit'] as const;
const ELEMENT_EDITS = ['bigger', 'glossy', 'red', 'glow'] as const;

/** Quick-edit keys and their i18n group for an image layer's role. */
function quickEdits(role: 'background' | 'subject' | 'element') {
  if (role === 'background') return { group: 'background', keys: BACKGROUND_EDITS };
  if (role === 'element') return { group: 'element', keys: ELEMENT_EDITS };
  return { group: 'subject', keys: SUBJECT_EDITS };
}
const ELEMENT_PRESETS = ['arrow', 'emoji', 'question', 'money', 'fire'] as const;

function Chip({ label, onClick, disabled }: { label: string; onClick: () => void; disabled?: boolean }) {
  return (
    <button
      type="button"
      disabled={disabled}
      onClick={onClick}
      className="rounded-full border px-2.5 py-1 text-left text-xs transition-colors hover:border-primary/50 hover:bg-accent disabled:opacity-50"
    >
      {label}
    </button>
  );
}

/** "Layer: Laptop ×" — shows what the instruction box will act on. */
export function LayerTargetBadge({ layer }: { layer: Layer }) {
  const t = useT();
  const selectLayer = useEditor((s) => s.selectLayer);
  return (
    <p className="flex items-center gap-1.5 rounded-md bg-primary/10 py-1 pr-1 pl-2 text-xs text-primary">
      <Layers className="size-3.5 shrink-0" />
      <span className="min-w-0 flex-1 truncate">{t('layers.ai.target', { name: layer.name })}</span>
      <Button variant="ghost" size="icon-xs" className="text-primary hover:text-primary" onClick={() => selectLayer(null)} aria-label={t('layers.ai.wholeImage')}>
        <X />
      </Button>
    </p>
  );
}

function TitleTools({ layer, busy, hint = true }: { layer: TextLayer; busy: boolean; hint?: boolean }) {
  const t = useT();
  const suggestTitles = useWorkspace((s) => s.suggestTitles);
  const updateLayer = useEditor((s) => s.updateLayer);
  const lang = useSettings((s) => s.lang);
  const [loading, setLoading] = useState<'ideas' | 'translate' | null>(null);
  const [proposals, setProposals] = useState<string[][]>([]);
  const other = lang === 'fr' ? 'en' : 'fr';

  const run = async (kind: 'ideas' | 'translate') => {
    setLoading(kind);
    const out = await suggestTitles(layer.id, kind === 'translate' ? { translateTo: other } : undefined);
    setLoading(null);
    if (out.value) setProposals(out.value);
  };

  const apply = (lines: string[]) =>
    updateLayer(layer.id, { lines: layer.lines.map((l, i) => ({ ...l, text: lines[i] ?? l.text })) });

  return (
    <Section title={t('layers.ai.titles')}>
      <div className="flex flex-wrap gap-1.5">
        <Button variant="outline" size="xs" disabled={busy || !!loading} onClick={() => run('ideas')}>
          {loading === 'ideas' ? <Loader2 className="animate-spin" /> : <Sparkles />} {t('layers.ai.suggest')}
        </Button>
        <Button variant="outline" size="xs" disabled={busy || !!loading} onClick={() => run('translate')}>
          {loading === 'translate' ? <Loader2 className="animate-spin" /> : <Languages />} {t(`layers.ai.translate_${other}` as TKey)}
        </Button>
      </div>
      {proposals.length > 0 && (
        <div className="space-y-1">
          {proposals.map((lines, i) => (
            <button
              key={i}
              type="button"
              onClick={() => apply(lines)}
              className="w-full rounded-md border px-2.5 py-1.5 text-left text-xs font-semibold transition-colors hover:border-primary/50 hover:bg-accent"
            >
              {lines.join(' / ')}
            </button>
          ))}
          <p className="text-[11px] text-muted-foreground">{t('layers.ai.applyHint')}</p>
        </div>
      )}
      {hint && <p className="text-xs text-muted-foreground">{t('layers.ai.textHint')}</p>}
    </Section>
  );
}

function AddElement({ busy }: { busy: boolean }) {
  const t = useT();
  const addElement = useWorkspace((s) => s.addElement);
  const [text, setText] = useState('');
  const submit = (value = text) => {
    if (!value.trim()) return;
    addElement(value.trim());
    setText('');
  };
  return (
    <Section title={<span className="flex items-center gap-1.5"><ImagePlus className="size-3.5" /> {t('layers.ai.addElement')}</span>}>
      <div className="flex gap-1.5">
        <Input
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              e.stopPropagation();
              submit();
            }
          }}
          placeholder={t('layers.ai.addPlaceholder')}
          className="h-8 text-sm"
          aria-label={t('layers.ai.addElement')}
        />
        <Button size="icon-sm" disabled={busy || !text.trim()} onClick={() => submit()} aria-label={t('layers.ai.addElement')}>
          <Plus />
        </Button>
      </div>
      <div className="flex flex-wrap gap-1.5">
        {ELEMENT_PRESETS.map((key) => {
          const label = t(`layers.ai.elements.${key}` as TKey);
          return <Chip key={key} label={label} disabled={busy} onClick={() => submit(label)} />;
        })}
      </div>
    </Section>
  );
}

/** Quick actions for the selected layer (or the whole layered image). */
export function LayerAiPanel({ gen, onEdit }: { gen: Generation; onEdit: (instruction: string) => void }) {
  const t = useT();
  const layer = useSelectedLayer();
  const { jobs, regenerateBackground, upscaleLayer } = useWorkspace();
  const busy = jobs.some((j) => j.status === 'running' && j.parentId === gen.id);

  if (layer?.kind === 'text') return <TitleTools layer={layer} busy={busy} />;

  const isBackground = layer?.kind === 'image' && layer.role === 'background';
  return (
    <div className="space-y-6">
      {layer?.kind === 'image' && (
        <Section title={t('iterate.quick')}>
          <div className="flex flex-wrap gap-1.5">
            {isBackground && (
              <Chip label={t('layers.ai.newBackground')} disabled={busy} onClick={() => regenerateBackground('')} />
            )}
            {quickEdits(layer.role).keys.map((key) => {
              const label = t(`layers.ai.${quickEdits(layer.role).group}.${key}` as TKey);
              return <Chip key={key} label={label} disabled={busy} onClick={() => onEdit(label)} />;
            })}
          </div>
          <Button variant="outline" size="xs" disabled={busy} onClick={() => upscaleLayer(layer.id)}>
            <Maximize2 /> {t('layers.ai.upscale')}
          </Button>
        </Section>
      )}
      {!layer && (
        <p className="flex items-start gap-1.5 text-xs text-muted-foreground">
          <Type className="mt-0.5 size-3.5 shrink-0" /> {t('layers.ai.pickLayer')}
        </p>
      )}
      <AddElement busy={busy} />
    </div>
  );
}

/**
 * Inline AI prompt for the selected layer, in the Layers tab: same routing as
 * the Edit tab (background → regenerate it, other image layer → edit only it),
 * so the layer can be changed without leaving the inspector.
 */
function ImageLayerPrompt({ layer, busy }: { layer: ImageLayer; busy: boolean }) {
  const t = useT();
  const { editLayer, regenerateBackground, upscaleLayer, maskMode, hasMask } = useWorkspace();
  const [instruction, setInstruction] = useState('');
  const isBackground = layer.role === 'background';
  const region = maskMode && hasMask;

  const submit = (text = instruction) => {
    if (!text.trim() || busy) return;
    if (isBackground && !region) regenerateBackground(text);
    else editLayer(layer.id, text);
    setInstruction('');
  };

  return (
    <Section title={<span className="flex items-center gap-1.5"><Wand2 className="size-3.5" /> {t('layers.ai.inlineTitle')}</span>}>
      <div className="relative">
        <Textarea
          value={instruction}
          onChange={(e) => setInstruction(e.target.value)}
          onKeyDown={(e) => {
            // Keep Delete/arrows/⌘Z for the text field, not the stage shortcuts.
            e.stopPropagation();
            if (e.key === 'Enter' && (e.metaKey || e.ctrlKey || !e.shiftKey)) {
              e.preventDefault();
              submit();
            }
          }}
          placeholder={
            region
              ? t('iterate.regionPlaceholder')
              : t(isBackground ? 'layers.ai.backgroundPlaceholder' : 'layers.ai.layerPlaceholder', { name: layer.name })
          }
          className="min-h-20 resize-none pr-11 text-sm"
          aria-label={t('layers.ai.inlineTitle')}
        />
        <Button
          size="icon-sm"
          className="absolute right-2 bottom-2 rounded-full"
          onClick={() => submit()}
          disabled={busy || !instruction.trim()}
          aria-label={t('iterate.send')}
        >
          {busy ? <Loader2 className="animate-spin" /> : <ArrowUp />}
        </Button>
      </div>
      <div className="flex flex-wrap gap-1.5">
        {isBackground && <Chip label={t('layers.ai.newBackground')} disabled={busy} onClick={() => regenerateBackground('')} />}
        {quickEdits(layer.role).keys.slice(0, 3).map((key) => {
          const label = t(`layers.ai.${quickEdits(layer.role).group}.${key}` as TKey);
          return <Chip key={key} label={label} disabled={busy} onClick={() => submit(label)} />;
        })}
        <Chip label={t('layers.ai.upscale')} disabled={busy} onClick={() => upscaleLayer(layer.id)} />
      </div>
      <p className="text-[11px] text-muted-foreground">{t('layers.ai.inlineHint')}</p>
    </Section>
  );
}

/** AI section of the layer inspector: a prompt for image layers, title tools for text. */
export function LayerAiInline({ layer, gen }: { layer: Layer; gen: Generation }) {
  const busy = useWorkspace((s) => s.jobs.some((j) => j.status === 'running' && j.parentId === gen.id));
  if (layer.kind === 'text') return <TitleTools layer={layer} busy={busy} hint={false} />;
  return <ImageLayerPrompt layer={layer} busy={busy} />;
}
