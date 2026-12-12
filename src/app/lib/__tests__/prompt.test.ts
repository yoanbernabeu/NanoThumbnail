import { describe, expect, it } from 'vitest';
import {
  buildBackgroundPrompt,
  buildEditPrompt,
  buildElementPrompt,
  buildLayerEditPrompt,
  buildLayeredEditPrompt,
  buildLayerRegionEditPrompt,
  buildGenerationPrompt,
  buildLayeredDecomposePrompt,
  buildLayeredGenerationPrompt,
  buildRegionEditPrompt,
  describeImages,
  quote,
} from '../prompt';
import { FONT_CATALOG } from '../layers/fonts';

const base = { brief: 'A developer on Mars', overlayText: '', textMode: 'render' as const, aspectRatio: '16:9' as const, roles: [] };

describe('buildGenerationPrompt', () => {
  it('states the format and the scene', () => {
    const p = buildGenerationPrompt(base);
    expect(p).toMatch(/^Generate a 16:9 YouTube video thumbnail\./);
    expect(p).toContain('Scene: A developer on Mars');
  });

  it('asks for a purely visual image when there is no text', () => {
    expect(buildGenerationPrompt(base)).toContain('purely visual thumbnail');
  });

  it('renders the exact text, accents included', () => {
    const p = buildGenerationPrompt({ ...base, overlayText: 'Ça marche !' });
    expect(p).toContain('render the exact text "Ça marche !"');
  });

  it('reserves space instead of rendering text in space mode', () => {
    const p = buildGenerationPrompt({ ...base, overlayText: 'Hello', textMode: 'space' });
    expect(p).toContain('negative space');
    expect(p).not.toContain('"Hello"');
  });

  it('adds the video title as context without asking to repeat it', () => {
    const p = buildGenerationPrompt({ ...base, videoTitle: 'I coded on Mars' });
    expect(p).toContain('"I coded on Mars"');
    expect(p).toContain('rather than repeat it');
  });

  it('includes style and brand only when provided/enabled', () => {
    const brand = { enabled: false, channelName: '', colors: ['#ff0000'], fontStyle: '', notes: '', styleProfile: 'Bold yellow' };
    expect(buildGenerationPrompt({ ...base, brand })).not.toContain('Bold yellow');
    const p = buildGenerationPrompt({ ...base, style: 'Clay render', brand: { ...brand, enabled: true } });
    expect(p).toContain('Art direction: Clay render');
    expect(p).toContain('Channel visual identity: Bold yellow');
    expect(p).toContain('#ff0000');
  });
});

describe('describeImages', () => {
  it('groups consecutive photos of the same person', () => {
    const lines = describeImages([
      { kind: 'persona', name: 'Alex' },
      { kind: 'persona', name: 'Alex', expression: 'surprised' },
      { kind: 'persona', name: 'Sam' },
      { kind: 'style' },
    ]);
    expect(lines[0]).toMatch(/^- Images 1–2: photos of Alex\./);
    expect(lines[0]).toContain('surprised');
    expect(lines[1]).toMatch(/^- Image 3: photos of Sam\./);
    expect(lines[2]).toMatch(/^- Image 4: .*art style only/);
  });

  it('supports an index offset', () => {
    expect(describeImages([{ kind: 'logo' }], 1)[0]).toMatch(/^- Image 2:/);
  });
});

describe('edit prompts', () => {
  it('uses the "change only / keep everything else" pattern', () => {
    const p = buildEditPrompt('Make the face more surprised');
    expect(p).toContain('Using image 1 (the current thumbnail), make the face more surprised');
    expect(p).toContain('Keep everything else in the image exactly the same');
  });

  it('describes extra images starting at index 2', () => {
    expect(buildEditPrompt('x', [{ kind: 'persona', name: 'Alex' }])).toContain('- Image 2: photos of Alex');
  });

  it('region edits edit the clean image and use the marked copy only as a guide', () => {
    const p = buildRegionEditPrompt('add a hat');
    expect(p).toContain('Edit image 1');
    expect(p).toContain('Image 2 is the same thumbnail with a translucent magenta overlay');
    expect(p).toContain('within the area marked in image 2: add a hat');
  });
});

describe('quote', () => {
  it('neutralises inner double quotes', () => {
    expect(quote('Say "hi"')).toBe('"Say \'hi\'"');
  });
});

