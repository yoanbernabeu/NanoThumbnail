import type { AspectRatio, BrandKit } from './types';
import { FONT_CATALOG } from './layers/fonts';

/**
 * Prompt construction for Nano Banana Pro / Nano Banana 2.
 *
 * Follows Google's prompting guidance for these models:
 * - natural-language brief, not keyword lists ("tag soup");
 * - state the intent (it's a YouTube thumbnail) and the format in the text;
 * - declare the role of every attached image ("Image 2 is the art-style reference");
 * - lock identity explicitly ("keep facial features exactly the same as…");
 * - phrase constraints positively rather than as lists of negatives;
 * - edits: "change only X, keep everything else exactly the same".
 * Nano Banana 3 layered output (SVG) adds structure rules on top of the same brief.
 * Sources: ai.google.dev/gemini-api/docs/image-generation,
 * cloud.google.com/blog/…/ultimate-prompting-guide-for-nano-banana
 */

export type ImageRole =
  | { kind: 'persona'; name: string; description?: string; expression?: string }
  | { kind: 'style' }
  | { kind: 'logo' }
  | { kind: 'reference'; label?: string };

/**
 * - `render`: the model draws `overlayText` in the image.
 * - `space`: the model leaves clean negative space for a headline added later
 *   (in Canva, Photoshop…). Text from the model is the least reliable part of
 *   the image, so many creators prefer this.
 */
export type TextMode = 'render' | 'space';

export interface BriefInput {
  brief: string;
  /** Text for the thumbnail. Empty = purely visual thumbnail. */
  overlayText: string;
  textMode: TextMode;
  videoTitle?: string;
  aspectRatio: AspectRatio;
  /** Art-direction fragment from a style preset. */
  style?: string;
  roles: ImageRole[];
  brand?: Pick<BrandKit, 'enabled' | 'channelName' | 'colors' | 'fontStyle' | 'notes' | 'styleProfile'>;
}

const FORMAT_HINT: Record<AspectRatio, string> = {
  '16:9': 'a 16:9 YouTube video thumbnail',
  '9:16': 'a 9:16 vertical YouTube Shorts cover',
  '4:3': 'a 4:3 video thumbnail',
  '1:1': 'a square 1:1 video thumbnail',
  '21:9': 'an ultra-wide 21:9 banner',
};

/** Quote text for the model: straight double quotes, inner quotes neutralised. */
export function quote(text: string): string {
  return `"${text.replace(/["“”]/g, "'").trim()}"`;
}

function imageLabel(from: number, to: number): string {
  return from === to ? `Image ${from}` : `Images ${from}–${to}`;
}

/** "Image 1–3: photos of Alex…" — consecutive photos of the same person are grouped. */
export function describeImages(roles: ImageRole[], offset = 0): string[] {
  if (roles.length === 0) return [];
  const lines: string[] = [];

  let i = 0;
  while (i < roles.length) {
    const role = roles[i];
    let j = i;
    while (j + 1 < roles.length && role.kind === 'persona') {
      const next = roles[j + 1];
      if (next.kind !== 'persona' || next.name !== role.name) break;
      j++;
    }
    const label = imageLabel(offset + i + 1, offset + j + 1);
    switch (role.kind) {
      case 'persona': {
        const expressions = roles
          .slice(i, j + 1)
          .map((r) => (r.kind === 'persona' ? r.expression : undefined))
          .filter(Boolean);
        lines.push(
          `- ${label}: photos of ${role.name}${role.description ? ` (${role.description})` : ''}. ` +
            `Keep ${role.name}'s facial features exactly the same as in these photos — face shape, eyes, nose, skin tone, hair.` +
            (expressions.length ? ` They also show ${role.name}'s typical expressions: ${expressions.join(', ')}.` : ''),
        );
        break;
      }
      case 'style':
        lines.push(`- ${label}: one of the channel's existing thumbnails. Use it for the art style only — colour grading, typography treatment, graphic devices, energy — with a new subject and new text.`);
        break;
      case 'logo':
        lines.push(`- ${label}: the channel logo. Reproduce it faithfully and small, only where it fits naturally.`);
        break;
      case 'reference':
        lines.push(`- ${label}: reference image${role.label ? ` (${role.label})` : ''}, to use as the brief describes.`);
        break;
    }
    i = j + 1;
  }
  return lines;
}

