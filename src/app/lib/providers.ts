import type { GenerationParams, ModelId, Provider } from './types';
import { dataUrlToBlob, fetchBlob } from './images';

/**
 * Provider layer. Replicate has no browser CORS support, so its calls go through
 * our own Netlify function; Gemini and OpenRouter support CORS and are called directly.
 */

export const PROXY_URL = '/.netlify/functions/replicate-proxy?url=';

// Nano Banana 3 is only on the Gemini API for now: the other maps are partial and
// `imageModel` fails early when a model isn't offered by the chosen provider.
const REPLICATE_IMAGE_MODELS: Partial<Record<ModelId, string>> = {
  'nano-banana-pro': 'google/nano-banana-pro',
  'nano-banana-2': 'google/nano-banana-2',
};
const REPLICATE_TEXT_MODEL = 'google/gemini-3-flash';

const GEMINI_IMAGE_MODELS: Record<ModelId, string> = {
  'nano-banana-pro': 'gemini-3-pro-image',
  'nano-banana-2': 'gemini-3.1-flash-image',
  'nano-banana-3': 'gemini-nano-banana-3',
};
const GEMINI_TEXT_MODEL = 'gemini-3.6-flash';
const GEMINI_BASE = 'https://generativelanguage.googleapis.com/v1beta/models';

const OPENROUTER_IMAGE_MODELS: Partial<Record<ModelId, string>> = {
  'nano-banana-pro': 'google/gemini-3-pro-image',
  'nano-banana-2': 'google/gemini-3.1-flash-image',
};
const OPENROUTER_TEXT_MODEL = 'google/gemini-3.6-flash';
const OPENROUTER_URL = 'https://openrouter.ai/api/v1/chat/completions';

/** Hard ceiling for one generation. Nano Banana Pro at 4K can take a couple of minutes. */
const GENERATION_TIMEOUT_MS = 5 * 60_000;

export class ProviderError extends Error {
  constructor(
    message: string,
    public status: number,
    public details: unknown,
    public provider: Provider,
  ) {
    super(message);
    this.name = 'ProviderError';
  }
}

export function isAbort(error: unknown): boolean {
  return error instanceof DOMException && error.name === 'AbortError';
}

export interface ImageRequest {
  prompt: string;
  /** Data URLs, already downscaled. */
  images: string[];
  params: GenerationParams;
  /** Transparent background (RGBA PNG). Gemini + Nano Banana 3 only. */
  background?: 'transparent';
  apiKey: string;
  signal?: AbortSignal;
  onProgress?: (elapsedMs: number) => void;
}

export interface TextRequest {
  provider: Provider;
  apiKey: string;
  prompt: string;
  system?: string;
  images?: string[];
  json?: boolean;
  signal?: AbortSignal;
}

export interface UpscaleRequest {
  /** Data URL of the image to upscale. */
  image: string;
  size: '2K' | '4K';
  apiKey: string;
  signal?: AbortSignal;
  onProgress?: (elapsedMs: number) => void;
}

// ─── Shared helpers ──────────────────────────────────────

function imageModel(map: Partial<Record<ModelId, string>>, model: ModelId, provider: Provider): string {
  const id = map[model];
  if (!id) throw new ProviderError(`${model} is not available with ${provider}. Use the Gemini API or pick another model.`, 400, { model }, provider);
  return id;
}

/** Report elapsed time every 500 ms while `run` is pending. */
async function withProgress<T>(onProgress: ((elapsedMs: number) => void) | undefined, run: () => Promise<T>): Promise<T> {
  const started = Date.now();
  const tick = onProgress ? setInterval(() => onProgress(Date.now() - started), 500) : undefined;
  try {
    return await run();
  } finally {
    clearInterval(tick);
  }
}

function withTimeout(signal: AbortSignal | undefined, ms: number): AbortSignal {
  const timeout = AbortSignal.timeout(ms);
  return signal ? AbortSignal.any([signal, timeout]) : timeout;
}

