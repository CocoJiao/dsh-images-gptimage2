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
export const NEEDS_INPUT = /参考图|参考照片|参考图片|上传的?(照片|图片|图像|图)|我上传的|将(这|我)(张|上传的)?(照片|图片)|原图|this (photo|image|picture)\b|\b(?:the|an?) (?:input|uploaded|attached|provided|reference)[ _-]?(?:[a-z][a-z-]*[ _-])?(?:photo|photos|image|images|picture|pictures|photograph|portrait|portraits|face|faces|logo|logos|subject|subjects|reference|references|selfie|product|products|brand|brands|character|characters|object|objects|item|items|sketch|sketches|drawing|drawings|figure|figures|person|people|vehicle|vehicles|building|buildings|band|word|words|location|outfit|outfits|garment|packaging|bottle|label|recipe|menu|storyboard|doodle|creature|musician|duo|cube|cubes|structure|woman|man|girl|boy|child|dish|city)\b|uploaded (photo|image|picture|portrait|face|logo|reference|subject)|(my|your) uploaded \w+|using the uploaded \w+|使用(上传|参考)|reference[_ ]?(image|photo|picture)\b|添付された|添付|based on the person in|transform (this|the) (photo|image)|using the (attached|provided|uploaded) (photo|image|logo)|(inspired by|based on|same as) (the|these) (provided |uploaded |attached )?(reference|photos?)\b|same appearance as the reference|uploaded (woman|man|girl|boy|person|model|subject)\b|(provided|uploaded|attached) reference photos?\b|\[foto\]|\[your photo|照片里|图中的?(人|女孩|男孩|人物|主角)|@image1/i;

/**
 * 上面那条只管「明确说这是参考图」，还有一类说法同样要用户出图但措辞更绕：
 * "Use uploaded selfie as ONLY face reference"、"Exact uploaded {{bottle_name}} bottle"、
 * "based on the attached logo"、"the person I uploaded"、"reference_mode: strict"。
 * 这些漏掉的话用户点生成会没有任何图可传，所以单独再扫一遍，两条命中任一即算需要参考图。
 */
export const NEEDS_INPUT_LOOSE =
  /\b(?:uploaded|attached|provided)\s+(?:\{\{\s*[A-Za-z0-9_]+\s*\}\}\s+)?(?:selfie|product|logo|bottle|item|face|object|avatar|brand|character|person|figure|design|sketch|drawing|photo|image|picture)\b|\b(?:from|of|in|on|using|use|with)\s+(?:the\s+)?(?:attached|uploaded|provided)\s+(?:image|photo|picture|reference)\b|\buse\s+(?:the\s+)?(?:image|photo|picture)\s+uploaded\b|\bthe person I uploaded\b|"reference_mode"\s*:\s*"strict|\bstrict_identity_match\b|\b(?:user|the)[ _]?(?:uploaded|provided|input)[ _](?:image|photo|picture|selfie|portrait)\b|"source_image"\s*:|"preserve_identity"\s*:\s*true|\b(?:preserve|keep|maintain|retain)\s+(?:the\s+)?(?:face|identity|likeness|facial features)\b[^.]{0,60}\breference\b|\bas\s+in\s+the\s+(?:reference|attached|uploaded|original)\b|\b(?:original|source)\s+(?:photo|image|photograph)\b|(?:上传|参考)(?:产品|商品|物品|图片|照片)|上传的?(?:女性|人物|人|面部|脸|照片|图片)|\binput\s+images?\s*[:\uff1a]|\bimage\s+\d+\s*[:\uff1a]\s*[a-z]+\s+reference\b|\bupload\s+(?:one|a|an|your|the)\s+\w*\s*(?:photo|image|picture)\b|\bupload\s+(?:one|a|an|your|the)\b[^.\n]{0,60}?\b(?:photo|photograph|image|picture|portrait|selfie|original|artwork)\b|\buse\s+(?:the\s+)?(?:character|person|model|face)\s+in\s+(?:the\s+)?attach(?:ment|ed)\b|\bcharacter\s+in\s+attach(?:ment|ed)\b/i;

/**
 * 匹配点前面的这些词说明「别拿参考图做」，不是「要参考图」：
 * "Avoid copying anything from the reference image" 里的 reference image 不算索图。
 * 海报手册那批模板大量在 source_content_to_avoid 里写「不要复刻参考图里的元素」，
 * 不加这层过滤会把它们全变成必须上传（实测 6 条误报）。
 */
// 「别照抄参考图里的某个东西」这类句子和匹配点之间经常隔着一长串并列宾语
// （"Avoid real logos, watermarks, copied source text, … and any direct recreation of the source image."），
// 90 字不够用，所以放宽到 200 字；仍然以句号断句，避免跨句误判。
/**
 * 插件 `LIMITS.prompt=8000`，超了会被静默截断。我们显式截，但要断在句子上：
 * 一刀切到 7960 会切出 "…and any direct recreation of the source" 这种半句话，
 * 而丢掉的那半句往往正是最后的排除项（"no logos"）。
 * 先退到词边界，末尾不在句末标点上就继续往前找最近的句读，最多退到 7400 字。
 * @param {string} prompt
 * @returns {string}
 */
export function truncatePrompt(prompt) {
  const text = String(prompt ?? '');
  if (text.length <= 8000) return text;
  let cut = text.slice(0, 7960).replace(/\s+\S*$/, '').trim();
  const endsWell = (t) => /[.!?;:。！？；：]$/.test(t);
  if (!endsWell(cut)) {
    const tailStart = 7000;
    const window = cut.slice(tailStart);
    const stops = ['. ', '; ', '! ', '? ', '。', '；', '！', '？'];
    let at = -1;
    for (const stop of stops) at = Math.max(at, window.lastIndexOf(stop) + (stop.length === 1 ? 0 : 1));
    // 一句都找不到（比如整段是逗号连写的排除清单）就退到最后一个逗号，总比切在半句话上强。
    if (at < 0) at = window.lastIndexOf(', ') + 1;
    if (at > 0) cut = cut.slice(0, tailStart + at).trim();
  }
  // 别把 `{{slot}}` 切一半：插件认不出半个花括号，会原样漏到用户眼前。
  const open = cut.lastIndexOf('{{');
  if (open > 0 && cut.indexOf('}}', open) === -1) cut = cut.slice(0, open).trim();
  return cut;
}

const INPUT_NEGATION =
  /\b(?:no|not|never|without|avoid|avoids|avoiding|exclude|excluding|except|omit|do not|don't|does not|instead of|replace|replacing|replace all|swap out)\b[^.\n]{0,300}$/i;

// 有些 “reference / source image” 其实在说版式与比例，不是要用户传图：
// 「Main prop or attached object: …」里的 attached object 是画面里的道具；
// 「close to the source image length」是照参考海报的长度排版。
// 海报手册实测有 2 条因此被误判成必须上传。
const UPLOAD_EXEMPT =
  /^attached object\b|\b(?:source|reference) image\s+(?:length|proportions?|aspect|ratio|format|scale)\b/i;

/** 两条规则任一命中就算要参考图。四个源统一走这个，别再各处自己 ||。 */
export function needsInput(prompt) {
  const text = String(prompt ?? '');
  for (const re of [NEEDS_INPUT, NEEDS_INPUT_LOOSE]) {
    // 这两条规则没有 g 标志，exec 不会前进，所以按源码复制一份带 g 的来扫全部命中位置。
    const scan = new RegExp(re.source, `${re.flags.replace(/[gy]/g, '')}g`);
    let m;
    while ((m = scan.exec(text))) {
      // 否定词和匹配点之间可能隔着一长串并列宾语，160 字不够，取 260 字再判。
      const before = text.slice(Math.max(0, m.index - 260), m.index);
      // 从命中点往后取一段判断，因为豁免词常紧跟其后（"source image length"）。
      const around = text.slice(m.index, m.index + 56);
      if (UPLOAD_EXEMPT.test(around)) {
        if (m.index === scan.lastIndex) scan.lastIndex += 1;
        continue;
      }
      if (!INPUT_NEGATION.test(before)) return true;
      if (m.index === scan.lastIndex) scan.lastIndex += 1;
    }
  }
  return false;
}

// 插件只认三个尺寸，所以比例最终要落到「竖 / 横 / 方」三选一。
const RATIOS = new Set([
  '16:9', '9:16', '1:1', '4:5', '5:4', '3:4', '4:3', '3:2', '2:3', '2:1', '5:2', '3:1', '21:9', '6:9', '9:6',
]);

function orientationOf(token) {
  const [a, b] = token.split(':').map(Number);
  if (a === b) return 'S';
  return a > b ? 'L' : 'P';
}

const sizeFor = (orientation) => (orientation === 'S' ? '1024x1024' : orientation === 'L' ? '1536x1024' : '1024x1536');

/**
 * 从提示词里读比例，落到插件认的三个尺寸之一。
 *
 * 早先的实现是 `if (portrait) return 竖版` 一句话排队，实测有两类错：
 *  ① "studio portrait of a woman" / "horizontal and readable text" 讲的是题材和排版，被当成画幅；
 *  ② 正文写了 "Aspect Ratio: 4:5" 却因为前面出现 "landscape" 被判成横版。
 * 现在分四层，越明确的越优先。
 */
export function sizeOf(prompt) {
  let p = String(prompt ?? '');
  // "For landscape 16:9, ..." / "For 9:16 …" 是分情况说明，不是这一条的画幅。
  p = p.replace(/\b[Ff]or\s+(?:a\s+)?(?:landscape|portrait|vertical|horizontal|square)?\s*\d{1,2}\s*[:：]\s*\d{1,2}[^.;\n]*/g, ' ');

  // 第 1 层：带明确语境的比例（aspect ratio / --ar / AR – / format: / ratio: / 比例 / 画幅 / 尺寸）。
  const strong =
    /(?:aspect[\s_-]*ratio|--ar|\bAR\b\s*[–—:-]|format|ratio|比例|画幅|尺寸)\s*[:：=]?\s*(\d{1,2})\s*[:：x×]\s*(\d{1,2})/gi;
  for (const m of p.matchAll(strong)) {
    const token = `${Number(m[1])}:${Number(m[2])}`;
    if (RATIOS.has(token)) return sizeFor(orientationOf(token));
  }

  // 第 2 层：裸比例，取出现最多的那个（并列时取先出现的）。
  const counts = new Map();
  for (const m of p.matchAll(/\b(\d{1,2})\s*[:：]\s*(\d{1,2})\b/g)) {
    const token = `${Number(m[1])}:${Number(m[2])}`;
    if (!RATIOS.has(token)) continue;
    counts.set(token, (counts.get(token) ?? 0) + 1);
  }
  if (counts.size > 0) {
    let best = null;
    for (const [token, n] of counts) if (best === null || n > counts.get(best)) best = token;
    return sizeFor(orientationOf(best));
  }

  // 第 3 层：中文方向词。
  if (/竖版|竖向|竖构图/.test(p)) return '1024x1536';
  if (/横版|横向|横构图/.test(p)) return '1536x1024';

  // 第 4 层：英文方向词，必须紧挨着画幅类名词才算（"horizontal and readable" 讲的是排版）。
  const FORMAT_WORD = '(?:format|orientation|aspect|ratio|canvas|layout|composition|paper|page)';
  const SHAPE_WORD = '(?:vertical|horizontal|landscape|portrait|square)';
  const near = new RegExp(
    `\\b${SHAPE_WORD}\\b\\s*${FORMAT_WORD}\\b|\\b${FORMAT_WORD}\\b\\s*[:：=—-]?\\s*\\b${SHAPE_WORD}\\b|` +
      '\\b(?:vertical|horizontal)\\s+(?:poster|banner|video|image|picture|frame|composition|strip|panel)\\b|' +
      '\\blandscape\\s+(?:poster|banner|video|image|picture|frame|composition|shot|view)\\b',
    'i',
  );
  const hit = near.exec(p);
  if (hit) {
    if (/square/i.test(hit[0])) return '1024x1024';
    if (/horizontal|landscape/i.test(hit[0])) return '1536x1024';
    return '1024x1536';
  }
  return '1024x1536';
}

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

/**
 * 按词边界截到 `max` 字以内。上游的方括号占位经常是整句列举
 * （`[wooden bathhouses, steam rising from natural hot springs, stone lanterns, ...]`），
 * 硬 `slice(0, 60)` 会断在 `st`、`ca`、`tr` 这种半个词上 —— 而这个标签在
 * 没有更好来源时会直接当空位默认值写进提示词，必须读得通。
 */
function clipAtWord(text, max) {
  const t = String(text).trim();
  if (t.length <= max) return t;
  const cut = t.slice(0, max);
  const space = Math.max(cut.lastIndexOf(' '), cut.lastIndexOf('，'), cut.lastIndexOf('、'), cut.lastIndexOf(','));
  const head = (space > max * 0.5 ? cut.slice(0, space) : cut).replace(/[\s,;:，、；：.\-–—]+$/, '');
  return head || cut.trim();
}

/** 空位标签：中文进 zh，英文进 en。 */
function labelOf(text) {
  const t = String(text).trim().replace(/\s+/g, ' ');
  if (t === '') return { en: 'value' };
  if (/[\u4e00-\u9fff]/.test(t)) {
    return { zh: clipAtWord(t, 60), en: clipAtWord(t.replace(/[\u4e00-\u9fff，。：、]/g, ''), 60) || 'value' };
  }
  return { en: clipAtWord(t, 60) };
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
  // subject 在绝大多数模板里是「Subject: {{subject}}」「portrait of {{subject}}」的人/角色位，
  // 之前给的是 "a paper crane in mid-flight"，塞进人像模板就成了「portrait of a paper crane」。
  subject: 'a woman in her early thirties',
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
  // 上游大量模板直接用占位名当标签，兜底逻辑会把 "BRAND NAME" 原样写进提示词
  // （用户不填时提示词里就出现占位名），所以常见的名字在这里给一个具体示例。
  brand_name: 'Lantern & Loom',
  brand: 'Lantern & Loom',
  brand_slogan: 'made slowly, kept long',
  product: 'a matte ceramic mug',
  product_name: 'Riverstone',
  product_type: 'a ceramic mug',
  product_setup: 'one mug centred on a stone slab',
  object: 'a weathered brass key',
  item: 'a folded linen map',
  element: 'a paper crane in mid-flight',
  background: 'a sunlit studio wall',
  background_color: 'soft warm grey',
  bg_color: 'soft warm grey',
  floor_color: 'pale oak',
  city: 'Porto',
  location: 'a rooftop in Porto',
  setting: 'a sunlit studio',
  character: 'a young botanist',
  character_name: 'Mira',
  character_description: 'a young botanist in a linen overshirt',
  person: 'a young botanist',
  person_name: 'A. Moreau',
  persone: 'a young botanist',
  profession: 'a ceramicist',
  gender: 'a woman in her thirties',
  facial_expression: 'a calm half-smile',
  pose: 'standing with arms crossed',
  doing_action: 'leaning against the railing',
  outfit: 'a linen overshirt',
  clothing: 'a linen overshirt',
  landmark: 'the old tram bridge',
  landmark_name: 'the old tram bridge',
  building_type: 'a brick warehouse',
  building_name: 'The Foundry',
  room: 'a reading nook',
  surface: 'raw concrete',
  wildlife: 'a red fox',
  vehicle: 'a small delivery van',
  vehicle_name: 'the morning ferry',
  stadium: 'a riverside ballpark',
  logo: 'a simple circular monogram',
  logo_description: 'a simple circular monogram',
  colors: 'deep teal and warm sand',
  primary_colors: 'deep teal and warm sand',
  style: 'editorial minimal',
  cta: 'Order today',
  tagline: 'made slowly, kept long',
  text: 'MADE SLOWLY',
  word: 'BLOOM',
  name: 'Riverstone',
  username: '@studio.notes',
  material: 'brushed aluminium',
  material_concept: 'recycled paper',
  number: '3',
  ratio: '4:5',
  ingredient: 'smoked paprika',
  ingredients: 'smoked paprika, sea salt, olive oil',
  dish: 'grilled sardines',
  dish_name: 'grilled sardines',
  food_name: 'grilled sardines',
  food_item: 'grilled sardines',
  descriptor: 'quiet and unhurried',
  routine: 'a slow morning',
  liquid: 'clear water',
  lighting: 'soft window light',
  // 第二批：三个新源里实际出现的空位名，逐个按正文语境给具体示例。
  // 这类位置塞一句通用话（"a simple clean version"）读出来就是病句
  // （"standing full-body" 变成 "a simple clean version standing full-body"），
  // 所以宁可写死一个合语境的例子，也不给通用兜底。
  feature: 'a sharp cheekbone and a single gold earring',
  scenery: 'harbour skyline',
  primary_landmark: 'the cathedral spire',
  secondary_landmark: 'the old clock tower',
  local_vehicle: 'tram',
  historical_event: 'the first moon landing',
  historical_moment: 'the first moon landing',
  role: 'a museum curator',
  era: 'the 1920s',
  period: 'the 1920s',
  start_era: 'the 1890s',
  modern_era: 'the 2020s',
  color_theme: 'muted terracotta',
  color_description: 'a soft gradient from sand to teal',
  brand_identity: 'a quiet, tactile ceramics studio',
  brand_element: 'a fine halftone grain',
  layout: 'a staggered',
  insert_recipe_link: '也可以把这道菜的分步做法补在页面下方。',
  constellation_en: 'ORIONIS',
  game_title: 'STARFALL',
  a: 'B',
  background_setting: 'a windswept coastal cliff',
  automatic_derivation_rules: 'Follow these rules automatically:',
  composition_rules: 'Keep one clear focal point.',
  visual_quality: '- Fine film grain, no plastic sheen',
  typography_system: 'Use one condensed grotesque in two weights.',
  signature_requirement: 'Keep the signature small and hand-drawn.',
  verified_badge: '\u2713',
  animals: 'a red fox and a heron',
  packaging_feature: 'a foil-stamped box sleeve',
  limited_edition_detail: 'a numbered certificate card',
  female_guest: 'a woman in her thirties',
  architect: 'A. Moreau',
  subject_scene: 'a ceramicist at a wheel in a sunlit studio',
  ratio_composition: '9:16 hero plus a 4:5 detail crop',
  a_theme: 'coastal foraging',
  show: 'a fantasy series',
  complementary_objects: 'a folded linen napkin',
  product_description: 'a matte ceramic mug',
  ingredient_bits: 'scattered sea salt flakes',
  topic: 'the water cycle',
  pattern_type: 'diamond lattice',
  celebrity: 'a young actress',
  yoyoyo: 'Yoyoyo',
  product_category: 'ceramics',
  person_type: 'a ceramicist',
  shell: 'the aluminium shell',
  display: 'the glass display',
  frame: 'the titanium frame',
  mainboard: 'the circuit board',
  battery: 'the battery pack',
  nature_element: 'a river delta',
  urban_life_element: 'a morning market stall',
  iconic_transport: 'a red double-decker bus',
  room_type: 'a reading room',
  insert_product_here: 'a matte ceramic mug',
  product_here: 'a matte ceramic mug',
  landscape_2: 'the terraced rice fields',
  landscape_3: 'the salt flats',
  detail_1: 'a tram crossing the bridge',
  detail_2: 'a market hall',
  detail_3: 'a hilltop observatory',
  actual_product_inside: 'a pair of earbuds',
  gaze_direction: 'looking just past the lens',
  provenance_summary: 'first owner in Turin, 1962',
  shape: 'oval',
  liquid_type: 'cold sparkling water',
  adjective: 'blueprint',
  pose_description: 'standing three-quarter, arms relaxed',
  game: 'a fantasy RPG',
  organ: 'heart',
  person_description: 'a ceramicist with cropped grey hair',
  doodle_concept: 'a paper boat',
  key_features: 'the hands and forearms',
  city_transport_type: 'tram',
  platform_type: 'sheltered platform',
  iconic_landmark: 'the cathedral spire',
  structural_element_1: 'the steel columns',
  structural_element_2: 'the glass facade',
  structural_element_3: 'the cantilevered roof',
  worker_scene: 'two workers in hi-vis vests',
  material_element: 'brushed stainless steel',
  extra_detail: 'a crane arm',
  plant_1: 'a fern',
  plant_2: 'a magnolia branch',
  instructions: 'Follow these instructions',
  instructions_for_imagen: 'Follow these instructions',
  subject_toggle: 'a ceramicist',
  structure: 'hollow cast',
  material_truth: 'oxidised brass',
  age_or_scale: 'around forty years old',
  food_type: 'a layered sponge cake',
  cake_type: 'a layered sponge cake',
  bread_type: 'dark rye',
  oil_type: 'olive oil',
  status_message: 'minor delays',
  country_flag: 'the flag of Portugal',
  iconic_landmarks: 'the cathedral spire and the old tram bridge',
  describe_object_textures: 'cracked glaze and brushed metal',
  surface_detail: 'hairline scratches',
  component_detail: 'a coil and a magnet',
  west: 'the American West',
  united_kingdom: 'the United Kingdom',
  greenwich: 'Greenwich',
  your_word: 'BLOOM',
  insert_description: 'a woman in a linen overshirt',
  partner: 'Halden',
  feature_1: 'the storm flap',
  feature_2: 'the taped seams',
  feature_3: 'the chest pocket',
  detail: 'the storm flap',
  expression_1: 'a calm half-smile',
  accessories_1: 'a brass compass',
  meal_plan: 'a week of high-protein lunches',
  hoodie: 'SLOW MORNING',
  premium_hoodie: 'SLOW MORNING',
  associated_keyword: 'TERRACE',
  target_audience: 'urban commuters',
  scene: 'a coastal village on a cliff',
  scene_or_memory: 'a summer afternoon by the river',
  car: 'a small red hatchback',
  products: 'ceramic cups and linen napkins',
  washing_machine: 'a front-loading washing machine',
  famous_structure: 'the old tram bridge',
  your_cocktail: 'a smoked citrus highball',
  furniture_1: 'a low oak bench',
  activity_1: 'someone folding linen',
  design_element: 'a paper pendant lamp',
  human_moment: 'a child drawing at the table',
  industry: 'ceramics',
  travelers: 'two hikers',
  month: 'March',
  natural_wonder: 'the salt flats',
  exhibition_type: 'a ceramics retrospective',
  display_objects: 'a row of glazed bowls',
  pod_structure: 'a low plinth',
  movie_scene: 'a quiet street at dawn',
  description: 'the first moon landing',
  urban_retail_type: 'a corner coffee bar',
  signage_type: 'small wayfinding signs',
  informational_signage: 'small wayfinding signs',
  structural_frame: 'an exposed steel frame',
  japanese_onsen_village: 'a hot-spring village',
  geographic_feature: 'a river delta',
  fine_details: 'contour lines and footpaths',
  characters: 'a young botanist',
  product_container: 'a frosted glass jar',
  maker: 'Mira Okafor',
  hours: '12',
  icon: 'a knight',
  category: 'Clothing',
  key_breakthrough: 'the first successful flight',
  year_or_inventor: '1903, the Wright brothers',
  athletic_wear_original: 'a simple geometric emblem',
  name_or_nickname: 'MIRA OKAFOR',
  environment: 'a quiet coastal road',
  signature_design_detail: 'a slim chrome side vent',
  signature_relic: 'a brass compass',
  kashmir: 'Kashmir',
  kashmir_valley: 'the Kashmir valley',
  waterfront: 'the harbour waterfront',
  your_description: 'a ceramicist in a linen overshirt',
  describe_your_idea: 'a matte ceramic mug',
  insert_product_description: 'a matte ceramic mug',
  insert_landscape: 'the salt flats',
  insert_structure: 'the old tram bridge',
  perfume_bottle_design: 'a frosted glass bottle with a brass cap',
  melbourne_cricket_stadium: 'a cricket ground',
  timepiece: 'a steel chronograph',
  complication: 'a chronograph',
  world_a: 'a sunlit coastal town',
  world_b: 'the same town at night in the rain',
  algeria: 'Algeria',
  dubai: 'Dubai',
  paris: 'Paris',
  iconic_scene: 'the lighthouse at dusk',
  main_body: 'the torso',
  parrot: 'a scarlet macaw',
  orange: 'a blood orange',
  atmospheric_element: 'drifting haze',
  blank_1qoj: '\u5084\u665a\u7684\u9006\u5149',
  blank_1qoj_2: '\u5b89\u9759\u800c\u5e26\u70b9\u6000\u65e7',
  blank_1qoj_3: '\u4e0d\u8981\u51fa\u73b0\u4efb\u4f55\u54c1\u724c\u6807\u5fd7',
  character_companion: 'a small red fox',
  toy_companion: 'a small felt fox',
  background_scene: 'a sunlit studio wall',
  collab_theme_b: 'a coastal ceramics studio',
  company: 'a ceramics studio',
  sticker_core: 'a glazed teacup',
  sticker_decor: 'tiny stars',
  fashion_deconstruct: 'a deconstructed trench coat',
  flower_type: 'white ranunculus',
  image: 'a sleeping cat',
  foto: 'a sleeping cat',
  // 「用你上传的图」这类空位：这些位置在正文里各不相同（"using {{x}} as the identity
  // reference"、"with the {{x}},"、"the person from {{x}}"），所以默认值必须是**不带冠词**
  // 的名词短语，否则会写出 "with the the uploaded photo"。
  // 这些空位名本身就是普通词，兜底会写出 "voice if it were a character" /
  // "a plain neutral object" 这种读不通的话（复核第四轮点到 8 处），逐个给示例。
  voice: 'a warm low narration voice',
  platform: 'a short-video platform',
  logo_design: 'a simple monogram logo',
  background_elements: 'soft geometric shapes',
  brand_name_ex: 'Lantern & Loom',
  a_sports_car: 'a red sports car',
  social_media: 'a social-media feed',
  street_film_photography: 'grainy street film photography',
  character_originality: 'an original character',
  // 下面这些是「上游把方括号占位名烘进正文」时最常被烘掉的十几个名字。
  // 之前它们查不到示例，一律落到 "a plain neutral object" 兜底，
  // 成品里出现过 "illustration of a plain neutral object"、"holding a clear glass
  // with a plain neutral object" 这种读不通的句子（复核第四轮点到 8 条）。
  brand_logo_description: 'a small geometric emblem',
  gesture: 'one hand raised, palm open',
  gesture_1: 'one hand raised, palm open',
  gesture_2: 'both hands resting on the table',
  gesture_3: 'arms relaxed at the sides',
  expression: 'a calm half-smile',
  expression_1: 'a calm half-smile',
  expression_2: 'a confident neutral gaze',
  expression_3: 'a soft grin',
  accessories: 'a thin gold chain and small hoop earrings',
  accessories_1: 'a thin gold chain and small hoop earrings',
  accessories_2: 'a canvas tote and a wristwatch',
  accessories_3: 'a wide-brim hat and sunglasses',
  vibe: 'warm and understated',
  vibe_1: 'warm and understated',
  vibe_2: 'cool and graphic',
  vibe_3: 'sunny and candid',
  key_spec: 'a 6.1-inch display and a 48-hour battery',
  spec: 'a 6.1-inch display and a 48-hour battery',
  spec_1: 'a titanium frame',
  spec_2: 'a 48-megapixel main camera',
  spec_3: 'a 4,800 mAh battery',
  icon_description: 'a minimal line icon of a leaf',
  micro_text_1: 'COLD PRESSED',
  micro_text_2: '250 ml',
  micro_text_3: 'BATCH No. 04',
  background_color_tone: 'a warm off-white',
  background_description: 'a seamless warm grey backdrop',
  elemental_setting: 'a cool misty morning',
  construction_detail: 'an exposed steel joint',
  natural_elements: 'driftwood and dry grasses',
  symbolic_loads: 'a compass and a folded map',
  textural_detail: 'coarse linen grain',
  material_details: 'brushed aluminium and matte glass',
  // 不能预填域名：它会被原样印进画面（`The URL example.com in the bottom left corner`）。
  // 给一句「这里有一行小字」的说法，让用户自己替换。
  brand_website: 'a small wordmark line',
  upload_your_image: 'your photo',
  user_photo: 'the person in your photo',
  attached_input_image: 'the supplied photo',
  face_from_reference: 'face in the reference photo',
  image_uploaded: 'character in your photo',
  reference_image: 'your photo',
  input_image: 'your photo',
  uploaded_image: 'your photo',
  // 上游把「大类名」直接写成方括号占位并原样当默认值（[MOVIE/SHOW]、[BUILDING / STRUCTURE]），
  // 不填时正文里就出现斜杠串（"the iconic scene from movie/show"）。逐个给一个像样的例子。
  math_concept_topic: 'the Pythagorean theorem',
  structure_landmark: 'the Kew Gardens palm house',
  part_slice_segment: 'a cut cross-section',
  japanese_korean: 'trendy',
  desserts_foods: 'macarons and matcha cakes',
  arrows_motion_indicators: 'into the centre of the frame',
  process_concept: 'how a bill becomes a law',
  fruit_branch_plant: 'a fig branch with leaves',
  building_structure: 'a modernist civic library',
  style_architect_period: 'late modernist, 1968',
  accessory_styling: 'a thin gold chain and small hoop earrings',
  shape_form_factor: 'a squat cylindrical jar',
  shape_number_symbol: 'the number 5',
  shelter_canopy: 'a curved glass canopy',
  floral_symbolic_objects: 'dried palm fronds and seed pods',
  movie_show: 'a classic adventure film',
  routine_process_habits: 'morning routines',
  insert_wall_building: 'whitewashed plaster wall',
  car_model_variant: 'a 1970s grand tourer',
  www_meigen_ai: 'a small wordmark line',
  choose_woman: 'a woman in her early thirties',
  inner_world_system: 'a tiny night city',
  character_story: 'a cautious night-shift nurse',
  flavor_sauce_type: 'sesame-chilli oil',
  vegetables_chilies_garnish: 'spring onions, chilli flakes and sesame seeds',
  country_name_planet: 'Japan',
  ground_platform_type: 'a polished concrete plinth',
  canopy_roof_structure: 'a flat timber canopy',
  age_era: 'mid-century',
  culture_context: '1950s Japanese domestic life',
  terrain_structure: 'layered sediment ridges',
  cap_lid: 'a brushed gold cap',
  foil_ink_embossing: 'gold foil lettering',
  animal_type_s: 'small birds',
  positions_actions: 'in a loose circle',
  technique_tradition_origin: 'hand-thrown stoneware, Japan',
  landmark_area: 'the old harbour',
  pose_action_1: 'mid-stride walking',
  origin_preparation: 'slow-roasted, Sicily',
  interior_exterior_elements: 'a staircase and a small courtyard',
  weather_atmosphere: 'cool overcast dusk light',
  sun_sunset: 'sunset skies',
  buttons_controls: 'The buttons and dials',
  edges_corners: 'The edges and corners',
  surface_details_logos: 'Surface details',
  ports_joints: 'The ports and seams',
  machine_device: 'a vintage film camera',
  brand_type_industry: 'skincare',
  insert_band_album: 'a 1970s folk-rock album',
  city_neighborhood: 'Lisbon\u2019s Alfama',
  composition_angle: 'a low three-quarter angle',
};

/**
 * 名字里没登记示例时，按后缀猜一个具体值。
 * 上游有一批模板把占位名直接当标签用，标签照抄进提示词就等于让模型看见
 * "BRAND NAME" 这几个字，所以宁可给一个通用的具体示例。
 */
const SUFFIX_EXAMPLES = [
  [/(?:^|_)(?:ratio|aspect)$|^(?:ratio|format|dimension|output_format)$/, '4:5'],
  // 颜色词常跟在形容词后面（"soft pastel {{fruit_color}} color palette"），
  // 带冠词就会写出 "pastel a warm neutral tone"，所以这一项故意不带冠词。
  [/(?:^|_)(?:color|colors|colours|colour|palette)$|color$/, 'warm neutral tone'],
  [/(?:^|_)(?:name|names|title|titles)$/, 'Aster & Elm'],
  [/(?:^|_)(?:text|headline|headline_text|subtitle|caption|caption_text|copy|ad_copy|slogan|tagline|motto)$/, 'MADE SLOWLY'],
  [/(?:^|_)(?:style|styles|aesthetic|look)$/, 'editorial minimal'],
  [/(?:^|_)(?:number|count|age|year|years|price|quantity)$/, '3'],
  [/(?:^|_)(?:location|city|place|country|destination|region|address)$/, 'Porto'],
  [/(?:^|_)(?:expression|emotion|mood|feeling|vibe)$/, 'a calm half-smile'],
  [/(?:^|_)(?:ingredient|ingredients|food|dish|meal|flavor|flavour|fruit|vegetable)$/, 'grilled sardines'],
  [/(?:^|_)(?:material|materials|surface|texture|finish)$/, 'brushed aluminium'],
  [/(?:^|_)(?:light|lighting|light_source)$/, 'soft window light'],
  [/(?:^|_)(?:animal|animals|wildlife|creature|creatures)$/, 'a red fox'],
  [/(?:^|_)(?:character|person|people|figure|subject|model|portrait)$/, 'a young botanist'],
  [/(?:^|_)(?:outfit|clothing|wardrobe|garment|wear)$/, 'a linen overshirt'],
  [/(?:^|_)(?:pose|action|activity|doing)$/, 'standing with arms crossed'],
  [/(?:^|_)(?:brand|product|logo|item|object|prop)$/, 'Lantern & Loom'],
];

export function guessDefault(name) {
  const key = String(name ?? '').toLowerCase();
  for (const [re, value] of SUFFIX_EXAMPLES) if (re.test(key)) return value;
  return '';
}

/** 给空位补上示例默认值；返回新的 slots。 */
const flat = (v) => String(v ?? '').trim().toLowerCase().replace(/[\s_-]+/g, ' ');

/** 变量名式的空位名（brand_name / BRAND NAME / productName）当默认值没有意义。 */
function isVariableName(name) {
  const raw = String(name ?? '');
  return /[_-]/.test(raw) || /[A-Z]/.test(raw) || /^[a-z]+[A-Z]/.test(raw) || raw.split(/\s+/).length > 1;
}

// 默认值点名了品牌/IP 时要用一个中性值替换。以前一律换成 "a classic example"，
// 结果 "Photographic subject: a classic example" / "Arrange … a classic example" 只是
// 换了个病句。这里按空位名取现成示例（game_title → STARFALL），取不到再让调用方兜底。
export function neutralDefault(name) {
  const seeded = EXAMPLES[name] ?? EXAMPLES[String(name).replace(/[_-]?\d+$/, '')];
  if (seeded) return seeded;
  const guessed = guessDefault(name);
  return guessed || '';
}

export function fillDefaults(slots) {
  return (Array.isArray(slots) ? slots : []).map((s) => {
    // 上游常把空位名直接写成默认值（{argument name="animals" default="animals"}），
    // 这等于用户不填时提示词里出现占位名，所以和「没有默认值」一样处理。
    // 例外：单小写单词当默认值时往往是有意义的值（{argument name="west" default="west"}、
    // {argument name="paris" default="paris"}），照原样保留。
    const sameAsItsName = s.default && flat(s.default) === flat(s.name);
    const seeded = EXAMPLES[s.name] ?? EXAMPLES[String(s.name).replace(/[_-]?\d+$/, '')];
    // 同名默认值一律当作「没填」——但 EXAMPLES 里有的名字优先换成人写好的示例，
    // 这样 {argument name="animals" default="animals"} 不会原样留在正文里。
    if (s.default && String(s.default).trim() !== '' && !(sameAsItsName && (isVariableName(s.name) || seeded))) return s;
    if (seeded) return { ...s, default: seeded };
    // 标签经常就是空位名本身（"BRAND NAME"），照抄等于把占位名写进提示词，
    // 所以先按名字的后缀猜一个具体值，再退回标签。
    const guessed = guessDefault(s.name);
    if (guessed) return { ...s, default: guessed };
    const zh = String(s.label?.zh ?? '').trim();
    const en = String(s.label?.en ?? '').replace(/_/g, ' ').trim();
    const usable = (zh || en).replace(/^(请填写|填写|例如)[，,：:]?\s*/, '').replace(/^e\.g\.?,?\s*/i, '').trim();
    const sameAsName = usable.toLowerCase().replace(/[\s_-]+/g, ' ') === String(s.name).toLowerCase().replace(/[\s_-]+/g, ' ');
    // 兜底：EXAMPLES 与后缀表都没收录的名字。
    // 单小写单词（role / era / west / paris）留着当值读起来通顺（"set in the west"）；
    // 变量名式的（brand_name / product_here）留名字等于把占位名写进提示词，所以换成
    // 一个中性但读得通的短语。之前这里用的是 "a simple clean version"，实测在
    // "A {{n}} standing full-body" 里会变成 "A a simple clean version standing…"，
    // 所以改成名词短语，让它至少能挂在介词/名词位置上。
    const plainWord = /^[a-z]+$/.test(String(s.name));
    const fallback = plainWord ? String(s.name) : 'a plain neutral object';
    // 上游有些值是整段说明（"wooden bathhouses, steam rising from natural hot springs, st"），
    // 直接 slice(0,120) 会断在半个词上。退到词边界，至少读得成一句。
    let value = usable;
    if (value.length > 120) {
      const cut = value.slice(0, 120);
      const space = cut.lastIndexOf(' ');
      value = (space > 60 ? cut.slice(0, space) : cut).replace(/[\s,;:.-]+$/, '');
    }
    return { ...s, default: usable === '' || sameAsName || /^(value|the subject)$/i.test(usable) ? fallback : value };
  });
}

/**
 * 把上游三种占位写成「人话」，好让摘要读得通：
 *   {argument name="k" default="v"} → v（没有默认值就用 k 的可读形式）
 *   {{k}}                            → 交给调用方（那里有 slots 表）
 *   [SOMETHING]                      → 原样保留，由 admit 侧按 slots 填
 * 必须在截断之前做 —— 200 字切在占位中间时，`{argument name="background col` 这种
 * 半截串任何正则都匹配不到，只能原样漏给用户（终审 B1 报了 69 条）。
 */
export function unplacehold(text) {
  return String(text ?? '').replace(
    // 上游有些条目整段是 JSON 字符串，引号在里面被多转义了一层（`name=\"x\"`），
    // 所以引号两侧允许出现反斜杠。
    /\{argument\s+name\s*=\s*\\?"([^"\\]{1,40})\\?"(?:\s*(?:,|\s)\s*default\s*=\s*\\?"([^"\\]{0,300})\\?")?\s*\}/g,
    (whole, name, fallback) => {
      const own = String(fallback ?? '').trim();
      if (own !== '') return own;
      return String(name).trim().replace(/[_-]+/g, ' ') || 'a subject';
    },
  );
}

/**
 * 上游的 promptPreview 自己就是截断过的，可能停在占位符中间：
 * `…reading {argument name="background color" de`。这种半截串任何完整匹配都匹配不到，
 * 只能按「未闭合就整段切掉」处理（终审 B1 的 69 条里大部分是这个形态）。
 */
export function dropBrokenPlaceholders(text) {
  return String(text ?? '')
    .replace(/\{argument\s[^{}\n]{0,160}$/g, '')
    .replace(/\{\{[A-Za-z0-9_]{0,40}$/g, '')
    .replace(/\[[A-Z][A-Z0-9 _/&-]{0,40}$/g, '')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

/**
 * 上游有 200 多条把整段 JSON 当成「预览」给我们，直接塞进摘要就是
 * `{ "type": "…", "background": "" }` 这种读不出画面的东西（还带着空引号）。
 * 这里只挑语义字段的字符串值拼成一句；挑不到就原样返回。
 */
export function jsonProse(text) {
  const source = String(text ?? '').trim();
  if (!/^[{[]/.test(source)) return source;
  // 预览串常被上游截断在 JSON 中间（`{ "prompt": "Vertical poster …` 没有闭合引号），
  // 键值对匹配不到就退一步：把 JSON 外壳（`{`、`"key":`、引号）剥掉，剩下的就是正文。
  const shell = (value) =>
    String(value)
      .replace(/^[{[]+\s*/, '')
      .replace(/^(?:\\?"[A-Za-z_ \u4e00-\u9fff]{2,24}\\?"\s*:\s*)+/, '')
      .replace(/^\\?"/, '')
      .replace(/\\?"\s*[}\]]*$/, '')
      // 剥完外壳若还夹着 `", "下一段键，取第一段就够（它通常是被截断的那句正文）。
      .replace(/\\?"\s*,\s*\\?"[A-Za-z_ \u4e00-\u9fff]{2,24}\\?"\s*:.*$/s, '')
      .replace(/\s{2,}/g, ' ')
      .trim();
  const wanted = /^(?:title|name|subject|main_subject|object|scene|description|prompt|style|image_style|type|theme|aesthetic|composition|setting)$/i;
  const found = [];
  const keys = [];
  // 上游把 JSON 再转义一层（`\"title\": \"…\"`），引号两侧允许反斜杠。
  // 值上限给到 320 字：`scene` / `description` 动辄两三百字，卡在 140 会让
  // 整条只剩一个 `title`，凑不满两段就退回原文（实测 44 条全都卡在这）。
  const re = /\\?"([A-Za-z_]{2,24})\\?"\s*:\s*\\?"([^"\\]{6,320})\\?"/g;
  let m;
  while ((m = re.exec(source)) !== null) {
    if (!wanted.test(m[1])) continue;
    const value = m[2].trim();
    if (value === '' || found.some((v) => v.toLowerCase() === value.toLowerCase())) continue;
    found.push(value);
    keys.push(m[1].toLowerCase());
    if (found.length >= 3) break;
  }
  // 语义键一个都没命中（字段名是 `image_type` / `相机参数` 这种）时，
  // 退一步：不看键名，只挑「读起来像一句话」的值（含空格、20 字以上、不是纯参数）。
  if (found.length === 0) {
    // 整段正文当成一个字符串值塞在 `"prompt": "…"` 里时长度可到一两千字，
    // 这里不设 320 上限（截断留给 summaryOf），否则整条又会退回原文。
    const any = /\\?"([^"\\]{20,1600})\\?"/g;
    let q;
    while ((q = any.exec(source)) !== null) {
      const value = q[1].trim();
      if (!/\s/.test(value)) continue;
      if (/^(?:[\d.]+|[A-Z0-9 _/-]{4,})$/.test(value)) continue;
      if (/^\s*(?:https?:|\{)/.test(value)) continue;
      if (found.some((v) => v.toLowerCase() === value.toLowerCase())) continue;
      found.push(value);
      if (found.length >= 2) break;
    }
    if (found.length === 0) return shell(source) || source;
    return found.join(' — ');
  }
  // 只有一个字段时，`title` 本身就够用（"WHISPERS OF SPRING"），
  // 但 `type` 这种技术标签读不出画面，宁可原样返回交给后面兜底。
  // 注意判的是**键名**：`title` 这类键的值本身读得出画面，
  // `resolution` / `aspect_ratio` 这类键的值（"4K ultra HD"）不是。
  // 只有一个字段时，只有「这个字段本身就在描述画面」才用它的值：
  // `style` 的值（"layered paper-cut illustration …"）读得出画面，
  // `resolution` 的值（"4K ultra HD"）读不出，宁可原样返回交给后面兜底。
  if (found.length === 1) {
    const semantic = /^(?:title|name|subject|main_subject|object|scene|description|prompt|style|image_style|theme|aesthetic|composition|setting)$/;
    return semantic.test(keys[0]) ? found[0] : shell(source) || source;
  }
  return found.join(' — ');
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
    prompt = truncatePrompt(prompt);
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
    summary: summaryOf(jsonProse(dropBrokenPlaceholders(unplacehold(kase.promptPreview ?? prompt)))),
    category: CATEGORY_MAP[kase.category] ?? 'illustration',
    tags: [...new Set([...(kase.styles ?? []), ...(kase.scenes ?? [])].map((s) => slugify(s)).filter(Boolean))].slice(0, 6),
    inputs: needsInput(prompt) ? [{ name: 'photo', label: { zh: '参考照片', en: 'Reference photo' } }] : [],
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
