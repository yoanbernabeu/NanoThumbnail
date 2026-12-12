/**
 * Fonts available to text layers. Bundled locally through @fontsource (latin
 * subset, which covers French accents): the CSP stays `font-src 'self'`, the
 * editor works offline and exports render exactly what the editor shows.
 *
 * The layered prompt asks Nano Banana 3 to pick from this list; any other family
 * found in an imported SVG is mapped to the closest one by `matchFont`.
 */

export type FontCategory = 'geometric' | 'condensed' | 'heavy' | 'comic' | 'handwritten' | 'neutral';

export interface FontSpec {
  family: string;
  weights: number[];
  category: FontCategory;
}

export const FONT_CATALOG: FontSpec[] = [
  { family: 'Montserrat', weights: [700, 800, 900], category: 'geometric' },
  { family: 'Poppins', weights: [700, 800, 900], category: 'geometric' },
  { family: 'Inter', weights: [700, 900], category: 'neutral' },
  { family: 'Archivo Black', weights: [400], category: 'heavy' },
  { family: 'Anton', weights: [400], category: 'condensed' },
  { family: 'Bebas Neue', weights: [400], category: 'condensed' },
  { family: 'Oswald', weights: [700], category: 'condensed' },
  { family: 'Bangers', weights: [400], category: 'comic' },
  { family: 'Luckiest Guy', weights: [400], category: 'comic' },
  { family: 'Permanent Marker', weights: [400], category: 'handwritten' },
];

export const DEFAULT_FONT = { family: 'Montserrat', weight: 900 };

/** Well-known families the model may name, mapped onto the catalog. */
const ALIASES: Record<string, string> = {
  'league gothic': 'Anton',
  impact: 'Anton',
  'roboto condensed': 'Oswald',
  'barlow condensed': 'Oswald',
  'fjalla one': 'Oswald',
  'teko': 'Bebas Neue',
  'black ops one': 'Archivo Black',
  'archivo': 'Archivo Black',
  'rubik': 'Poppins',
  'roboto': 'Inter',
  'helvetica': 'Inter',
  'arial': 'Inter',
  'sans-serif': 'Montserrat',
  'komika axis': 'Bangers',
  'comic sans ms': 'Bangers',
  'lilita one': 'Luckiest Guy',
  'titan one': 'Luckiest Guy',
  'marker felt': 'Permanent Marker',
  'rock salt': 'Permanent Marker',
};

function clean(family: string): string {
  return family.trim().replace(/^["']|["']$/g, '').toLowerCase();
}

function nearestWeight(spec: FontSpec, weight: number): number {
  return spec.weights.reduce((best, w) => (Math.abs(w - weight) < Math.abs(best - weight) ? w : best), spec.weights[0]);
}

/** Map a CSS font-family list (e.g. `"Montserrat", sans-serif`) + weight onto the catalog. */
export function matchFont(familyList: string | undefined, weight = 900): { family: string; weight: number } {
  const candidates = (familyList ?? '').split(',').map(clean).filter(Boolean);
  for (const name of candidates) {
    const spec = FONT_CATALOG.find((f) => f.family.toLowerCase() === name) ?? FONT_CATALOG.find((f) => f.family === ALIASES[name]);
    if (spec) return { family: spec.family, weight: nearestWeight(spec, weight) };
  }
  const fallback = FONT_CATALOG.find((f) => f.family === DEFAULT_FONT.family)!;
  return { family: fallback.family, weight: nearestWeight(fallback, weight) };
}

export function findFont(family: string): FontSpec | undefined {
  return FONT_CATALOG.find((f) => f.family === family);
}

/** CSS `font` shorthand for canvas. */
export function cssFont(family: string, weight: number, size: number, italic = false): string {
  return `${italic ? 'italic ' : ''}${weight} ${size}px "${family}"`;
}