function textSection(overlayText: string, textMode: TextMode, aspectRatio: AspectRatio): string {
  const text = overlayText.trim();
  if (!text) {
    return 'Text: a purely visual thumbnail — the image tells the story on its own, with clean surfaces free of lettering, captions and watermarks.';
  }
  if (textMode === 'space') {
    const side = aspectRatio === '9:16' ? 'upper third' : 'left or right third (whichever the composition favours)';
    return `Text: leave clean, uncluttered negative space in the ${side} for a short headline that will be added afterwards. The image itself stays free of lettering.`;
  }
  return (
    `Text: render the exact text ${quote(text)}, spelled exactly as written including accents and punctuation. ` +
    `Typeset it huge in a heavy, bold sans-serif with a thick dark outline or drop shadow so it reads instantly on a phone, on at most two lines. ` +
    `Place it in the upper part or to one side, clear of the bottom-right corner where YouTube shows the video duration.`
  );
}

/** The brief, section by section: shared by the flat and the layered prompts. */
function generationSections(input: BriefInput): string[] {
  const { brief, overlayText, textMode, videoTitle, aspectRatio, style, roles, brand } = input;
  const sections: string[] = [];

  sections.push(
    `Generate ${FORMAT_HINT[aspectRatio]}.` +
      (videoTitle?.trim()
        ? ` It will sit next to the video title ${quote(videoTitle)} in the YouTube feed, so it should add intrigue to the title rather than repeat it.`
        : ''),
  );

  sections.push(`Scene: ${brief.trim()}`);

  if (style?.trim()) sections.push(`Art direction: ${style.trim()}`);

  sections.push(textSection(overlayText, textMode, aspectRatio));

  const imageLines = describeImages(roles);
  if (imageLines.length) sections.push(['Attached images, in order:', ...imageLines].join('\n'));

  if (brand?.enabled) {
    const lines: string[] = [];
    if (brand.styleProfile.trim()) lines.push(`Channel visual identity: ${brand.styleProfile.trim()}`);
    if (brand.colors.length) lines.push(`Brand colours: ${brand.colors.join(', ')} — use them as the dominant accent colours.`);
    if (brand.fontStyle.trim()) lines.push(`Typography: ${brand.fontStyle.trim()}.`);
    if (brand.notes.trim()) lines.push(brand.notes.trim());
    if (lines.length) sections.push(lines.join('\n'));
  }

  sections.push(
    'Make it work as a thumbnail: one clear focal point that reads in a split second at phone-feed size, ' +
      'strong separation between subject and a simple background, high contrast and punchy colour, ' +
      'faces with a clear, readable emotion, and the key subject within the central 80% of the frame.',
  );

  return sections;
}

export function buildGenerationPrompt(input: BriefInput): string {
  return generationSections(input).join('\n\n');
}

/** "Montserrat (700, 800, 900), Anton (400)…" — the only families text layers may use. */
function fontList(): string {
  return FONT_CATALOG.map((f) => `${f.family} (${f.weights.join(', ')})`).join(', ');
}

function layeredTextRules(): string {
  return (
    'Text layers: typeset every headline as real SVG <text> elements, never baked into a raster image — one <text> element per line. ' +
    `Use only these font families, with one of the listed weights: ${fontList()}. ` +
    'Give text solid hex fills (e.g. #FFD400). Outlines go in stroke with paint-order="stroke", drop shadows and glows in SVG filters applied to the text group.'
  );
}

const LAYER_STRUCTURE =
  'Layer structure: put the background on its own plate (id "layer-background") that extends cleanly behind every subject. ' +
  'Give each subject or graphic element its own named group with a readable id, such as "layer-host", "layer-laptop" or "layer-arrow". ' +
  'Draw drop shadows, outlines and glows on subjects as SVG filters or strokes on their group rather than painting them into the pixels, so each layer can be moved on its own.';