describe('layered prompts (Nano Banana 3)', () => {
  it('starts with the same brief as the flat prompt', () => {
    const input = { ...base, overlayText: 'Ça marche !', videoTitle: 'Mars', style: 'Clay render' };
    expect(buildLayeredGenerationPrompt(input).startsWith(buildGenerationPrompt(input))).toBe(true);
  });

  it('asks for a background plate and named groups', () => {
    const p = buildLayeredGenerationPrompt(base);
    expect(p).toContain('"layer-background"');
    expect(p).toContain('"layer-host"');
    expect(p).toMatch(/SVG filters or strokes/);
  });

  it('makes the headline real <text>, one per line, with catalog fonts only', () => {
    const p = buildLayeredGenerationPrompt({ ...base, overlayText: 'Ça marche !' });
    expect(p).toContain('"Ça marche !"');
    expect(p).toContain('one <text> element per line');
    expect(p).toContain('never baked into a raster');
    for (const font of FONT_CATALOG) expect(p).toContain(`${font.family} (${font.weights.join(', ')})`);
    expect(p).toContain('solid hex fills');
    expect(p).toContain('bottom-right corner');
  });

  it('always renders text as a layer, even in space mode', () => {
    const p = buildLayeredGenerationPrompt({ ...base, overlayText: 'Hello', textMode: 'space' });
    expect(p).toContain('"Hello"');
    expect(p).not.toContain('negative space');
  });

  it('has no text elements without overlay text', () => {
    const p = buildLayeredGenerationPrompt(base);
    expect(p).toContain('no <text> elements');
    expect(p).not.toContain('Montserrat');
  });

  it('decomposes an existing thumbnail without redesigning it', () => {
    const p = buildLayeredDecomposePrompt();
    expect(p).toContain('image 1');
    expect(p).toContain('pixel positions');
    expect(p).toContain('filling in naturally what was hidden');
    expect(p).toContain('<text>');
    expect(p).toContain('Bebas Neue (400)');
  });
});

describe('per-layer prompts (layered editor)', () => {
  it('edits one layer: thumbnail as context, layer alone, cut-out back at the same framing', () => {
    const p = buildLayerEditPrompt('Host', 'Make him smile');
    expect(p).toContain('Image 1 is a YouTube thumbnail, for context only');
    expect(p).toContain('Image 2 is one element of it, "Host", isolated on a transparent background');
    expect(p).toContain('to that element only: Make him smile');
    expect(p).toContain('fully transparent background');
    expect(p).toContain('same position and same scale within the frame');
    expect(p).toContain('no background, no other people or objects, no text');
    expect(p).not.toContain('Other attached images');
  });

  it('numbers persona photos after the two fixed images', () => {
    const roles = [{ kind: 'persona' as const, name: 'Alex' }, { kind: 'persona' as const, name: 'Alex' }];
    expect(buildLayerEditPrompt('Host', 'x', roles)).toContain('- Images 3–4: photos of Alex');
    expect(buildLayerRegionEditPrompt('Host', 'x', roles)).toContain('- Images 3–4: photos of Alex');
  });

  it('region edits on a layer use image 1 only as a location guide', () => {
    const p = buildLayerRegionEditPrompt('Laptop', 'add a sticker');
    expect(p).toContain('magenta overlay that only marks WHERE to edit');
    expect(p).toContain('Edit image 2 only inside the area marked in image 1: add a sticker');
    expect(p).toContain('same canvas framing as image 2');
    expect(p).toContain('Do not use magenta');
  });

  it('background plates exclude the named foreground and any text', () => {
    const p = buildBackgroundPrompt('a neon city at night', ['Host', 'Laptop']);
    expect(p).toContain('Image 2 is its background plate alone');
    expect(p).toContain('a neon city at night');
    expect(p).toContain('("Host", "Laptop")');
    expect(p).toContain('without any text');
    expect(p).toContain('same lighting direction');
  });

  it('an empty background instruction refreshes in the same spirit', () => {
    const p = buildBackgroundPrompt('  ', [], false);
    expect(p).toContain('refresh it in the same spirit');
    expect(p).not.toContain('Image 2');
    expect(p).toContain('without any foreground subject');
  });

  it('new elements use the thumbnail as a style reference only', () => {
    const p = buildElementPrompt('a golden trophy');
    expect(p).toContain('single isolated element for a YouTube thumbnail: a golden trophy');
    expect(p).toContain('style reference only');
    expect(p).toContain('do not copy its content');
    expect(p).toContain('even transparent margin');
    expect(p).toContain('no drop shadow');
  });

  it('a layered edit applies the instruction, then the decompose layering rules', () => {
    const p = buildLayeredEditPrompt('Make the background red');
    expect(p).toContain('Using image 1 (the current thumbnail), make the background red');
    expect(p).toContain('Change only what this instruction asks for');
    expect(p).toContain('layered SVG');
    expect(p).toContain('"layer-background"');
    expect(p).toContain('one <text> element per line');
    expect(p).toContain('Bebas Neue (400)');
    expect(p).not.toContain('add no <text> elements');
    expect(buildLayeredEditPrompt('x', [{ kind: 'persona', name: 'Alex' }])).toContain('- Image 2: photos of Alex');
  });
});
