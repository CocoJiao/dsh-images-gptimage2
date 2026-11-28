// 上游一条案例 → 一个配方（插件 lib/recipes.mjs 的格式）。
// 只做「单条映射」，不碰网络、不碰文件，所以能被测试逐条喂。

import { slugify, titleFrom } from './recipe-format.mjs';

/** 上游 13 个分类 → 插件的 9 个 category。 */
export const CATEGORY_MAP = {
  'Photography & Realism': 'photo',
  'Illustration & Art': 'illustration',
  'Posters & Typography': 'editorial',
  'UI & Interfaces': 'editorial',
  'Documents & Publishing': 'editorial',
  'History & Classical Themes': 'editorial',
  'Charts & Infographics': 'infographic',
  'Products & E-commerce': 'product',
  'Brand & Logos': 'product',
  'Architecture & Spaces': '3d',
  'Characters & People': '3d',
  'Scenes & Storytelling': 'comic',
  'Other Use Cases': 'illustration',
};

/** 封面走 jsdelivr。用 @main 而不是锁 sha：插件按 URL 哈希缓存封面，URL 一变 546 张全量重下。 */
const CDN = 'https://cdn.jsdelivr.net/gh/freestylefly/awesome-gpt-image-2@main';

/**
 * 提示词里出现这些，说明它要一张参考图，映射成 inputs（插件会主动向用户索图）。
 * 只认明确的说法：光出现 photo / image 这个词不算（"a photo of a cat" 不需要参考图）。
 */
const NEEDS_INPUT = /参考图|参考照片|参考图片|上传的?(照片|图片|图像|图)|我上传的|将(这|我)(张|上传的)?(照片|图片)|原图|this (photo|image|picture)\b|(the|an?) (input|uploaded|attached|provided|reference) (photo|image|picture|portrait|face|logo|subject|reference)?\b|uploaded (photo|image|picture|portrait|face|logo|reference|subject)|(my|your) uploaded \w+|using the uploaded \w+|使用(上传|参考)|reference[_ ]?(image|photo|picture)\b|添付された|添付|based on the person in|transform (this|the) (photo|image)|using the (attached|provided|uploaded) (photo|image|logo)|(inspired by|based on|same as) (the|these) (provided |uploaded |attached )?(reference|photos?)\b|same appearance as the reference|uploaded (woman|man|girl|boy|person|model|subject)\b|(provided|uploaded|attached) reference photos?\b|\[foto\]|\[your photo|照片里|图中的?(人|女孩|男孩|人物|主角)|@image1/i;

/** 从提示词里读比例，落到插件认的三个尺寸之一。 */
export function sizeOf(prompt) {
  const p = String(prompt ?? '');
  if (/9\s*[:：]\s*16|竖版|竖向|竖构图|portrait|vertical/i.test(p)) return '1024x1536';
  if (/16\s*[:：]\s*9|横版|横向|横构图|landscape/i.test(p)) return '1536x1024';
  if (/\b1\s*[:：]\s*1\b|正方形|square/i.test(p)) return '1024x1024';
  return '1024x1536';
}

/**
 * 82 条上游提示词整个是一个 JSON 对象。多数模型能直接吃，但把里面的 `prompt` 字段
 * 取出来更稳（其余字段如 aspect_ratio / type 是元数据，取出来反而更干净）。
 * 解析不了就原样保留——它们是正文，不是代码，我们只做搬运。
 */
export function unwrapJsonPrompt(prompt) {
  const s = String(prompt ?? '').trim();
  if (!s.startsWith('{')) return { prompt: s, unwrapped: false };
  let obj;
  try {
    obj = JSON.parse(s);
  } catch {
    return { prompt: s, unwrapped: false };
  }
  if (!obj || typeof obj !== 'object') return { prompt: s, unwrapped: false };
  const inner = typeof obj.prompt === 'string' ? obj.prompt.trim() : '';
  if (inner.length < 40) return { prompt: s, unwrapped: false };
  // 把剩下的结构化字段作为补充说明接在后面，免得丢掉构图/风格要求。
  const rest = Object.entries(obj)
    .filter(([k, v]) => k !== 'prompt' && k !== 'title' && v !== null && v !== '' && typeof v !== 'object')
    .map(([k, v]) => `${k}: ${v}`)
    .join('; ');
  return { prompt: rest === '' ? inner : `${inner}\n\n${rest}`, unwrapped: true };
}

/** `{argument name="device" default="vintage radio"}` 这种
 * 占位语法（119 条）。它是给别的工坊用的，和插件的 `{{name}}` 很像但插件不认，
 * 必须先换成 `{{device}}`，并把 default 搬到 slot 的默认值上。
 */
export function normalizeArgumentSlots(prompt) {
  const slots = new Map();
  // 上游有些条目把引号写成了 \" （JSON 里多转义了一层），两种都要认。
  const RE = /\{\\?\s*argument\s+name\s*=\\?"([^"\\]{1,32})\\?"\s*(?:,?\s*default\s*=\\?"([^"\\]{0,400})\\?")?\s*\}/g;
  const out = String(prompt ?? '').replace(RE, (whole, rawName, def) => {
    const name = String(rawName).trim().toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 24);
    if (name === '' || !/^[a-z]/.test(name)) return whole;
    if (!slots.has(name)) slots.set(name, { name, label: { en: String(rawName).trim() }, default: String(def ?? '').slice(0, 400) });
    return `{{${name}}}`;
  });
  return { prompt: out, slots: [...slots.values()] };
}

