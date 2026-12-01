// VigoZhao/AI-Visual-Prompt-Cookbook → 配方。
//
// 上游每条是一个「风格模板」：prompt_template 里塞了 12–14 个 {变量}，
// 而插件最多认 8 个空位。这里的做法不是把多余的变量删掉（那会毁掉模板），
// 而是**烘焙**：把不重要或系统级的变量直接写死成它自己的示例值，正文照旧可用；
// 只把用户真正想改的那几个留给空位。
//
// 为什么系统变量必须烘焙而不能给默认值：examples[].values 只覆盖用户向变量，
// ASPECT_RATIO 344/344 都没值、STYLE_FIDELITY_ANCHORS 与 SOURCE_CONTENT_TO_AVOID 各缺 219。
// 实测「按优先级保留 8 个」这一档，344/344 全部通过，中位正好 8 个空位。

import { collapseRepeats, needsInput, sizeOf, summaryOf, truncatePrompt } from '../transform.mjs';
import { slugify, titleFrom } from '../recipe-format.mjs';

export const REPO = 'VigoZhao/AI-Visual-Prompt-Cookbook';
// 封面走 raw.githubusercontent 而不用 jsDelivr：这个仓库 518 MB，超过了 jsDelivr 的
// 单包 50 MB 上限，实测 323 张里会有十来个边缘节点回 403（
// "Package size exceeded the configured limit of 50 MB"），插件没有封面镜像回退，
// 403 就是一张空卡。同一批 URL 换 raw 实测 323/323 全 200。
const CDN = `https://raw.githubusercontent.com/${REPO}/main`;

/** 三个系统变量：不留给用户，直接烘成文本。 */
const SYSTEM = new Set(['ASPECT_RATIO', 'STYLE_FIDELITY_ANCHORS', 'SOURCE_CONTENT_TO_AVOID']);

/**
 * 用户向变量的保留优先级：越靠前越该留成空位，因为改了它对画面影响最大。
 * 这个顺序是照上游 environment_variables 的语义排的，不是字母序。
 */
const PRIORITY = [
  'SUBJECT',
  'MAIN_TEXT',
  'SUBJECT_ACTION',
  'LOCATION',
  'PRODUCT_OR_PROP',
  'WARDROBE_STYLE',
  'BACKGROUND_ELEMENTS',
  'ACCENT_SYMBOL',
  'SECONDARY_TEXT',
  'DESIGN_DIRECTION',
  'PALETTE_DIRECTION',
  'ACTION',
  'SCENE',
  'SUBJECT_SCENE',
  'MOTIF',
  'FOCAL_DETAIL',
];
const RANK = new Map(PRIORITY.map((name, i) => [name, i]));

/** 上游 6 个类目 → 插件 category。 */
export const VZ_CATEGORY = {
  'Type Posters': 'editorial',
  'Editorial + Minimal': 'editorial',
  'Zine + Collage': 'illustration',
  'Product + Campaign': 'product',
  'Photo + Doodle': 'photo',
  'Travel + City': 'photo',
};

const PH = /\{([A-Z][A-Z0-9_]*)\}/g;

/** 正文里按出现顺序列出变量名（去重）。 */
function placeholders(template) {
  const out = [];
  for (const m of String(template).matchAll(PH)) if (!out.includes(m[1])) out.push(m[1]);
  return out;
}

/** 烘焙一个变量时要写进去的文本。 */
function bakeValue(name, style) {
  if (name === 'ASPECT_RATIO') return '9:16';
  if (name === 'STYLE_FIDELITY_ANCHORS') return (style.style_fidelity_anchors ?? []).join(' ');
  if (name === 'SOURCE_CONTENT_TO_AVOID') return (style.source_content_to_avoid ?? []).join('; ');
  const fromExample = style.examples?.[0]?.values?.[name];
  if (typeof fromExample === 'string' && fromExample.trim() !== '') return fromExample.trim();
  const fromEnv = style.environment_variables?.[name];
  if (typeof fromEnv === 'string' && fromEnv.trim() !== '') return fromEnv.trim();
  return '';
}

/** 烤完变量后收一收空替换留下的残句（"Exclude ." / "Layout: 。" / "clarity.."）。 */
function tidyBaked(text) {
  return text
    .replace(/\bexclude\s*[.;,]?\s*(?=\.|;|$)/gi, '')
    .replace(/\b([A-Z][a-z]+):\s*[.;]\s*/g, '')
    .replace(/\s*,\s*,/g, ',')
    // 烘焙值本身以句点结尾、模板又接了一个句点 → "clarity.."（实测 84 条有此痕迹）
    .replace(/(?<!\.)\.\.(?!\.)/g, '.')
    .replace(/\s{2,}/g, ' ')
    .replace(/\s+([,.;:])/g, '$1')
    .trim();
}

/** 插件把空位默认值截到 400 字；这里主动在词边界收，免得用户看到半截句子。 */
function clipDefault(value) {
  const s = String(value ?? '').trim();
  if (s.length <= 380) return s;
  const cut = s.slice(0, 380);
  const at = Math.max(cut.lastIndexOf('. '), cut.lastIndexOf('; '), cut.lastIndexOf(', '));
  return (at > 200 ? cut.slice(0, at + 1) : cut.replace(/\s+\S*$/, '')).trim();
}

