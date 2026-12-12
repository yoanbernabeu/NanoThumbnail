import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  decodeBase64Utf8,
  generateImage,
  generateLayered,
  geminiImageBody,
  geminiLayeredBody,
  geminiUpscaleBody,
  pickImagePart,
  pickLayeredParts,
  ProviderError,
  upscaleImage,
} from '../providers';
import type { GeminiPart, GeminiResponse } from '../providers';
import type { GenerationParams } from '../types';

const realFetch = globalThis.fetch;
const PNG_B64 = 'iVBORw0KGgo=';
const PNG = `data:image/png;base64,${PNG_B64}`;
const SVG = '<svg viewBox="0 0 1280 720"><text font-family="Montserrat">Ça marche !</text></svg>';
const params: GenerationParams = {
  provider: 'gemini',
  model: 'nano-banana-3',
  aspectRatio: '16:9',
  resolution: '2K',
  format: 'png',
  safety: 'block_only_high',
};

/** UTF-8 → base64, like the API encodes the SVG. */
function b64(text: string): string {
  return btoa(String.fromCharCode(...new TextEncoder().encode(text)));
}

const svgPart = { inlineData: { mimeType: 'image/svg+xml', data: b64(SVG) } };
const pngPart = { inlineData: { mimeType: 'image/png', data: PNG_B64 } };
const thought = { text: 'Planning the layers…', thought: true, thoughtSignature: 'sig' };
const layeredResponse = (...parts: GeminiPart[]): GeminiResponse => ({ candidates: [{ content: { parts } }] });

describe('Gemini request bodies', () => {
  it('never sends sampling params (Nano Banana 3 rejects them)', () => {
    for (const body of [geminiImageBody({ prompt: 'x', images: [], params }), geminiLayeredBody({ prompt: 'x', images: [], params })]) {
      const config = body.generationConfig as Record<string, unknown>;
      for (const key of ['temperature', 'topP', 'topK', 'seed']) expect(config).not.toHaveProperty(key);
    }
  });

  it('builds the plain image body with prompt then images', () => {
    const body = geminiImageBody({ prompt: 'a cat', images: [PNG], params });
    expect(body.contents[0].parts).toEqual([{ text: 'a cat' }, pngPart]);
    expect(body.generationConfig).toEqual({
      responseModalities: ['IMAGE'],
      imageConfig: { aspectRatio: '16:9', imageSize: '2K' },
    });
  });

  it('asks for a transparent background on Nano Banana 3 only', () => {
    const body = geminiImageBody({ prompt: 'x', images: [], params, background: 'transparent' });
    expect(body.generationConfig.imageConfig).toMatchObject({ background: 'TRANSPARENT' });
    expect(() =>
      geminiImageBody({ prompt: 'x', images: [], params: { ...params, model: 'nano-banana-pro' }, background: 'transparent' }),
    ).toThrow(ProviderError);
  });

  it('builds the layered body (SVG_LAYERING, text + image, no default imageSize)', () => {
    const body = geminiLayeredBody({ prompt: 'layers', images: [PNG], params });
    expect(body.contents[0].parts).toEqual([{ text: 'layers' }, pngPart]);
    expect(body.generationConfig).toEqual({
      responseModalities: ['TEXT', 'IMAGE'],
      imageConfig: { aspectRatio: '16:9', task: 'SVG_LAYERING' },
    });
    const k4 = geminiLayeredBody({ prompt: 'x', images: [], params: { ...params, resolution: '4K' } });
    expect(k4.generationConfig.imageConfig).toMatchObject({ imageSize: '4K' });
  });

  it('builds the upscale body: image only, no aspect ratio', () => {
    expect(geminiUpscaleBody(PNG, '4K')).toEqual({
      contents: [{ role: 'user', parts: [pngPart] }],
      generationConfig: { responseModalities: ['IMAGE'], imageConfig: { task: 'UPSCALE', imageSize: '4K' } },
    });
  });
});