/**
 * 单花括号占位符：{DESTINATION} / {品牌名称} / { 角色名称 } / {Object}。
 * 上游混用了这几种写法，插件只认 {{name}}，留着会被当成普通文本（或被 JSON 解析搞坏）。
 */
export function normalizeCurlySlots(prompt) {
  const slots = new Map();
  // 只吃「短、且不像 JSON 结构」的内容：不含引号、冒号、换行
  const RE = /\{(?!\{)\s*([\u4e00-\u9fff A-Za-z][\u4e00-\u9fff A-Za-z0-9 _-]{0,17})\s*\}(?!\})/g;
  const out = String(prompt ?? '').replace(RE, (whole, raw) => {
    const original = raw.trim();
    if (original === '') return whole;
    // 中文名直接用拼音化不了的，用固定名 + 序号；英文名 slug 化
    let name;
    if (/^[A-Za-z]/.test(original)) {
      name = original.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 24);
    } else {
      name = 'slot';
    }
    if (name === '' || !/^[a-z]/.test(name)) return whole;
    // 同一词干复用同一个空位：{E_BUS_NAME} 写了两遍，用户只该填一次
    if (slots.has(name)) return `{{${name}}}`;
    slots.set(name, { name, label: normalizeLabel(original), default: '' });
    return `{{${name}}}`;
  });
  return { prompt: out, slots: [...slots.values()] };
}