/** 插件把 id 卡在 48 字符，而 slugify 自己就先截到 40 字符——上游有一批超长 slug
 *  （chromatic-gesture-characters-part-36-set-02/03/04）在截断后直接相撞。
 *  所以：slug 没超长就照常 `vz-<slug>`；超长则拼上取自**原始** slug 的短哈希，保证唯一且稳定。 */
function shortId(slug) {
  const body = slugify(slug);
  const original = String(slug);
  if (original.length <= 40) return `vz-${body}`;
  let h = 0;
  for (const ch of original) h = (h * 31 + ch.codePointAt(0)) % 0xfffffff;
  return `vz-${body.slice(0, 32)}-${h.toString(36).padStart(3, '0')}`;
}

/** 一条上游 style → 未过门禁的配方。 */
export function recipeFromStyle(style) {
  const slug = String(style.style_slug ?? '').trim();
  const name = String(style.style_name ?? '').trim();
  const template = String(style.prompt_template ?? '').trim();
  if (slug === '' || template === '') throw new Error('the style has no slug or template');

  let names = placeholders(template);
  // 只按优先级截断，不删变量：留下的当空位，其余的烘成文本
  const ordered = names.slice().sort((a, b) => (RANK.get(a) ?? 99) - (RANK.get(b) ?? 99));
  const keep = new Set(ordered.filter((n) => !SYSTEM.has(n)).slice(0, 8));

  const slots = [];
  const baked = new Map();
  for (const name of names) {
    if (SYSTEM.has(name)) {
      baked.set(name, bakeValue(name, style));
      continue;
    }
    if (!keep.has(name)) {
      baked.set(name, bakeValue(name, style));
      continue;
    }
    // 留成空位：默认值照抄 examples[0] 的填法，用户不填也能出图
    const value = bakeValue(name, style);
    slots.push({
      name: name.toLowerCase(),
      label: { en: name.replace(/_/g, ' ').toLowerCase() },
      default: clipDefault(value),
    });
  }

  // 烘焙的变量直接换成文本；保留成空位的变量必须换成插件认识的 {{slot}} 小写形态，
  // 否则原文的 {SUBJECT} 会原样留下 —— 既不是空位、又是「残留花括号」，整条会被门禁拦掉。
  let prompt = template.replace(PH, (whole, name) => (baked.has(name) ? baked.get(name) : `{{${name.toLowerCase()}}}`));
  prompt = tidyBaked(prompt);
  prompt = collapseRepeats(prompt);
  // 烘焙长变量后 7 条超过插件 8000 字上限，显式截断并记账
  const notes = [];
  if (prompt.length > 8000) {
    prompt = truncatePrompt(prompt);
    notes.push('prompt truncated to the plugin limit');
  }

  const id = shortId(slug);
  const category = VZ_CATEGORY[style.category] ?? 'editorial';
  const recipe = {
    id,
    title: { en: name || titleFrom(prompt) || slug },
    summary: summaryOf(style.style_summary ?? ''),
    category,
    tags: [...new Set([slugify(String(style.category ?? '')), ...name.toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length > 2).slice(0, 3), 'poster'])].filter(Boolean).slice(0, 6),
    // 判定「要不要参考图」看两处，缺一不可：
    //   ① 烘焙前的模板，但要先把 SOURCE_CONTENT_TO_AVOID 占位摘掉 —— 那一段是「别照抄原图里的某某」
    //      清单（"any direct recreation of the source image"），塞进去再扫会让只要文字就能出的海报
    //      全变成必须上传图。
    //   ② 烘焙后的正文 —— 有些模板把「Replace all source content … the source image」写在
    //      正文里（不在 avoid 段），只判 ① 会漏出 9 条「正文要参考图但 inputs 为空」。
    //      否定词表已含 replace/replacing，所以这类句子不会被当成索图。
    inputs: needsInput(template.replace(PH, (whole, name) => (SYSTEM.has(name) ? ' ' : whole))) || needsInput(prompt)
      ? [{ name: 'photo', label: { zh: '参考照片', en: 'Reference photo' } }]
      : [],
    slots,
    prompt,
    params: { size: sizeOf(prompt) },
    author: 'github:VigoZhao',
    cover: `${CDN}/styles/${slug}/preview-16x9.jpg`,
    source: {
      repo: REPO,
      url: `https://github.com/${REPO}/tree/main/styles/${slug}`,
      license: 'MIT',
      author: 'VigoZhao',
    },
  };
  if (slots.length < names.length) notes.push(`baked ${names.length - slots.length} variables so the template fits 8 blanks`);
  return { recipe, notes };
}

/** 按类目名排一下，让同风格的面板里相邻；createdAt 由序号反推，稳定可重复。 */
export function recipesFromStyles(styles) {
  const all = Array.isArray(styles) ? styles : [];
  const out = [];
  const skipped = [];
  const sorted = all.slice().sort((a, b) => String(a.style_slug).localeCompare(String(b.style_slug)));
  for (const [i, style] of sorted.entries()) {
    let built;
    try {
      built = recipeFromStyle(style);
    } catch (error) {
      skipped.push({ id: style?.style_slug ?? null, reason: `mapping failed: ${error.message}` });
      continue;
    }
    built.recipe.createdAt = 1_796_000_000_000 + i * 60_000;
    out.push({ recipe: built.recipe, notes: built.notes });
  }
  return { candidates: out, skipped };
}