/**
 * Prompt for a layered (SVG) thumbnail from Nano Banana 3: the same brief as
 * `buildGenerationPrompt`, with the text always rendered as editable `<text>`
 * (text mode ignored) and layering rules appended.
 */
export function buildLayeredGenerationPrompt(input: BriefInput): string {
  const hasText = !!input.overlayText.trim();
  const sections = generationSections({ ...input, textMode: 'render' });
  sections.push(LAYER_STRUCTURE);
  sections.push(
    hasText
      ? `${layeredTextRules()} Keep the bottom-right corner clear, where YouTube shows the video duration.`
      : 'Text layers: none — the layered file contains no <text> elements. Keep the bottom-right corner clear, where YouTube shows the video duration.',
  );
  return sections.join('\n\n');
}

const DECOMPOSE_LAYERS =
  'Layer structure: reconstruct the background as its own plate (id "layer-background"), filling in naturally what was hidden behind the subjects and text. ' +
  'Cut out each subject or graphic element into its own named group with a readable id, such as "layer-host", "layer-laptop" or "layer-arrow". ' +
  'Turn drop shadows, outlines and glows into SVG filters or strokes on their group rather than leaving them painted into the pixels.';

function decomposeTextRules(): string {
  return (
    'Text layers: recreate any lettering as real SVG <text> elements at the same position, size, angle and colour, spelled exactly as in the image including accents — one <text> element per line, never baked into a raster image. ' +
    `Use the closest match among only these font families, with one of the listed weights: ${fontList()}. ` +
    'Give text solid hex fills; outlines go in stroke with paint-order="stroke", shadows and glows in SVG filters.'
  );
}

/** Prompt to split an existing thumbnail (image 1) into editable layers with Nano Banana 3. */
export function buildLayeredDecomposePrompt(): string {
  return [
    'Convert image 1, an existing YouTube thumbnail, into a layered SVG that reproduces it exactly: same composition, framing, colours and pixel positions of every element. Do not redesign, restyle or re-crop anything.',
    DECOMPOSE_LAYERS,
    `${decomposeTextRules()} If the image has no text, add no <text> elements.`,
  ].join('\n\n');
}

/** Whole-thumbnail edit that comes back as layers: the edit, then the decompose rules. */
export function buildLayeredEditPrompt(instruction: string, extraRoles: ImageRole[] = []): string {
  return [
    `Using image 1 (the current thumbnail), ${lowerFirst(instruction.trim())}`,
    'Change only what this instruction asks for. Keep everything else exactly the same, preserving the original composition, framing, people and their facial features, text, colours, lighting and aspect ratio.',
    'Output the edited thumbnail as a layered SVG.',
    DECOMPOSE_LAYERS,
    `${decomposeTextRules()} Text added by the instruction follows the same rules.`,
    ...peopleSection(extraRoles, 1),
  ].join('\n\n');
}

// ─── Per-layer AI (layered editor) ───────────────────────

/** "Image 3: photos of Alex…" lines for persona photos sent after the fixed images. */
function peopleSection(roles: ImageRole[], offset: number): string[] {
  return roles.length ? [['Other attached images:', ...describeImages(roles, offset)].join('\n')] : [];
}

const CUTOUT_OUTPUT =
  'Return only this element on a fully transparent background, with the same canvas framing as image 2: same position and same scale within the frame. ' +
  'Leave out everything else from the thumbnail — no background, no other people or objects, no text.';

/** Edit one image layer: image 1 = whole thumbnail (context), image 2 = the layer alone on transparency. */
export function buildLayerEditPrompt(layerName: string, instruction: string, peopleRoles: ImageRole[] = []): string {
  return [
    `Image 1 is a YouTube thumbnail, for context only. Image 2 is one element of it, ${quote(layerName)}, isolated on a transparent background at its exact place in the frame.`,
    `Apply this change to that element only: ${instruction.trim()}`,
    CUTOUT_OUTPUT,
    'Keep everything about the element that the instruction does not mention exactly the same — shape, colours, lighting, and for people their identity and facial features.',
    ...peopleSection(peopleRoles, 2),
  ].join('\n\n');
}

