import { generateJSON, type TextRequest } from './providers';
import { prepareReference } from './images';
import type { Score, ScoreCriterion } from './types';

type Auth = Pick<TextRequest, 'provider' | 'apiKey' | 'signal'>;
type Lang = 'en' | 'fr';

const LANG_NAME: Record<Lang, string> = { en: 'English', fr: 'French' };

/** Thumbnails are judged at the size they're actually seen, so no need for full resolution. */
const toVisionInput = (blob: Blob) => prepareReference(blob, 1024, 200_000);

const CRITERIA: ScoreCriterion['key'][] = ['legibility', 'contrast', 'focal', 'emotion', 'curiosity', 'mobile'];

const CRITIC_SYSTEM = `You are a senior YouTube packaging strategist who has reviewed thousands of thumbnails.
You judge thumbnails the way viewers meet them: a split second, at small size, among many others in a feed.
Be specific and actionable. Refer to concrete elements in the image. Never be generic or flattering.`;

export async function scoreThumbnail(
  auth: Auth,
  image: Blob,
  context: { videoTitle?: string; lang: Lang },
): Promise<Score> {
  const prompt = `Critique this YouTube thumbnail${context.videoTitle ? ` for a video titled "${context.videoTitle}"` : ''}.

Score each criterion from 0 to 10:
- legibility: is any text readable at 168×94 px? (no text at all is fine if the image reads instantly)
- contrast: subject/background separation, colour punch, does it stand out in a feed
- focal: one clear focal point, uncluttered
- emotion: clear, strong emotion or intrigue (faces, body language, stakes)
- curiosity: does it create a curiosity gap that complements${context.videoTitle ? ' (not repeats) the title' : ' the likely title'}
- mobile: still works at phone-feed size; nothing important in the bottom-right corner (duration badge)

Return JSON only:
{
  "overall": <0-100>,
  "criteria": [{"key": "<one of ${CRITERIA.join('|')}>", "score": <0-10>, "comment": "<one sentence>"}],
  "strengths": ["<max 3 short bullets>"],
  "improvements": ["<max 3 short bullets>"],
  "suggestedEdits": ["<max 3 imperative edit instructions an image-editing model can execute directly, e.g. 'Make the text twice as large and move it to the top-left'>"]
}
Write every comment, bullet and edit instruction in ${LANG_NAME[context.lang]}.`;

  const raw = await generateJSON<Omit<Score, 'createdAt'>>({
    ...auth,
    system: CRITIC_SYSTEM,
    prompt,
    images: [await toVisionInput(image)],
  });

  return {
    overall: clamp(Number(raw.overall) || 0, 0, 100),
    criteria: CRITERIA.map((key) => {
      const c = raw.criteria?.find((x) => x.key === key);
      return { key, score: clamp(Number(c?.score) || 0, 0, 10), comment: c?.comment ?? '' };
    }),
    strengths: (raw.strengths ?? []).slice(0, 3),
    improvements: (raw.improvements ?? []).slice(0, 3),
    suggestedEdits: (raw.suggestedEdits ?? []).slice(0, 3),
    createdAt: Date.now(),
  };
}

export interface Ranking {
  /** Indices into the submitted images, best first. */
  order: number[];
  reasons: string[];
  winnerWhy: string;
}

export async function rankThumbnails(
  auth: Auth,
  images: Blob[],
  context: { videoTitle?: string; lang: Lang },
): Promise<Ranking> {
  const prompt = `These ${images.length} images are alternative thumbnails for the same video${context.videoTitle ? ` titled "${context.videoTitle}"` : ''}, numbered 1 to ${images.length} in order.
Rank them by how likely a viewer scrolling a YouTube feed on a phone is to click, while still matching the title.
Return JSON only:
{"order": [<image numbers, best first>], "reasons": ["<one sentence per image, in the original order 1..${images.length}>"], "winnerWhy": "<two sentences on why the winner wins>"}
Write in ${LANG_NAME[context.lang]}.`;

  const raw = await generateJSON<Ranking>({
    ...auth,
    system: CRITIC_SYSTEM,
    prompt,
    images: await Promise.all(images.map(toVisionInput)),
  });
  const order = (raw.order ?? []).map((n) => Number(n) - 1).filter((i) => i >= 0 && i < images.length);
  for (let i = 0; i < images.length; i++) if (!order.includes(i)) order.push(i);
  return { order, reasons: raw.reasons ?? [], winnerWhy: raw.winnerWhy ?? '' };
}