async function readError(res: Response, provider: Provider): Promise<ProviderError> {
  const text = await res.text();
  let details: unknown;
  try {
    details = JSON.parse(text);
  } catch {
    details = { raw: text };
  }
  const d = details as { detail?: string; error?: { message?: string } | string; title?: string };
  const message =
    (typeof d.error === 'object' ? d.error?.message : d.error) || d.detail || d.title || `HTTP ${res.status}`;
  return new ProviderError(message, res.status, details, provider);
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const t = setTimeout(resolve, ms);
    signal?.addEventListener(
      'abort',
      () => {
        clearTimeout(t);
        reject(signal.reason ?? new DOMException('Aborted', 'AbortError'));
      },
      { once: true },
    );
  });
}

// ─── Replicate ───────────────────────────────────────────

interface Prediction {
  id: string;
  status: 'starting' | 'processing' | 'succeeded' | 'failed' | 'canceled';
  output?: string | string[] | null;
  error?: string | null;
  urls: { get: string; cancel: string };
}

function proxied(url: string): string {
  return `${PROXY_URL}${encodeURIComponent(url)}`;
}

async function replicateRun(
  model: string,
  input: Record<string, unknown>,
  apiKey: string,
  signal: AbortSignal,
  onProgress?: (elapsedMs: number) => void,
): Promise<Prediction> {
  const started = Date.now();
  const headers = { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' };

  // `Prefer: wait` makes Replicate hold the request until the prediction ends.
  // Kept below the Netlify function limit (10 s); we poll past that.
  const res = await fetch(proxied(`https://api.replicate.com/v1/models/${model}/predictions`), {
    method: 'POST',
    headers: { ...headers, Prefer: 'wait=8' },
    body: JSON.stringify({ input }),
    signal,
  });
  if (!res.ok) throw await readError(res, 'replicate');

  let prediction: Prediction = await res.json();
  let delay = 1000;

  try {
    while (prediction.status === 'starting' || prediction.status === 'processing') {
      onProgress?.(Date.now() - started);
      await sleep(delay, signal);
      delay = Math.min(delay * 1.4, 3000);
      const poll = await fetch(proxied(prediction.urls.get), { headers, signal, cache: 'no-store' });
      if (poll.ok) prediction = await poll.json();
      else if (poll.status !== 429 && poll.status < 500) throw await readError(poll, 'replicate');
    }
  } catch (error) {
    // Stop paying for a prediction nobody is waiting for anymore.
    if (signal.aborted && prediction.urls?.cancel) {
      fetch(proxied(prediction.urls.cancel), { method: 'POST', headers }).catch(() => {});
    }
    throw error;
  }

  if (prediction.status !== 'succeeded') {
    throw new ProviderError(prediction.error || `Prediction ${prediction.status}`, 500, prediction, 'replicate');
  }
  return prediction;
}

async function replicateImage(req: ImageRequest, signal: AbortSignal): Promise<Blob> {
  const { params } = req;
  const input: Record<string, unknown> = {
    prompt: req.prompt,
    image_input: req.images,
    aspect_ratio: params.aspectRatio,
    resolution: params.resolution,
    output_format: params.format,
  };
  // Only Nano Banana Pro exposes a safety level.
  if (params.model === 'nano-banana-pro') input.safety_filter_level = params.safety;

  const prediction = await replicateRun(imageModel(REPLICATE_IMAGE_MODELS, params.model, 'replicate'), input, req.apiKey, signal, req.onProgress);
  const url = Array.isArray(prediction.output) ? prediction.output[0] : prediction.output;
  if (!url) throw new ProviderError('No image in response', 500, prediction, 'replicate');
  return fetchBlob(url, signal);
}

async function replicateText(req: TextRequest, signal: AbortSignal): Promise<string> {
  const input: Record<string, unknown> = {
    prompt: req.prompt,
    images: req.images ?? [],
    thinking_level: 'low',
    max_output_tokens: 4096,
    temperature: 0.7,
  };
  if (req.system) input.system_instruction = req.system;
  const prediction = await replicateRun(REPLICATE_TEXT_MODEL, input, req.apiKey, signal);
  const out = prediction.output;
  return Array.isArray(out) ? out.join('') : (out ?? '');
}

// ─── Gemini ──────────────────────────────────────────────

export interface GeminiPart {
  text?: string;
  inlineData?: { mimeType: string; data: string };
  /** Thinking output (Nano Banana 3 always thinks): never the answer. */
  thought?: boolean;
  thoughtSignature?: string;
}
export interface GeminiResponse {
  candidates?: Array<{ content?: { parts?: GeminiPart[] }; finishReason?: string }>;
  promptFeedback?: { blockReason?: string };
}

function toInlinePart(dataUrl: string): GeminiPart | null {
  const m = dataUrl.match(/^data:(image\/[\w+.-]+);base64,(.+)$/);
  return m ? { inlineData: { mimeType: m[1], data: m[2] } } : null;
}

function inlineParts(images: string[]): GeminiPart[] {
  return images.map(toInlinePart).filter((p): p is GeminiPart => !!p);
}

async function geminiCall(model: string, body: unknown, apiKey: string, signal: AbortSignal): Promise<GeminiResponse> {
  // Key goes in a header, never in the URL (URLs end up in logs and history).
  const res = await fetch(`${GEMINI_BASE}/${model}:generateContent`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-goog-api-key': apiKey },
    body: JSON.stringify(body),
    signal,
  });
  if (!res.ok) throw await readError(res, 'gemini');
  return res.json();
}

