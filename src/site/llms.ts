import { site, type SiteLang } from './i18n';
import { STYLES } from '../app/lib/styles';

/**
 * llms.txt (https://llmstxt.org): a concise, markdown summary written for LLMs
 * and AI agents, generated from the same copy as the landing so it never drifts.
 */

const SITE = 'https://nanothumbnail.com';
const REPO = 'https://github.com/yoanbernabeu/NanoThumbnail';

export function llmsTxt(): string {
  const c = site.en;
  return `# NanoThumbnail

> ${c.meta.description}

NanoThumbnail is a free, MIT-licensed web app (a "studio") to create YouTube thumbnails with Google's Nano Banana image models (Nano Banana Pro, Nano Banana 2 and Nano Banana 3). It is bring-your-own-key: users paste a Replicate, Google Gemini or OpenRouter API key and pay the provider directly. There is no account and no server-side storage: projects, images, people and brand kit are stored in the browser (IndexedDB). The interface is available in English and French.

Key facts:
- Price: the studio is free. Image generation costs roughly $0.03 (Nano Banana 3, 1K) to $0.15 (Nano Banana Pro) per image at the provider; a layered Nano Banana 3 thumbnail costs about $0.10–0.20 because every image layer is billed.
- Providers: Replicate (\`google/nano-banana-pro\`, \`google/nano-banana-2\`), Google Gemini API (\`gemini-3-pro-image\`, \`gemini-3.1-flash-image\`, \`gemini-nano-banana-3\`) or OpenRouter (\`google/gemini-3-pro-image\`, \`google/gemini-3.1-flash-image\`). Nano Banana 3 is available on the Gemini API only for now.
- Layered thumbnails (Nano Banana 3): a generated thumbnail arrives split into editable layers — background, cut-out subjects, and the title as real editable text. The layer editor changes text (content, 10 bundled thumbnail fonts, weight, colour or gradient, letter spacing), effects (shadow, outline, sticker outline, glow), blend modes and position without any AI call. AI edits can target a single layer (regenerate only the background, change only a subject, add a generated cut-out element, paint a zone inside a layer, upscale a layer to 4K, title alternatives and FR↔EN translation); every other layer stays pixel-identical and each AI edit is a new version. "Make editable" decomposes any older flat or imported thumbnail into layers. Layers are stored in the browser (IndexedDB) and export to YouTube spec like any thumbnail.
- Output: 16:9, 9:16, 4:3 or 1:1; 1K, 2K or 4K; 1 to 4 variants per generation.
- Main workflow: brief → generate → iterate (conversational edits, masked area edits) → test (feed preview, AI critique, side-by-side ranking, export for YouTube Studio "Test & Compare").
- The AI score is a best-practice critique, not a CTR prediction.
- AI agents (Claude Code, Claude Desktop, Cursor, any MCP client) can drive the studio through the \`nanothumbnail-mcp\` MCP server (\`claude mcp add nanothumbnail -- npx -y nanothumbnail-mcp\`): brief, generate, edit, score, rank, export, plus layer tools (\`get_layers\`, \`update_layer\`, \`edit_layer\`, \`regenerate_background\`, \`add_element\`, \`upscale_layer\`, \`make_editable\`, \`suggest_titles\`, \`duplicate_as_variant\`…). It relays over a local WebSocket to the studio open in the browser; keys and images stay there. Companion skill: \`npx skills add yoanbernabeu/NanoThumbnail --skill nanothumbnail\`.

## Pages

- [Home (English)](${SITE}/en/): product overview, features, pricing, FAQ
- [Accueil (français)](${SITE}/): same content in French
- [Studio](${SITE}/app/): the web app itself (client-side, requires an API key)
- [Full documentation for LLMs](${SITE}/llms-full.txt): every feature, FAQ and style preset

## Source

- [GitHub repository](${REPO}): code, README, MIT license
- [README](${REPO}#readme): architecture, how prompts are built, local development

## Optional

- [Privacy policy](${SITE}/privacy-policy/)
- [Terms of service](${SITE}/terms-of-service/)
- [Legal notice](${SITE}/legal-notice/)
`;
}

function section(lang: SiteLang): string {
  const c = site[lang];
  const lines: string[] = [];
  lines.push(`## ${lang === 'fr' ? 'Version française' : 'English version'}`, '');
  lines.push(`### ${c.hero.title} ${c.hero.titleAccent}`, '', c.hero.subtitle, '');
  lines.push(`### ${c.versus.eyebrow}: ${c.versus.title}`, '', c.versus.text, '');
  for (const row of c.versus.rows) {
    const cell = (v: boolean | string) => (v === true ? 'yes' : v === false ? 'no' : v);
    lines.push(`- ${row.label}: ${c.versus.columns.map((col, i) => `${col.name} ${cell(row.cells[i])}`).join(' · ')}`);
  }
  lines.push('');
  lines.push(`### ${c.swap.eyebrow}: ${c.swap.title}`, '', c.swap.text, '', c.swap.note, '');
  lines.push(`### ${c.layers.eyebrow}: ${c.layers.title}`, '', c.layers.text, '', ...c.layers.points.map((p) => `- ${p}`), '', c.layers.note, '');
  lines.push(`### ${c.studio.title}`, '', c.studio.subtitle, '');
  for (const row of c.rows) {
    lines.push(`### ${row.eyebrow}: ${row.title}`, '', row.text, '', ...row.points.map((p) => `- ${p}`), '');
  }
  lines.push(`### ${c.feed.eyebrow}: ${c.feed.title}`, '', c.feed.text, '');
  lines.push(`### ${c.agents.eyebrow}: ${c.agents.title}`, '', c.agents.text, '', ...c.agents.points.map((p) => `- ${p}`), '');
  lines.push(`### ${c.bento.title}`, '');
  for (const item of c.extras.items) lines.push(`- **${item.title}** — ${item.text}`);
  for (const item of Object.values(c.bento.items)) lines.push(`- **${item.title}** — ${item.text}`);
  lines.push('', `### ${lang === 'fr' ? 'Styles prédéfinis' : 'Style presets'}`, '');
  for (const s of STYLES) lines.push(`- **${s.name[lang]}** (${s.hint[lang]})`);
  lines.push('', `### ${c.pricing.title}`, '', c.pricing.subtitle, '', `- ${c.pricing.ours.name}: ${c.pricing.ours.price} ${c.pricing.ours.unit}. ${c.pricing.ours.note}`, '');
  lines.push(`### ${c.faq.title}`, '');
  for (const item of c.faq.items) lines.push(`**${item.q}**`, '', item.a, '');
  return lines.join('\n');
}

export function llmsFullTxt(): string {
  return `${llmsTxt()}
---

${section('en')}
---

${section('fr')}`;
}