/** 收拢 "A + A"、"A, A"、"A A" 这类紧邻重复。 */
export function collapseRepeats(text) {
  let out = String(text ?? '');
  for (let i = 0; i < 3; i += 1) {
    out = out.replace(/\b([A-Za-z][A-Za-z-]*(?:\s+[A-Za-z][A-Za-z-]*){0,3})\s*(?:\+|,|;)\s*\1\b/gi, '$1');
    out = out.replace(/\b([A-Za-z][A-Za-z-]*)\s+\1\b/gi, '$1');
  }
  // 闭合引号后面直接跟字母（"Design Critique"and）补一个空格。
  // 只插入、不删除，所以不会像前几版那样误伤正文分隔；JSON 里的 "key":"value" 不受影响。
  // 只处理「正文里的直引号」；JSON 型 prompt 里的 \" 是语法，一律不碰
  if (!out.trim().startsWith('{')) {
    out = out.replace(/([”"])([A-Za-z])/g, '$1 $2');
  }
  // 只收「开引号 + 空格 + 内容 + 空格 + 闭引号」这一种：替换时两侧补的空格会留在引号里。
  // 严格限定「引号内侧」，不会碰到引号外面的正文分隔。
  out = out.replace(/([“"])\s+([^“”"\n]{1,80}?)\s+([”"])/g, '$1$2$3');
  return out.replace(/\s{2,}/g, ' ').replace(/\s+([,.;:!?])/g, '$1').trim();
}

/** 一个短的稳定名（4 位），给没有拉丁字母的占位用。 */
function hashName(text) {
  let h = 0;
  for (const ch of String(text)) h = (Math.imul(h, 31) + ch.codePointAt(0)) | 0;
  return (h >>> 0).toString(36).slice(0, 4);
}

/** 空位标签：中文进 zh，英文进 en。 */
function labelOf(text) {
  const t = String(text).trim().replace(/\s+/g, ' ');
  if (t === '') return { en: 'value' };
  if (/[\u4e00-\u9fff]/.test(t)) return { zh: t.slice(0, 60), en: t.replace(/[\u4e00-\u9fff，。：、]/g, '').trim().slice(0, 60) || 'value' };
  return { en: t.slice(0, 60) };
}

function normalizeLabel(text) {
  const t = String(text).trim();
  return /[\u4e00-\u9fff]/.test(t) ? { zh: t, en: 'the subject' } : { en: t };
}

/**
 * 把 `[CITY NAME]` 这类占位符换成 `{{city_name}}`，并给出 slots。
 * 只认英文/数字/下划线的短占位符；`[中文]`、`[English]` 这种语言标记先由 clean 剥掉。
 */
export function templatize(prompt) {
  const slots = new Map();
  const SKIP = /^(english|chinese|note|notes|optional|prompt|中文|英文)$/i;
  // 中文方括号 + 全角括号里的短主题词：【主题】/【xxx】/「主題」
  let text = String(prompt ?? '').replace(/【([^】]{1,20})】/g, (whole, raw) => {
    const inner = raw.trim();
    if (/^(xxx+|XXX+|xx+|XX+|主题|主題|名称|商品|产品|品牌|球队|人物|角色)$/i.test(inner) || /^x+$/i.test(inner)) {
      const name = inner.match(/[\u4e00-\u9fff]/) && /主题|主題|名称/.test(inner) ? 'theme' : 'subject';
      if (!slots.has(name)) slots.set(name, { name, label: { zh: inner, en: name }, default: '' });
      return `{{${name}}}`;
    }
    return whole;
  });
  const out = text.replace(/\[([^\[\]\n]{1,240})\]/g, (whole, raw) => {
    const inner = raw.trim();
    if (SKIP.test(inner)) return whole;
    if (inner === '') return whole;
    // JSON 字面量（[ {...} ] / [ "a", "b" ]）是内容不是空位：放宽长度后很容易够到它们
    if (/^[[{]/.test(inner) || /^\s*"/.test(inner) || /"[^"]*"\s*,/.test(inner)) return whole;
    // 比例写法 [9:16 / 16:9] 是尺寸说明；[1] 【】这种编号也不是空位
    if (/^[\d\s.:：x×/]+$/i.test(inner)) return whole;
    if (/\d+\s*[:：]\s*\d+/.test(inner)) return whole;
    // 代码里偶尔出现的方括号（数组下标、属性访问）不碰
    if (/^[\d'"`]/.test(inner) || /^\w+\[\d+\]$/.test(inner)) return whole;
    // [NEGATIVE] 是负面提示词的段标记，转成一句人能读的话
    if (/^(negative|avoid|exclude)$/i.test(raw.trim())) return 'Avoid:';
    // 名字：按整词拼接（"structure / landmark" → structure_landmark），
    // 不做硬切——切出来 "toy_figure_designer_obje" 这种残片在界面上没法读。
    const words = inner.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean).slice(0, 3);
    let name = '';
    for (const w of words) {
      const next = name === '' ? w : `${name}_${w}`;
      if (next.length > 26) break;
      name = next;
    }
    if (name === '' || !/^[a-z]/.test(name)) {
      // 拿不到拉丁字母（中文说明、纯符号）：用内容哈希派生唯一名，
      // 不能用 self.size+1 —— 那样不同字段会撞成同一个槽。
      name = `blank_${hashName(inner)}`;
    }
    // 同一个词复用同一个槽：上游把 [PLAYER_NAME] 写了三次，用户只需要填一次
    // 兜底名（blank_xxx）是用内容哈希算的，撞名说明是不同字段，绝不能复用
    if (/^blank_[a-z0-9]+$/.test(name)) {
      let unique = name;
      for (let i = 2; slots.has(unique); i += 1) unique = `${name}_${i}`;
      slots.set(unique, { name: unique, label: labelOf(inner), default: '' });
      return `{{${unique}}}`;
    }

    // 只有「同一个词」才复用同一个空位（[PLAYER NAME] 写两遍）；
    // [PRODUCT 1] / [PRODUCT 2] 是两个不同的东西，不能并。
    const norm = (t2) => String(t2).toLowerCase().replace(/[^a-z0-9]+/g, '');
    const existing = [...slots.values()].find((s2) => norm(s2.label?.en ?? '') === norm(inner));
    if (existing) return `{{${existing.name}}}`;
    for (let i = 2; slots.has(name); i += 1) name = `${name.slice(0, 22)}_${i}`;
    slots.set(name, { name, label: labelOf(inner), default: '' });
    return `{{${name}}}`;
  });
  return { prompt: out, slots: [...slots.values()] };
}

/**
 * 把 `{{x}}` 与 `{{x_2}}` 这类同词干变体并成一个：提示词里统一改成第一个，
 * slots 里只留第一个。词干 = 去标点、去尾随编号后的名字。
 */
export function dedupeSlotNames(prompt, slots) {
  const list = Array.isArray(slots) ? slots : [];
  const byStem = new Map();
  const rename = new Map();
  for (const s of list) {
    // 名字完全相同的才并：同词干不同编号是不同的东西
    if (byStem.has(s.name)) rename.set(s.name, byStem.get(s.name));
    else byStem.set(s.name, s.name);
  }
  if (rename.size === 0) return prompt;
  let out = String(prompt);
  for (const [from, to] of rename) out = out.split(`{{${from}}}`).join(`{{${to}}}`);
  return out;
}

/**
 * 空位没默认值时给一个具体示例。
 * 插件在空位无默认值时会把它自己的名字写进提示词（"a map of country name"），
 * 那样出的图必然是废的；给个像样的示例，用户不填也能出图。
 */
const EXAMPLES = {
  subject: 'a paper crane in mid-flight',
  city_name: 'Lisbon',
  country: 'Portugal',
  country_name: 'Portugal',
  theme: 'the water cycle',
  animal: 'a red fox',
  human: 'a young botanist',
  color: 'deep teal',
  primary_color: 'deep teal',
  accent_color: 'warm terracotta',
  brand_color: 'moss green',
  background_style: 'aged cream paper',
  snack: 'salted caramel popcorn',
  food: 'grilled sardines',
  fruit: 'a ripe fig',
  fruit_name: 'fig',
  part_name: 'the seed cavity',
  player_name: 'A. Moreau',
  landmark_1: 'the old tram bridge',
  landmark_2: 'the hilltop observatory',
  tradition: 'the spring lantern festival',
  nature: 'the tidal salt marsh',
  famous_object: 'a hand-painted tile bench',
  accessory_1: 'a brass compass',
  accessory_2: 'a folded linen map',
  alt_version: 'a night-time version',
};

/** 给空位补上示例默认值；返回新的 slots。 */
export function fillDefaults(slots) {
  return (Array.isArray(slots) ? slots : []).map((s) => {
    if (s.default && String(s.default).trim() !== '') return s;
    const seeded = EXAMPLES[s.name] ?? EXAMPLES[String(s.name).replace(/[_-]?\d+$/, '')];
    if (seeded) return { ...s, default: seeded };
    // 没现成示例：直接用它的标签（中文占位就用中文说明）当默认值，
    // 不要生成 "a classic value" 这种什么都没说的串——那样用户不填就等于没写。
    const zh = String(s.label?.zh ?? '').trim();
    const en = String(s.label?.en ?? '').replace(/_/g, ' ').trim();
    const usable = (zh || en).replace(/^(请填写|填写|例如)[，,：:]?\s*/, '').replace(/^e\.g\.?,?\s*/i, '').trim();
    return { ...s, default: usable === '' || /^(value|the subject)$/i.test(usable) ? 'a simple clean version' : usable.slice(0, 120) };
  });
}

/** 一段预览文本按语言归到 {zh} 或 {en}，各截 200 字。 */
export function summaryOf(text) {
  const s = String(text ?? '').replace(/\s+/g, ' ').trim().slice(0, 200);
  if (s === '') return {};
  const cjk = [...s].filter((ch) => /[\u4e00-\u9fff]/.test(ch)).length / Math.max(1, [...s].length);
  return cjk > 0.3 ? { zh: s } : { en: s };
}

/** 作者：@MrLarus → x:MrLarus；小红书号123 → xiaohongshu:123；其余归到上游仓库。 */
export function authorOf(sourceLabel) {
  const s = String(sourceLabel ?? '').trim();
  if (s === '' || s === '未提供') return 'awesome-gpt-image-2';
  const at = /^@([\w.-]{1,40})$/.exec(s);
  if (at) return `x:${at[1]}`;
  const xhs = /小红书号?\s*([\w.-]{1,40})/.exec(s);
  if (xhs) return `xiaohongshu:${xhs[1]}`;
  if (/^github:|^x:|^xiaohongshu:/.test(s)) return s.slice(0, 80);
  return `awesome-gpt-image-2`;
}

/** 封面：按 image 字段的后缀取（case400 只有 png，拼死 .jpg 会 404）。 */
export function coverOf(kase) {
  const path = String(kase?.image ?? '');
  const ext = /\.(png|jpe?g|webp)$/i.exec(path)?.[1]?.toLowerCase();
  const id = Number(kase?.id);
  if (!Number.isInteger(id) || id <= 0) return undefined;
  return `${CDN}/data/images/case${id}.${ext === 'png' ? 'png' : 'jpg'}`;
}

/**
 * 一条上游案例 → 一个配方。不做合规判定（由 guard 做），做纯映射与清洗。
 * @param {object} kase - data/cases.json 里的一条
 * @param {{now?: number}} [options]
 */
export function recipeFromCase(kase, options = {}) {
  let prompt = String(kase?.prompt ?? '').replace(/\r\n?/g, '\n').trim();
  const notes = [];

  // 双语外壳：中文段够长就留中文，否则留英文（英文段通常更完整），别把整条丢掉。
  if (/^\s*\[中文\]/.test(prompt)) {
    const zh = prompt.replace(/^\s*\[中文\]\s*\n?/, '').split(/\n+\s*\[English\]/)[0].trim();
    const en = prompt.split(/\n+\s*\[English\]\s*\n?/)[1]?.trim() ?? '';
    if (zh.length >= 40) {
      prompt = zh;
      notes.push('kept the Chinese half of a bilingual prompt');
    } else if (en.length >= 40) {
      prompt = en;
      notes.push('kept the English half of a bilingual prompt (the Chinese one was a one-liner)');
    } else if (zh.length >= 20) {
      prompt = zh;
      notes.push('kept the Chinese half of a bilingual prompt');
    }
  }
  // 少数条目正文其实是「案例说明」而不是提示词（"原文未公开，案例目标是…"），这类不能当配方。
  if (/^(原文未公开|案例目标|来源[:：]|说明[:：])/.test(prompt)) {
    throw new Error('the text is a case description, not a prompt');
  }

  // 语言标记本身没有意义，任何位置都去掉（否则会被当成占位符）。
  prompt = prompt.replace(/^[ \t]*\[(中文|English)\][ \t]*\n?/gim, '').trim();

  // 82 条整个是 JSON 的提示词：取出其中的 prompt 字段，其余键作为补充说明。
  const unwrapped = unwrapJsonPrompt(prompt);
  if (unwrapped.unwrapped) {
    prompt = unwrapped.prompt;
    notes.push('unwrapped a JSON prompt');
  }

  // `{argument name="x" default="y"}` 这种上游工坊的占位语法 → `{{x}}`，默认值搬到 slot 上。
  const arg = normalizeArgumentSlots(prompt);
  prompt = arg.prompt;

  // 插件上限 8000 字，超了会静默截断；这里显式截断并记账。
  if (prompt.length > 8000) {
    prompt = prompt.slice(0, 7960).replace(/\s+\S*$/, '').trim();
    notes.push('prompt truncated to the plugin limit');
  }

  const curly = normalizeCurlySlots(prompt);
  prompt = curly.prompt;
  const t = templatize(prompt);
  // 花括号与方括号两条路径各自会造出 "x" 和 "x_2"；合并后再归一一次，
  // 把同词干的变体并成一个空位（原文复述同一个东西时不该让用户填两遍）。
  prompt = dedupeSlotNames(t.prompt, t.slots);
  // 三种占位符来源合并，同名的以 argument 里的默认值为准。
  const slotMap = new Map(arg.slots.map((s) => [s.name, s]));
  for (const s of [...curly.slots, ...t.slots]) if (!slotMap.has(s.name)) slotMap.set(s.name, s);
  let slots = [...slotMap.values()];
  // 只按「名字完全相同」收敛，不做词干合并：
  // product_2 / product_3 是两个不同的产品，硬合并会让用户只能填一个。
  {
    const seenNames = new Set();
    slots = slots.filter((s2) => (seenNames.has(s2.name) ? false : seenNames.add(s2.name)));
  }
  slots = fillDefaults(slots).slice(0, 8);

  const id = `gi2-${kase.id}`;
  const recipe = {
    id,
    title: { zh: String(kase.title ?? '').trim() || titleFrom(prompt) || id },
    // summary 按语言归位：中文界面显示 zh，英文界面显示 en；上游预览是英文时不能塞进 zh，
    // 否则中文面板里会冒出一段英文。
    summary: summaryOf(kase.promptPreview ?? prompt),
    category: CATEGORY_MAP[kase.category] ?? 'illustration',
    tags: [...new Set([...(kase.styles ?? []), ...(kase.scenes ?? [])].map((s) => slugify(s)).filter(Boolean))].slice(0, 6),
    inputs: NEEDS_INPUT.test(prompt) ? [{ name: 'photo', label: { zh: '参考照片', en: 'Reference photo' } }] : [],
    slots: slots,
    prompt: collapseRepeats(t.prompt),
    params: { size: sizeOf(prompt) },
    author: authorOf(kase.sourceLabel),
    cover: coverOf(kase),
  };

  const source = { repo: 'freestylefly/awesome-gpt-image-2', license: 'MIT', author: authorOf(kase.sourceLabel) };
  if (typeof kase.sourceUrl === 'string' && /^https:\/\//.test(kase.sourceUrl)) source.url = kase.sourceUrl;
  recipe.source = source;

  // createdAt 用 caseId 反推，让「新在前」稳定可重复（不用抓取时间，否则每次同步全文变动）。
  recipe.createdAt = 1_795_000_000_000 + (Number(kase.id) || 0) * 60_000;
  if (kase.featured === true) recipe.featured = true;

  return { recipe, notes };
}

/** 排序：featured 先，再按 caseId 倒序（上游最新的在前）。 */
export function orderRecipes(recipes) {
  return recipes.slice().sort((a, b) => {
    const fa = a.featured ? 1 : 0;
    const fb = b.featured ? 1 : 0;
    if (fa !== fb) return fb - fa;
    return Number(String(b.id).replace('gi2-', '')) - Number(String(a.id).replace('gi2-', ''));
  });
}