type BodyInput = Pick<ImageRequest, 'prompt' | 'images' | 'params' | 'background'>;

/**
 * Request body for a plain image generation. No temperature / topP / topK / seed:
 * Nano Banana 3 rejects them with a 400.
 */
export function geminiImageBody(req: BodyInput) {
  const transparent = req.background === 'transparent';
  if (transparent && req.params.model !== 'nano-banana-3') {
    throw new ProviderError('Transparent backgrounds need Nano Banana 3.', 400, { model: req.params.model }, 'gemini');
  }
  return {
    contents: [{ role: 'user', parts: [{ text: req.prompt }, ...inlineParts(req.images)] }],
    generationConfig: {
      responseModalities: ['IMAGE'],
      imageConfig: {
        aspectRatio: req.params.aspectRatio,
        imageSize: req.params.resolution,
        // RGBA output only exists as PNG (the Gemini API always returns PNG here).
        ...(transparent ? { background: 'TRANSPARENT' } : {}),
      },
    },
  };
}

/**
 * Request body for a layered SVG (Nano Banana 3 `SVG_LAYERING`). With an attached
 * image, the model decomposes it instead of inventing a new one. The model works
 * at 2K for SVG; imageSize is only sent when the user asked for 4K.
 */
export function geminiLayeredBody(req: BodyInput) {
  return {
    contents: [{ role: 'user', parts: [{ text: req.prompt }, ...inlineParts(req.images)] }],
    generationConfig: {
      responseModalities: ['TEXT', 'IMAGE'],
      imageConfig: {
        aspectRatio: req.params.aspectRatio,
        task: 'SVG_LAYERING',
        ...(req.params.resolution === '4K' ? { imageSize: '4K' } : {}),
      },
    },
  };
}

/** Request body for an upscale (Nano Banana 3 `UPSCALE`): image only, no text, no aspect ratio. */
export function geminiUpscaleBody(image: string, size: '2K' | '4K') {
  const part = toInlinePart(image);
  if (!part) throw new ProviderError('Upscale needs a base64 image data URL.', 400, null, 'gemini');
  return {
    contents: [{ role: 'user', parts: [part] }],
    generationConfig: { responseModalities: ['IMAGE'], imageConfig: { task: 'UPSCALE', imageSize: size } },
  };
}

/** Answer parts of the first candidate, thinking parts left out. */
function answerParts(data: GeminiResponse): GeminiPart[] {
  return (data.candidates?.[0]?.content?.parts ?? []).filter((p) => !p.thought);
}

function noOutput(data: GeminiResponse, what: string, fallback: string): ProviderError {
  const reason = data.promptFeedback?.blockReason || data.candidates?.[0]?.finishReason || fallback;
  return new ProviderError(`Gemini returned no ${what} (${reason})`, 422, data, 'gemini');
}

/** First raster image of the answer, as a data URL. */
export function pickImagePart(data: GeminiResponse): string {
  const image = answerParts(data).find((p) => p.inlineData?.mimeType.startsWith('image/'))?.inlineData;
  if (!image) throw noOutput(data, 'image', 'NO_IMAGE');
  return `data:${image.mimeType};base64,${image.data}`;
}