export interface Concept {
  name: string;
  brief: string;
  overlayText: string;
  why: string;
  styleId?: string;
}

export async function suggestConcepts(
  auth: Auth,
  input: { videoTitle: string; idea: string; lang: Lang; styles: Array<{ id: string; name: string }> },
): Promise<Concept[]> {
  const prompt = `Video title: "${input.videoTitle || '(none yet)'}"
Creator's rough idea: "${input.idea || '(none)'}"

Propose 3 thumbnail concepts that take genuinely different angles (e.g. emotional reaction vs. result/transformation vs. mystery/object). For each:
- name: 2-4 words
- brief: a vivid scene description for an image model (subject, action, emotion, composition, background, lighting), 2-3 sentences, written in ${LANG_NAME[input.lang]}
- overlayText: 0-4 words to display on the thumbnail, in ${LANG_NAME[input.lang]}, complementing the title without repeating it; empty string if the image should speak alone
- why: one sentence in ${LANG_NAME[input.lang]} on why it would get clicks
- styleId: the best matching id from this list, or "" : ${input.styles.map((s) => `${s.id} (${s.name})`).join(', ')}

Return JSON only: {"concepts": [{"name": "", "brief": "", "overlayText": "", "why": "", "styleId": ""}]}`;

  const raw = await generateJSON<{ concepts: Concept[] }>({
    ...auth,
    system: 'You are a top YouTube thumbnail strategist. You think in terms of curiosity gaps, stakes and instantly readable visuals.',
    prompt,
  });
  return (raw.concepts ?? []).slice(0, 3);
}

export async function analyseChannelStyle(auth: Auth, thumbnails: Blob[]): Promise<string> {
  const raw = await generateJSON<{ profile: string }>({
    ...auth,
    system: 'You are an art director describing a YouTube channel’s visual identity so an image model can reproduce it.',
    prompt: `These are thumbnails from one YouTube channel. Describe the recurring visual identity in one dense paragraph (80-120 words), in English, covering: colour palette and grading, typography (weight, case, colour, stroke/shadow, placement), how people are framed and their typical expressions, backgrounds, graphic devices (arrows, circles, glows, outlines), overall energy. Describe the style only, not the specific subjects. Return JSON only: {"profile": "..."}`,
    images: await Promise.all(thumbnails.map(toVisionInput)),
  });
  return raw.profile ?? '';
}

/**
 * Coerce the model's proposals into `count` lists of exactly `lineCount` lines:
 * the text layer keeps one size per line, so the shape must not change.
 * Too many lines → the shortest adjacent pair is merged; too few → the longest
 * multi-word line is split, then padded with empty lines.
 */
export function normalizeTitleProposals(raw: unknown, lineCount: number, count: number): string[][] {
  const list = Array.isArray(raw) ? raw : (raw as { proposals?: unknown } | null)?.proposals;
  if (!Array.isArray(list)) return [];
  const want = Math.max(1, lineCount);
  const out: string[][] = [];
  const seen = new Set<string>();
  for (const item of list) {
    const lines = (Array.isArray(item) ? item : typeof item === 'string' ? item.split('\n') : [])
      .filter((l): l is string | number => typeof l === 'string' || typeof l === 'number')
      .map((l) => String(l).replace(/\s+/g, ' ').trim())
      .filter(Boolean);
    if (!lines.length) continue;
    const fitted = fitLines(lines, want);
    const key = fitted.join('\n').toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(fitted);
    if (out.length >= count) break;
  }
  return out;
}

