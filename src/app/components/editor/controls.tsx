import { useEffect, useState, type ReactNode } from 'react';
import { ChevronRight } from 'lucide-react';
import { Slider } from '../ui/slider';
import { Switch } from '../ui/switch';
import { cn } from '../../lib/utils';

/** Compact property controls for the layer inspector. */

export function PropRow({ label, children, className }: { label: ReactNode; children: ReactNode; className?: string }) {
  return (
    <div className={cn('flex min-h-8 items-center gap-3', className)}>
      <span className="w-20 shrink-0 text-xs text-muted-foreground">{label}</span>
      <div className="flex min-w-0 flex-1 items-center gap-2">{children}</div>
    </div>
  );
}

/** Number field that commits on blur/Enter, so typing "1" on the way to "120" doesn't jump the layer. */
export function NumberInput({
  value,
  onChange,
  step = 1,
  min,
  max,
  suffix,
  label,
  className,
}: {
  value: number;
  onChange: (v: number) => void;
  step?: number;
  min?: number;
  max?: number;
  suffix?: string;
  label: string;
  className?: string;
}) {
  const [draft, setDraft] = useState(format(value));
  useEffect(() => setDraft(format(value)), [value]);
  const commit = () => {
    const n = Number(draft.replace(',', '.'));
    if (!Number.isFinite(n)) return setDraft(format(value));
    const clamped = Math.min(max ?? Infinity, Math.max(min ?? -Infinity, n));
    if (clamped !== value) onChange(clamped);
    setDraft(format(clamped));
  };
  return (
    <label className={cn('flex h-7 min-w-0 flex-1 items-center rounded-md border bg-background px-2 text-xs focus-within:ring-2 focus-within:ring-ring/50', className)}>
      <input
        aria-label={label}
        inputMode="decimal"
        className="tabular w-full min-w-0 bg-transparent outline-none"
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === 'Enter') commit();
          if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
            e.preventDefault();
            const delta = (e.key === 'ArrowUp' ? 1 : -1) * step * (e.shiftKey ? 10 : 1);
            onChange(Math.min(max ?? Infinity, Math.max(min ?? -Infinity, round(value + delta))));
          }
        }}
      />
      {suffix && <span className="text-muted-foreground">{suffix}</span>}
    </label>
  );
}

function round(n: number): number {
  return Math.round(n * 100) / 100;
}
function format(n: number): string {
  return String(round(n));
}

export function SliderInput({
  value,
  onChange,
  min,
  max,
  step = 1,
  label,
  suffix,
  display = (v) => v,
}: {
  value: number;
  onChange: (v: number) => void;
  min: number;
  max: number;
  step?: number;
  label: string;
  suffix?: string;
  /** Map the stored value to the shown one (0..1 opacity shown as %). */
  display?: (v: number) => number;
}) {
  const scale = display(1) / 1 || 1;
  return (
    <>
      <Slider className="min-w-12 flex-1" min={min} max={max} step={step} value={[value]} onValueChange={([v]) => onChange(v)} aria-label={label} />
      <NumberInput
        className="w-16 flex-none"
        label={label}
        value={display(value)}
        onChange={(v) => onChange(v / scale)}
        min={display(min)}
        max={display(max)}
        step={step * scale}
        suffix={suffix}
      />
    </>
  );
}

export function ColorInput({ value, onChange, label }: { value: string; onChange: (v: string) => void; label: string }) {
  const [draft, setDraft] = useState(value);
  useEffect(() => setDraft(value), [value]);
  const commit = () => {
    const v = draft.trim();
    if (/^#?[0-9a-f]{6}$/i.test(v)) onChange(v.startsWith('#') ? v : `#${v}`);
    else setDraft(value);
  };
  return (
    <div className="flex h-7 min-w-0 flex-1 items-center gap-1.5 rounded-md border bg-background pr-2 pl-1 text-xs">
      <input
        type="color"
        aria-label={label}
        value={/^#[0-9a-f]{6}$/i.test(value) ? value : '#000000'}
        onChange={(e) => onChange(e.target.value)}
        className="size-5 shrink-0 cursor-pointer rounded border-0 bg-transparent p-0 [&::-webkit-color-swatch]:rounded-sm [&::-webkit-color-swatch]:border-0 [&::-webkit-color-swatch-wrapper]:p-0"
      />
      <input
        aria-label={label}
        className="tabular w-full min-w-0 bg-transparent uppercase outline-none"
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => e.key === 'Enter' && commit()}
      />
    </div>
  );
}

/** An effect with an on/off switch; its settings show only when enabled. */
export function EffectBlock({
  title,
  enabled,
  onToggle,
  children,
}: {
  title: string;
  enabled: boolean;
  onToggle: (on: boolean) => void;
  children: ReactNode;
}) {
  return (
    <div className="rounded-md border">
      <div className="flex h-9 items-center justify-between px-2.5">
        <span className="flex items-center gap-1 text-xs font-medium">
          <ChevronRight className={cn('size-3.5 text-muted-foreground transition-transform', enabled && 'rotate-90')} />
          {title}
        </span>
        <Switch checked={enabled} onCheckedChange={onToggle} aria-label={title} />
      </div>
      {enabled && <div className="space-y-1 border-t px-2.5 py-2">{children}</div>}
    </div>
  );
}
