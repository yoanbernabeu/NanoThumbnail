import { FONT_CATALOG, findFont } from './fonts';
import type { LayerDoc } from './types';
import Montserrat700 from '@fontsource/montserrat/files/montserrat-latin-700-normal.woff2?url&no-inline';
import Montserrat700i from '@fontsource/montserrat/files/montserrat-latin-700-italic.woff2?url&no-inline';
import Montserrat800 from '@fontsource/montserrat/files/montserrat-latin-800-normal.woff2?url&no-inline';
import Montserrat800i from '@fontsource/montserrat/files/montserrat-latin-800-italic.woff2?url&no-inline';
import Montserrat900 from '@fontsource/montserrat/files/montserrat-latin-900-normal.woff2?url&no-inline';
import Montserrat900i from '@fontsource/montserrat/files/montserrat-latin-900-italic.woff2?url&no-inline';
import Poppins700 from '@fontsource/poppins/files/poppins-latin-700-normal.woff2?url&no-inline';
import Poppins700i from '@fontsource/poppins/files/poppins-latin-700-italic.woff2?url&no-inline';
import Poppins800 from '@fontsource/poppins/files/poppins-latin-800-normal.woff2?url&no-inline';
import Poppins800i from '@fontsource/poppins/files/poppins-latin-800-italic.woff2?url&no-inline';
import Poppins900 from '@fontsource/poppins/files/poppins-latin-900-normal.woff2?url&no-inline';
import Poppins900i from '@fontsource/poppins/files/poppins-latin-900-italic.woff2?url&no-inline';
import Inter700 from '@fontsource/inter/files/inter-latin-700-normal.woff2?url&no-inline';
import Inter700i from '@fontsource/inter/files/inter-latin-700-italic.woff2?url&no-inline';
import Inter900 from '@fontsource/inter/files/inter-latin-900-normal.woff2?url&no-inline';
import Inter900i from '@fontsource/inter/files/inter-latin-900-italic.woff2?url&no-inline';
import ArchivoBlack400 from '@fontsource/archivo-black/files/archivo-black-latin-400-normal.woff2?url&no-inline';
import Anton400 from '@fontsource/anton/files/anton-latin-400-normal.woff2?url&no-inline';
import BebasNeue400 from '@fontsource/bebas-neue/files/bebas-neue-latin-400-normal.woff2?url&no-inline';
import Oswald700 from '@fontsource/oswald/files/oswald-latin-700-normal.woff2?url&no-inline';
import Bangers400 from '@fontsource/bangers/files/bangers-latin-400-normal.woff2?url&no-inline';
import LuckiestGuy400 from '@fontsource/luckiest-guy/files/luckiest-guy-latin-400-normal.woff2?url&no-inline';
import PermanentMarker400 from '@fontsource/permanent-marker/files/permanent-marker-latin-400-normal.woff2?url&no-inline';

/**
 * Loads the bundled @fontsource faces on demand, through the FontFace API.
 *
 * Not through the packages' `latin-<w>.css`: `build.inlineStylesheets: 'always'`
 * makes Astro inline and delete every emitted stylesheet, including the chunks
 * of dynamically imported CSS, whose preloads then 404. The woff2 URLs below are
 * plain strings (the files are only fetched by `FontFace.load()`), `no-inline`
 * keeps them same-origin files for the CSP (`font-src 'self'`, no data: URLs).
 * Only the latin subset is shipped (it covers French accents).
 */

export interface FontRequest {
  family: string;
  weight: number;
  italic?: boolean;
}

/** `Family/weight[i]` → woff2 URL. */
const FILES: Record<string, string> = {
  'Montserrat/700': Montserrat700,
  'Montserrat/700i': Montserrat700i,
  'Montserrat/800': Montserrat800,
  'Montserrat/800i': Montserrat800i,
  'Montserrat/900': Montserrat900,
  'Montserrat/900i': Montserrat900i,
  'Poppins/700': Poppins700,
  'Poppins/700i': Poppins700i,
  'Poppins/800': Poppins800,
  'Poppins/800i': Poppins800i,
  'Poppins/900': Poppins900,
  'Poppins/900i': Poppins900i,
  'Inter/700': Inter700,
  'Inter/700i': Inter700i,
  'Inter/900': Inter900,
  'Inter/900i': Inter900i,
  'Archivo Black/400': ArchivoBlack400,
  'Anton/400': Anton400,
  'Bebas Neue/400': BebasNeue400,
  'Oswald/700': Oswald700,
  'Bangers/400': Bangers400,
  'Luckiest Guy/400': LuckiestGuy400,
  'Permanent Marker/400': PermanentMarker400,
};

/** Snap a request onto a face we actually ship (nearest catalog weight). */
export function resolveFace(req: FontRequest): { family: string; weight: number; italic: boolean } | undefined {
  const spec = findFont(req.family);
  if (!spec) return undefined;
  const weight = spec.weights.reduce((best, w) => (Math.abs(w - req.weight) < Math.abs(best - req.weight) ? w : best), spec.weights[0]);
  // Faces without an italic file get a synthesized oblique from the browser.
  const italic = !!req.italic && `${spec.family}/${weight}i` in FILES;
  return { family: spec.family, weight, italic };
}

const loaded = new Map<string, Promise<void>>();
const warned = new Set<string>();

function warnOnce(key: string, ...args: unknown[]) {
  if (warned.has(key)) return;
  warned.add(key);
  console.warn(...args);
}

function loadFace(req: FontRequest): Promise<void> {
  const face = resolveFace(req);
  if (!face) {
    warnOnce(req.family, `[fonts] "${req.family}" is not in the catalog, the browser fallback will be used.`);
    return Promise.resolve();
  }
  const key = `${face.family}/${face.weight}${face.italic ? 'i' : ''}`;
  let p = loaded.get(key);
  if (!p) {
    p = (async () => {
      try {
        if (typeof document === 'undefined' || !document.fonts) return;
        const font = new FontFace(face.family, `url(${FILES[key]}) format('woff2')`, {
          weight: String(face.weight),
          style: face.italic ? 'italic' : 'normal',
        });
        document.fonts.add(font);
        await font.load();
        // Also resolves once the face is usable by canvas text with the requested weight.
        await document.fonts.load(`${req.italic ? 'italic ' : ''}${req.weight} 100px "${face.family}"`);
      } catch (err) {
        loaded.delete(key); // allow a retry (e.g. offline the first time)
        warnOnce(key, `[fonts] failed to load ${key}`, err);
      }
    })();
    loaded.set(key, p);
  }
  return p;
}

/** Load every requested face. Idempotent and never throws. */
export async function ensureFonts(specs: FontRequest[]): Promise<void> {
  await Promise.all(specs.map(loadFace));
}

/** Faces used by the visible and hidden text layers of a document (deduplicated). */
export function fontsOf(doc: LayerDoc): Array<{ family: string; weight: number; italic?: boolean }> {
  const seen = new Map<string, FontRequest>();
  for (const layer of doc.layers) {
    if (layer.kind !== 'text') continue;
    const key = `${layer.fontFamily}/${layer.fontWeight}/${layer.italic ? 1 : 0}`;
    if (!seen.has(key)) seen.set(key, { family: layer.fontFamily, weight: layer.fontWeight, italic: layer.italic || undefined });
  }
  return [...seen.values()];
}

/** Every face of the catalog (font picker previews). */
export function allCatalogFonts(): FontRequest[] {
  return FONT_CATALOG.flatMap((f) => f.weights.map((weight) => ({ family: f.family, weight })));
}