function fitLines(input: string[], want: number): string[] {
  const lines = [...input];
  while (lines.length > want) {
    let best = 0;
    for (let i = 1; i < lines.length - 1; i++) {
      if (lines[i].length + lines[i + 1].length < lines[best].length + lines[best + 1].length) best = i;
    }
    lines.splice(best, 2, `${lines[best]} ${lines[best + 1]}`);
  }
  while (lines.length < want) {
    let longest = -1;
    for (let i = 0; i < lines.length; i++) {
      if (lines[i].includes(' ') && (longest < 0 || lines[i].length > lines[longest].length)) longest = i;
    }
    if (longest < 0) break;
    const words = lines[longest].split(' ');
    // Split where the two halves are closest in length.
    let cut = 1;
    for (let k = 1; k < words.length; k++) {
      const diff = (w: number) => Math.abs(words.slice(0, w).join(' ').length - words.slice(w).join(' ').length);
      if (diff(k) < diff(cut)) cut = k;
    }
    lines.splice(longest, 1, words.slice(0, cut).join(' '), words.slice(cut).join(' '));
  }
  while (lines.length < want) lines.push('');
  return lines;
}

/**
 * Alternative wordings for a thumbnail's text layer, line by line (same line count
 * as `lines`). With `translateTo`, a single proposal: the faithful translation.
 */
export async function suggestTitleLines(
  auth: Auth,
  input: { lines: string[]; videoTitle?: string; lang: Lang; translateTo?: Lang; image?: Blob; count?: number },
): Promise<string[][]> {
  const lines = input.lines.map((l) => l.trim());
  const n = Math.max(1, lines.length);
  const count = input.translateTo ? 1 : Math.max(1, input.count ?? 4);
  const current = lines.map((l, i) => `${i + 1}. "${l}"`).join('\n');
  const title = input.videoTitle?.trim();

  const task = input.translateTo
    ? `Translate this thumbnail text into ${LANG_NAME[input.translateTo]}. Keep the meaning, the punch and the tone of a YouTube thumbnail — an idiomatic equivalent beats a literal one — and keep the letter case as in the original (all caps stays all caps). Keep exactly ${n} line${n > 1 ? 's' : ''}, line by line, each about as long as the original line.`
    : `Propose ${count} alternative wordings for this thumbnail text, in ${LANG_NAME[input.lang]}. Each must be short and punchy — readable in a split second at phone-feed size, typically 1–4 words per line — and take a different angle (number, stakes, emotion, curiosity gap…).${title ? ' It complements the video title and never repeats its words.' : ''} Keep exactly ${n} line${n > 1 ? 's' : ''} per proposal, each about as long as the matching current line, since each line has its own font size. Keep the letter case style of the current text.`;

  const prompt = `${title ? `Video title: "${title}"\n` : ''}Current thumbnail text, ${n} line${n > 1 ? 's' : ''}:
${current}
${input.image ? 'The attached image is the current thumbnail.\n' : ''}
${task}

Return JSON only: {"proposals": [[${Array.from({ length: n }, (_, i) => `"<line ${i + 1}>"`).join(', ')}]]}`;

  const raw = await generateJSON<unknown>({
    ...auth,
    system: 'You are a top YouTube packaging copywriter. You write thumbnail text that adds intrigue to the title instead of repeating it.',
    prompt,
    images: input.image ? [await toVisionInput(input.image)] : undefined,
  });
  const proposals = normalizeTitleProposals(raw, n, count);
  if (!proposals.length) throw new Error('The model returned no usable text.');
  return proposals;
}

function clamp(n: number, min: number, max: number) {
  return Math.max(min, Math.min(max, n));
}