describe('Gemini response picking', () => {
  it('picks the SVG and the preview by MIME type, whatever the order', () => {
    for (const response of [layeredResponse(thought, svgPart, pngPart), layeredResponse(pngPart, { text: 'done' }, svgPart)]) {
      const { svg, preview } = pickLayeredParts(response);
      expect(svg).toBe(SVG);
      expect(preview).toBe(PNG);
    }
  });

  it('ignores images inside thought parts', () => {
    const thoughtImage = { thought: true, inlineData: { mimeType: 'image/jpeg', data: 'AAAA' } };
    expect(pickImagePart(layeredResponse(thoughtImage, pngPart))).toBe(PNG);
  });

  it('decodes the SVG as UTF-8', () => {
    expect(decodeBase64Utf8(b64('Ça « marche » ✓'))).toBe('Ça « marche » ✓');
  });

  it('fails clearly without an SVG part, with the finish reason', () => {
    const response = { candidates: [{ content: { parts: [thought, pngPart] }, finishReason: 'IMAGE_SAFETY' }] };
    expect(() => pickLayeredParts(response)).toThrow(/no layered SVG \(IMAGE_SAFETY\)/);
    expect(() => pickLayeredParts({ promptFeedback: { blockReason: 'PROHIBITED_CONTENT' } })).toThrow(/PROHIBITED_CONTENT/);
  });
});

type Init = { headers: Record<string, string>; body: string };
let api: ReturnType<typeof vi.fn<(input: string, init: Init) => Promise<Response>>>;

beforeEach(() => {
  api = vi.fn<(input: string, init: Init) => Promise<Response>>();
  vi.stubGlobal('fetch', (input: string, init: Init) => (input.startsWith('data:') ? realFetch(input) : api(input, init)));
});
afterEach(() => vi.unstubAllGlobals());

describe('Nano Banana 3 calls', () => {
  it('generates layers through the Gemini endpoint with the key in a header', async () => {
    api.mockResolvedValueOnce(new Response(JSON.stringify(layeredResponse(thought, pngPart, svgPart))));
    const { svg, preview } = await generateLayered({ prompt: 'x', images: [], params, apiKey: 'AIza-x' });
    expect(svg).toBe(SVG);
    expect(preview.type).toBe('image/png');
    const [url, init] = api.mock.calls[0];
    expect(url).toBe('https://generativelanguage.googleapis.com/v1beta/models/gemini-nano-banana-3:generateContent');
    expect(url).not.toContain('AIza');
    expect(init.headers['x-goog-api-key']).toBe('AIza-x');
    expect(JSON.parse(init.body).generationConfig.imageConfig.task).toBe('SVG_LAYERING');
  });

  it('refuses layers outside Nano Banana 3 on Gemini', async () => {
    await expect(generateLayered({ prompt: 'x', images: [], params: { ...params, model: 'nano-banana-pro' }, apiKey: 'k' })).rejects.toThrow(
      ProviderError,
    );
    await expect(generateLayered({ prompt: 'x', images: [], params: { ...params, provider: 'replicate' }, apiKey: 'k' })).rejects.toThrow(
      ProviderError,
    );
    expect(api).not.toHaveBeenCalled();
  });

  it('fails early when another provider is asked for Nano Banana 3', async () => {
    for (const provider of ['replicate', 'openrouter'] as const) {
      await expect(generateImage({ prompt: 'x', images: [], params: { ...params, provider }, apiKey: 'k' })).rejects.toThrow(/not available/);
    }
    expect(api).not.toHaveBeenCalled();
  });

  it('upscales to a PNG', async () => {
    api.mockResolvedValueOnce(new Response(JSON.stringify(layeredResponse(pngPart))));
    const blob = await upscaleImage({ image: PNG, size: '2K', apiKey: 'k' });
    expect(blob.type).toBe('image/png');
    expect(JSON.parse(api.mock.calls[0][1].body).generationConfig.imageConfig).toEqual({ task: 'UPSCALE', imageSize: '2K' });
  });
});