/** Same, limited to a painted area: image 1 = thumbnail with the magenta mark, image 2 = the layer alone. */
export function buildLayerRegionEditPrompt(layerName: string, instruction: string, peopleRoles: ImageRole[] = []): string {
  return [
    `Image 1 is a YouTube thumbnail with a translucent magenta overlay that only marks WHERE to edit — it is a location guide, not part of the design. Image 2 is one element of that thumbnail, ${quote(layerName)}, isolated on a transparent background at its exact place in the frame.`,
    `Edit image 2 only inside the area marked in image 1: ${instruction.trim()}`,
    `${CUTOUT_OUTPUT} Do not use magenta or pink unless the instruction asks for it.`,
    'Keep the element exactly the same outside the marked area, and keep people\'s identity and facial features.',
    ...peopleSection(peopleRoles, 2),
  ].join('\n\n');
}

/** New background plate: image 1 = whole thumbnail, image 2 = current background alone (when there is one). */
export function buildBackgroundPrompt(instruction: string, foregroundNames: string[] = [], hasPlate = true): string {
  const change = instruction.trim() || 'refresh it in the same spirit — same setting, mood and colour palette, with fresh details';
  const names = foregroundNames.map((n) => n.trim()).filter(Boolean);
  return [
    hasPlate
      ? 'Image 1 is a YouTube thumbnail, for context. Image 2 is its background plate alone, without the foreground.'
      : 'Image 1 is a YouTube thumbnail, for context.',
    `Produce a new background plate for this thumbnail: ${change}`,
    'Output only the background, filling the whole frame, ' +
      (names.length ? `strictly without the foreground subjects and elements (${names.map(quote).join(', ')}) ` : 'strictly without any foreground subject ') +
      'and without any text, lettering or logo.',
    'Keep the same lighting direction and perspective so the subjects still sit naturally in front of it, and fill the areas where they stand with plausible, continuous background.',
  ].join('\n\n');
}

/** A new element to add to a thumbnail: image 1 = the thumbnail, as a style reference. */
export function buildElementPrompt(description: string): string {
  return [
    `Generate a single isolated element for a YouTube thumbnail: ${description.trim()}`,
    'Image 1 is the thumbnail it will be added to. Use it as a style reference only — match its art style, lighting and colour grading — and do not copy its content.',
    'Centre the element on a fully transparent background with an even transparent margin around it. No text unless the description asks for it, and no drop shadow painted in: the shadow is added afterwards.',
  ].join('\n\n');
}

export function buildEditPrompt(instruction: string, extraRoles: ImageRole[] = []): string {
  const lines = [
    `Using image 1 (the current thumbnail), ${lowerFirst(instruction.trim())}`,
    'Change only what this instruction asks for. Keep everything else in the image exactly the same, preserving the original composition, framing, people and their facial features, text, colours, lighting and aspect ratio.',
  ];
  if (extraRoles.length) {
    lines.push(['Other attached images:', ...describeImages(extraRoles, 1)].join('\n'));
  }
  return lines.join('\n\n');
}

export function buildRegionEditPrompt(instruction: string): string {
  return [
    'Edit image 1 (the thumbnail). Image 2 is the same thumbnail with a translucent magenta overlay that only marks WHERE to edit — it is a location guide, not part of the design.',
    `In image 1, within the area marked in image 2: ${instruction.trim()}`,
    'Match the surrounding style exactly (same typography, colours, stroke, shadow and lighting). Do not use magenta or pink anywhere unless the instruction asks for it. Keep everything outside the marked area exactly the same, preserving the original composition and aspect ratio.',
  ].join('\n\n');
}

function lowerFirst(s: string): string {
  return s ? s[0].toLowerCase() + s.slice(1) : s;
}