/** Base64 → UTF-8 string (atob alone would mangle non-ASCII text such as accents). */
export function decodeBase64Utf8(b64: string): string {
  const binary = atob(b64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return new TextDecoder().decode(bytes);
}

/**
 * The SVG and its flattened PNG preview from a `SVG_LAYERING` response. Parts are
 * picked by MIME type (their order isn't guaranteed); thinking parts are ignored.
 */
export function pickLayeredParts(data: GeminiResponse): { svg: string; preview: string } {
  const parts = answerParts(data);
  const svg = parts.find((p) => p.inlineData?.mimeType === 'image/svg+xml')?.inlineData;
  if (!svg) throw noOutput(data, 'layered SVG', 'NO_SVG');
  const png = parts.find((p) => p.inlineData && p.inlineData.mimeType !== 'image/svg+xml' && p.inlineData.mimeType.startsWith('image/'))?.inlineData;
  if (!png) throw noOutput(data, 'layered preview', 'NO_PREVIEW');
  return { svg: decodeBase64Utf8(svg.data), preview: `data:${png.mimeType};base64,${png.data}` };
}

async function geminiImage(req: ImageRequest, signal: AbortSignal): Promise<Blob> {
  return withProgress(req.onProgress, async () => {
    const data = await geminiCall(imageModel(GEMINI_IMAGE_MODELS, req.params.model, 'gemini'), geminiImageBody(req), req.apiKey, signal);
    return dataUrlToBlob(pickImagePart(data));
  });
}

async function geminiText(req: TextRequest, signal: AbortSignal): Promise<string> {
  const parts: GeminiPart[] = [{ text: req.prompt }, ...inlineParts(req.images ?? [])];
  const data = await geminiCall(
    GEMINI_TEXT_MODEL,
    {
      contents: [{ role: 'user', parts }],
      ...(req.system ? { systemInstruction: { parts: [{ text: req.system }] } } : {}),
      generationConfig: {
        temperature: 0.7,
        ...(req.json ? { responseMimeType: 'application/json' } : {}),
      },
    },
    req.apiKey,
    signal,
  );
  return answerParts(data).map((p) => p.text ?? '').join('');
}

// ─── OpenRouter ──────────────────────────────────────────
// OpenAI-compatible chat completions. Port of the v1 contribution by @przxmus (PR #4).

type OpenRouterContent = Array<{ type: 'text'; text: string } | { type: 'image_url'; image_url: { url: string } }>;
interface OpenRouterResponse {
  choices?: Array<{
    finish_reason?: string;
    message?: { content?: string | null; images?: Array<{ image_url?: { url?: string } }> };
  }>;
  error?: { message?: string; code?: number | string };
}

function openRouterContent(prompt: string, images: string[] = []): OpenRouterContent {
  return [{ type: 'text', text: prompt }, ...images.map((url) => ({ type: 'image_url' as const, image_url: { url } }))];
}

async function openRouterCall(body: unknown, apiKey: string, signal: AbortSignal): Promise<OpenRouterResponse> {
  const res = await fetch(OPENROUTER_URL, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${apiKey}`,
      // App attribution on openrouter.ai (optional headers).
      'HTTP-Referer': location.origin,
      'X-Title': 'NanoThumbnail',
    },
    body: JSON.stringify(body),
    signal,
  });
  if (!res.ok) throw await readError(res, 'openrouter');
  const data: OpenRouterResponse = await res.json();
  // Upstream failures can come back as 200 with an error object.
  if (data.error) {
    const status = typeof data.error.code === 'number' ? data.error.code : 500;
    throw new ProviderError(data.error.message || 'OpenRouter error', status, data, 'openrouter');
  }
  return data;
}

async function openRouterImage(req: ImageRequest, signal: AbortSignal): Promise<Blob> {
  const model = imageModel(OPENROUTER_IMAGE_MODELS, req.params.model, 'openrouter');
  return withProgress(req.onProgress, async () => {
    const data = await openRouterCall(
      {
        model,
        messages: [{ role: 'user', content: openRouterContent(req.prompt, req.images) }],
        modalities: ['image', 'text'],
        image_config: { aspect_ratio: req.params.aspectRatio, image_size: req.params.resolution },
      },
      req.apiKey,
      signal,
    );
    const choice = data.choices?.[0];
    const url = choice?.message?.images?.find((i) => i.image_url?.url)?.image_url?.url;
    if (!url) {
      throw new ProviderError(`OpenRouter returned no image (${choice?.finish_reason || 'NO_IMAGE'})`, 422, data, 'openrouter');
    }
    return url.startsWith('data:') ? dataUrlToBlob(url) : fetchBlob(url, signal);
  });
}

async function openRouterText(req: TextRequest, signal: AbortSignal): Promise<string> {
  const data = await openRouterCall(
    {
      model: OPENROUTER_TEXT_MODEL,
      messages: [
        ...(req.system ? [{ role: 'system', content: req.system }] : []),
        { role: 'user', content: openRouterContent(req.prompt, req.images) },
      ],
      temperature: 0.7,
      ...(req.json ? { response_format: { type: 'json_object' } } : {}),
    },
    req.apiKey,
    signal,
  );
  return data.choices?.[0]?.message?.content ?? '';
}

// ─── Public API ──────────────────────────────────────────

export async function generateImage(req: ImageRequest): Promise<Blob> {
  if (req.background && req.params.provider !== 'gemini') {
    throw new ProviderError('Transparent backgrounds need the Gemini API.', 400, null, req.params.provider);
  }
  const signal = withTimeout(req.signal, GENERATION_TIMEOUT_MS);
  switch (req.params.provider) {
    case 'gemini':
      return geminiImage(req, signal);
    case 'openrouter':
      return openRouterImage(req, signal);
    default:
      return replicateImage(req, signal);
  }
}

/**
 * Layered thumbnail (Nano Banana 3 on the Gemini API): an editable SVG (background
 * plate, subject groups, real `<text>`) plus its flattened PNG preview. Pass an image
 * in `images` with a decompose prompt to split an existing thumbnail into layers.
 * Takes 30–90 s.
 */
export async function generateLayered(req: ImageRequest): Promise<{ svg: string; preview: Blob }> {
  if (req.params.provider !== 'gemini' || req.params.model !== 'nano-banana-3') {
    throw new ProviderError('Layered thumbnails need Nano Banana 3 on the Gemini API.', 400, null, req.params.provider);
  }
  const signal = withTimeout(req.signal, GENERATION_TIMEOUT_MS);
  return withProgress(req.onProgress, async () => {
    const data = await geminiCall(GEMINI_IMAGE_MODELS['nano-banana-3'], geminiLayeredBody(req), req.apiKey, signal);
    const { svg, preview } = pickLayeredParts(data);
    return { svg, preview: await dataUrlToBlob(preview) };
  });
}

/** Upscale an image to 2K or 4K (Nano Banana 3 on the Gemini API). Returns a PNG. */
export async function upscaleImage(req: UpscaleRequest): Promise<Blob> {
  const signal = withTimeout(req.signal, GENERATION_TIMEOUT_MS);
  return withProgress(req.onProgress, async () => {
    const data = await geminiCall(GEMINI_IMAGE_MODELS['nano-banana-3'], geminiUpscaleBody(req.image, req.size), req.apiKey, signal);
    return dataUrlToBlob(pickImagePart(data));
  });
}

export async function generateText(req: TextRequest): Promise<string> {
  const signal = withTimeout(req.signal, 90_000);
  switch (req.provider) {
    case 'gemini':
      return geminiText(req, signal);
    case 'openrouter':
      return openRouterText(req, signal);
    default:
      return replicateText(req, signal);
  }
}

/** Ask for JSON and parse it, tolerating ```json fences some models add. */
export async function generateJSON<T>(req: Omit<TextRequest, 'json'>): Promise<T> {
  const raw = await generateText({ ...req, json: true });
  const cleaned = raw.trim().replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/, '');
  const start = cleaned.search(/[[{]/);
  if (start < 0) throw new ProviderError('Model did not return JSON', 500, { raw }, req.provider);
  return JSON.parse(cleaned.slice(start)) as T;
}
