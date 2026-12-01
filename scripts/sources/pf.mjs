// TanShilongMario/PromptFill → 配方。
//
// 这个源是四个里唯一「双语且空位默认值现成」的：name{cn,en}、content{cn,en}、
// selections{key:{cn,en}} 三处都成对，所以能直接把中文界面喂中文、英文界面喂英文。
//
// 上游有个坑必须处理：同一个空位在正文里重复出现时（3x3 九宫格里 {{grid_pose}} 写了 9 次），
// selections 用 `grid_pose-0`…`grid_pose-8` 存了 9 个不同取值。不展开的话，插件只认一个
// 空位、用户填一次就九格同姿势；所以这里按出现顺序展开成 grid_pose_1…grid_pose_9。
//
// 另外 4 条是视频模板（type==='video'），插件的图片源不接，直接过滤。

import { needsInput, sizeOf } from '../transform.mjs';
import { cleanText, loadRules } from '../guard.mjs';
import { slugify } from '../recipe-format.mjs';

export const REPO = 'TanShilongMario/PromptFill';
export const LICENSE = 'MIT';

/** 上游中文标签 → 插件 category。 */
export const PF_CATEGORY = {
  人物: 'photo',
  摄影: 'photo',
  产品: 'product',
  卡通: 'illustration',
  图表: 'infographic',
  建筑: '3d',
  游戏: 'illustration',
  影视: 'comic',
  创意: 'illustration',
  设计: 'editorial',
  动作: 'photo',
  宠物: 'photo',
  时尚: 'photo',
  节日: 'editorial',
  自然: 'photo',
  奇幻: 'illustration',
  科幻: 'illustration',
  武侠: 'illustration',
  容器: 'product',
};

/** 上游 4 条视频模板里带 cms-assets.youmind.com 的图；该域在本机不可直连，走公开图片代理。 */
const YOUMMIND = 'cms-assets.youmind.com';

/**
 * img.wjwj.top 的图全库只剩这一张，实测已 404（`404|image/webp|11606`）。
 * 死封面比没有封面更糟：卡片会留一块破图。cover 本来就是可选的，直接不设。
 */
const DEAD_COVER_HOSTS = ['img.wjwj.top'];

/**
 * 上游 tags 是中文类目词，`slugify` 会把它整段吃掉（非 a-z0-9 全删 → 空串），
 * 于是 234 条 tags 全空。插件 searchRecipes 里 tags 权重 4、client.js:2422 的筛选
 * haystack 也含 tags，等于这个源几乎搜不到。所以这里先过一张手写映射表转英文。
 * 键是 `upstream/pf/templates.json` 里出现过的全部 19 个取值（逐一核对，无遗漏）。
 */
export const PF_TAG_MAP = {
  创意: 'creative',
  人物: 'portrait',
  摄影: 'photography',
  卡通: 'cartoon',
  产品: 'product',
  图表: 'infographic',
  建筑: 'architecture',
  游戏: 'game',
  影视: 'cinema',
  节日: 'festival',
  动作: 'action',
  宠物: 'pet',
  时尚: 'fashion',
  武侠: 'wuxia',
  设计: 'design',
  科幻: 'sci-fi',
  自然: 'nature',
  奇幻: 'fantasy',
  容器: 'packaging',
};

/** bestModel → 稳定 tag。上游 6 个取值（`GPT-image-2` 与 `Gpt-image-2` 是同一个模型的大小写变体）。 */
export const PF_MODEL_TAG = {
  'Nano Banana Pro': 'nano-banana-pro',
  'GPT-image-2': 'gpt-image-2',
  'Gpt-image-2': 'gpt-image-2',
  'GPT-image-2.5': 'gpt-image-2-5',
  'GPT-image-2.6': 'gpt-image-2-6',
  'Seedance 2.0': 'seedance-2-0',
};

const SLOT = /\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g;

/** 某个空位在正文里出现几次。 */
function countOf(text, name) {
  let n = 0;
  for (const m of String(text).matchAll(SLOT)) if (m[1] === name) n += 1;
  return n;
}

/**
 * 把重复出现的空位按顺序展开成独立空位：{{grid_pose}} × 9 → {{grid_pose_1}}…{{grid_pose_9}}。
 * 只有 selections 里确实存了 `name-0`…`name-N` 时才展开（否则上游本来就只想让它们一致）。
 * @returns {{text: string, expanded: string[]}}
 */
function expandIndexed(text, selections) {
  const expanded = [];
  const names = [...new Set([...String(text).matchAll(SLOT)].map((m) => m[1]))];
  let out = String(text);
  for (const name of names) {
    const indexed = Object.keys(selections ?? {}).filter((k) => new RegExp(`^${name}-\\d+$`).test(k));
    if (indexed.length < 2) continue;
    const times = countOf(out, name);
    if (times < 2) continue;
    let at = 0;
    out = out.replace(new RegExp(`\\{\\{\\s*${name}\\s*\\}\\}`, 'g'), () => {
      at += 1;
      // 上游有 1 条（tpl_japanese_product_poster）出现 15 次但只存了 1 个索引值：
      // 越界就回落到第 1 个，不造出不存在的默认值。
      const key = `${name}-${Math.min(at - 1, indexed.length - 1)}`;
      const next = `${name}_${at}`;
      expanded.push(next);
      return `{{${next}}}`;
    });
  }
  return { text: out, expanded };
}

/** 取一个 selections 值：按输出语言二选一，另一语言兜底。 */
function selText(entry, lang) {
  if (entry === null || entry === undefined) return '';
  if (typeof entry === 'string') return entry.trim();
  const want = lang === 'zh' ? entry.cn : entry.en;
  const other = lang === 'zh' ? entry.en : entry.cn;
  return String(want ?? other ?? '').trim();
}

/**
 * 有一类 selections 值不是「可填入的值」，而是给用户的操作说明：
 * {"cn":"使用附图中的人物，确保结果与人物一致性","en":"Use character in attachment, ensure consistency"}。
 * 当成默认值会渲染成 "The character is a character in attachment, ensure consistency, with…"。
 */
function isInstruction(text) {
  const s = String(text ?? '').trim();
  if (s === '') return false;
  return /^(?:use|keep|ensure|create|make|generate|maintain|preserve|replace|insert|upload|type|enter|provide|describe|design|draw)\b/i.test(s)
    || /^(?:使用|确保|保持|创建|生成|替换|插入|上传|输入|提供|描述|设计|绘制)/.test(s);
}

/** 只有操作说明、没有可填值的空位：给它一个短标签，默认值交给 fillDefaults。 */
function PERSON_LABEL_ZH(name) {
  return /character|person|human|subject|face/i.test(name) ? '人物' : '内容';
}

function PERSON_LABEL_EN(name) {
  return /character|person|human|subject|face/i.test(name) ? 'Character' : 'Content';
}

/** 封面：cms-assets.youmind.com 在本机 TCP 不可达，经 wsrv.nl 公共图片代理转发。 */
function coverOf(url) {
  const s = String(url ?? '').trim();
  if (!/^https:\/\//.test(s)) return undefined;
  try {
    if (DEAD_COVER_HOSTS.includes(new URL(s).host)) return undefined;
  } catch {
    return undefined;
  }
  if (s.includes(YOUMMIND)) return `https://wsrv.nl/?url=${encodeURIComponent(s)}&w=800`;
  return s;
}

/** 摘要里出现这些字符就说明还带着 markdown / 占位符残渣。 */
const SUMMARY_JUNK = /[{}\[\]|`*#]/;

const cjkOf = (s) => [...s].filter((c) => /[\u4e00-\u9fff]/.test(c)).length;

/** 把 selections 里的默认值填进 {{空位}}，摘要才能读成一句完整的话。 */
// 摘要里出现的品牌/IP 一律交给 guard 处理（Pixar → high-end 3D animation film、Nike →
// athletic-wear），处理不掉（真人、版权角色）就让这一语言不展示摘要，改用结构化兜底句。
// 早先的做法是「看着像专有名词就不填」，结果把「纯白」「欧式古典风格」也换成「某个主题」，
// 141/235 条中文摘要变成填空题。
const GUARD_RULES = loadRules();

function fillBlanks(text, item, lang) {
  // 专有名词默认值（小王子 / SpaceX / Muji…）不填，但直接删掉会让句子断掉
  // （「设计一张与联名的明信片」「《》的经典镜头」）。换成一个中性说法：
  // 句子读得通，也不会把 IP 带进摘要连累整条 recipe。
  const gap = lang === 'zh' ? '某个主题' : 'subject';
  const sel = item.selections ?? {};
  const want = lang === 'zh' ? 'cn' : 'en';
  const other = lang === 'zh' ? 'en' : 'cn';
  return String(text)
    // 5 条上游正文写的是 `{{drink_product: 芬达软饮料罐}}` 这种「带行内默认值」的形态，
    // 插件不认（也不该让摘要里露出花括号），直接填行内默认值。
    .replace(/\{\{\s*[A-Za-z0-9_]+\s*:\s*([^{}]*?)\s*\}\}/g, (_m, dflt) => String(dflt).trim() || gap)
    .replace(SLOT, (_m, name) => {
      const v = sel[name];
      const raw = v && typeof v === 'object' ? String(v[want] ?? v[other] ?? '').trim() : typeof v === 'string' ? v.trim() : '';
      // 操作说明型的值不是可填内容，摘要里会被读成指令，换成中性填充词。
      if (isInstruction(raw)) return gap;
      return raw === '' ? gap : raw;
    });
}

/** 抹掉 markdown 与空位残留，留一句干净文本。 */
function plainText(s) {
  return String(s)
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/\*([^*]+)\*/g, '$1')
    .replace(/`([^`]+)`/g, '$1')
    .replace(SLOT, ' ')
    .replace(/\{\{[^{}]*\}\}/g, ' ')
    // 中文里夹的半角空格要收掉（「渺小的 某主题 与」→「渺小的某主题与」）
    .replace(/(?<=[\u4e00-\u9fff\u3000-\u303f\uff00-\uffef])[ \t]+(?=[\u4e00-\u9fff\u3000-\u303f\uff00-\uffef])/g, '')
    .replace(/\[[^\[\]\n]{1,40}\]/g, ' ')
    .replace(/^[\s,，、;；:.。!?！？)\]】]+/, '')
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/\s+([,.;:!?，。；：！？])/g, '$1')
    .replace(/([,，、;；])\s*(?=[,，、;；])/g, '')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

/** 正文里「哪一段最像在描述这个模板能做什么」：描述类小标题优先，普通行其次，列表项最后。 */
const DESC_LABEL =
  /^(?:scene|description|visual(?:\s+core|\s+focus)?|subject|concept|overview|summary|setting|composition|core|main|画面|场景|视觉核心|视觉焦点|描述|概述|简介|主体|核心|构图|场景描述)$/i;

/**
 * 正文拆成 [{label, body, bullet}]：`###` 标题行丢掉，行内 `**Label:** …` 的标签单独提出来。
 * `label` 用来判断这段是不是「描述类」小标题，`bullet` 让列表项排在后面（列表项常是参数）。
 */
function textBlocks(text) {
  const out = [];
  for (const raw of String(text ?? '').replace(/\r\n?/g, '\n').split('\n')) {
    const line = raw.trim();
    if (line === '' || /^#{1,6}\s/.test(line)) continue;
    const bold = /^\*\*\s*([^*]{1,40}?)\s*[:：]?\s*\*\*\s*[:：]?\s*(.*)$/.exec(line);
    if (bold) {
      if (bold[2].trim() !== '') out.push({ label: bold[1].trim(), body: bold[2], bullet: false });
      continue;
    }
    const bullet = /^(?:\d{1,3}\s*[.、)）]|[-*•])\s*/.test(line);
    out.push({ label: '', body: line.replace(/^(?:\d{1,3}\s*[.、)）]|[-*•])\s*/, ''), bullet });
  }
  return out;
}

/** 这句话能不能直接给人读：清掉占位符后还得是通顺一句，不是角色设定、不是参数清单。 */
function readable(s) {
  if (s === '' || s.length < 24) return false;
  if (/^[,，、;；:.。!?！？)\]]/.test(s)) return false;
  if (/[,，、;；]\s*[,，、;；]/.test(s)) return false;
  if (/\s,/.test(s)) return false;
  if (/[*#`|]/.test(s)) return false; // markdown 残留 = 小标题，不是句子
  if (/^(?:you are\b|you're\b|your goal\b|use your\b)/i.test(s)) return false;
  if (/^(?:请作为|你是一位|你是一名|你的目标|请扮演|作为一位)/.test(s)) return false;
  const cjk = cjkOf(s);
  if (cjk >= 10) return s.replace(/[\u4e00-\u9fff]/g, '').length < cjk * 2;
  return s.split(/\s+/).filter((w) => /[a-z]{2,}/i.test(w)).length >= 6;
}

/** 截到 max 以内，尽量在词/标点边界断开。 */
const DANGLING_TAIL =
  /\s*\b(?:of|for|with|in|on|at|to|by|and|from|into|onto|about|as|the|a|an|its|their|is|are|was|were)\s*$/i;

/** 截到 max 以内：优先切在句末，其次词/标点边界；顺手清掉悬空的介词与冠词。 */
function clipText(s, max) {
  const text = String(s);
  let out = text;
  if (text.length > max) {
    const cut = text.slice(0, max);
    // 句末切点（中英文句号/问叹号后跟空白或行尾），太靠前就不用
    let end = -1;
    for (const m of cut.matchAll(/[.。!！?？](?=\s|$)/g)) end = m.index + m[0].length;
    if (end > max * 0.4) out = cut.slice(0, end);
    else {
      const at = Math.max(cut.lastIndexOf(' '), cut.lastIndexOf('，'), cut.lastIndexOf('、'), cut.lastIndexOf('；'));
      out = at > max * 0.5 ? cut.slice(0, at) : cut;
    }
  }
  out = out.replace(/[,;:，；：]+\s*$/, '').trim();
  // 「…white pearl jewelry and」这种被截断的尾巴读起来像断句，循环剥到稳定
  for (let i = 0; i < 4; i += 1) {
    const next = out.replace(DANGLING_TAIL, '').replace(/[,;:，；：]+\s*$/, '').trim();
    if (next === out) break;
    out = next;
  }
  return out.replace(/[\s,，、;；:：\-–—]+$/, '').trim();
}

/** 双语的正文：先看本语言，缺了才用另一语言兜底（en 缺 2 条）。 */
function bodyOf(item, lang) {
  const want = lang === 'zh' ? 'cn' : 'en';
  const other = lang === 'zh' ? 'en' : 'cn';
  const own = String(item.content?.[want] ?? '');
  if (own.trim() !== '') return own;
  return String(item.content?.[other] ?? '');
}

/** 从正文里榨一句「这个模板能做什么」。榨不出来返回 ''。 */
function proseSummary(item, lang) {
  const gap = lang === 'zh' ? '某个主题' : 'subject';
  const blocks = textBlocks(fillBlanks(bodyOf(item, lang), item, lang));
  const ranked = [];
  for (const b of blocks) {
    const body = plainText(b.body);
    if (!readable(body)) continue;
    const base = DESC_LABEL.test(b.label) ? 0 : b.label === '' && !b.bullet ? 1 : 2;
    // 填了中性占位词（`某个主题`）的句子读起来像填空题，排在没占位词的句子后面：
    // 「为某个主题设计一个古代的名片」不如下一段「展现中式东方美学」像摘要。
    ranked.push({ priority: base + (body.includes(gap) ? 3 : 0), body });
  }
  if (ranked.length === 0) return '';
  ranked.sort((a, b) => a.priority - b.priority);
  return clipText(ranked[0].body, lang === 'zh' ? 170 : 190);
}

const CATEGORY_ZH = {
  photo: '摄影',
  illustration: '插画',
  product: '产品',
  infographic: '图表',
  '3d': '建筑',
  editorial: '编辑设计',
  comic: '影视',
};
const CATEGORY_EN = {
  photo: 'photography',
  illustration: 'illustration',
  product: 'product',
  infographic: 'infographic',
  '3d': '3D',
  editorial: 'editorial',
  comic: 'comic',
};

/** 一条上游模板的双语摘要。 */
export function summaryFor(item, promptCount) {
  const category = PF_CATEGORY[(item.tags ?? [])[0]] ?? 'illustration';
  const model = String(item.bestModel ?? '').trim();
  const out = {};
  for (const lang of ['zh', 'en']) {
    const title = String(item.name?.[lang] ?? '').trim();
    let text = proseSummary(item, lang);
    // 与标题完全相同就等于没写摘要（原来 234/234 都是标题）
    if (text !== '' && text.toLowerCase() === title.toLowerCase()) text = '';
    if (text !== '') {
      // 摘要会被用户看见，也要过一遍门禁：能改写的（Pixar / Nike）就改写，
      // 改不掉（真人、版权角色）就让这一语言不展示，退到下面的结构化兜底。
      const cleaned = cleanText(text, GUARD_RULES);
      text = cleaned.risky ? '' : cleaned.text;
    }
    if (text === '') {
      // 结构化兜底：说清「几个可调参数 / 适用哪个模型 / 适合什么题材」
      text =
        lang === 'zh'
          ? [`${promptCount} 个可调参数`, model ? `适用 ${model}` : '', `适合${CATEGORY_ZH[category]}题材`]
              .filter(Boolean)
              .join(' · ')
          : [model ? `tuned for ${model}` : '', `${CATEGORY_EN[category]} prompt template`, 'fill the blanks to steer it']
              .filter(Boolean)
              .join(' · ');
    }
    if (text.trim() !== '' && !SUMMARY_JUNK.test(text)) out[lang] = text.trim();
  }
  return out;
}

/** 每条模板的 tags：中文类目 → 英文，再补 bestModel 与 template 这类稳定词。 */
export function tagsFor(item) {
  const out = [];
  const push = (v) => {
    const t = slugify(String(v ?? '')).slice(0, 24).replace(/-+$/, '');
    if (t !== '' && !out.includes(t)) out.push(t);
  };
  for (const raw of item.tags ?? []) {
    const key = String(raw).trim();
    // 映射表里没有的（上游以后加了新类目）也尽量救一下：先按原文 slug，
    // 中文救不回来就算了，末尾的 template 兜底保证不为空。
    push(PF_TAG_MAP[key] ?? key);
  }
  const model = String(item.bestModel ?? '').trim();
  if (model !== '') push(PF_MODEL_TAG[model] ?? model);
  push('template');
  return (out.length > 0 ? out : ['template']).slice(0, 6);
}

/** 一条上游模板 → 未过门禁的配方。 */
export function recipeFromTemplate(item) {
  const id = String(item.id ?? '').trim();
  if (id === '') throw new Error('the template has no id');
  if (item.type === 'video' || item.videoUrl) throw new Error('this is a video template, not an image one');

  const notes = [];
  const selections = item.selections ?? {};

  // 主正文用英文版：cn 版中位只有 195 字，en 版 499 字，英文更完整，且模型对英文模板更稳。
  // 中文用户看到的标题/摘要/空位标签仍是中文（name.cn 与 selections.cn）。
  let prompt = String(item.content?.en ?? '').trim();
  if (prompt === '') {
    prompt = String(item.content?.cn ?? '').trim();
    if (prompt !== '') notes.push('used the Chinese body (no English one)');
  }
  if (prompt === '') throw new Error('the template has no body');

  const { text, expanded } = expandIndexed(prompt, selections);
  prompt = text;
  if (expanded.length > 0) notes.push(`expanded ${expanded.length} repeated blanks so each is filled on its own`);

  // 插件上限 8000；上游最长 5990，留个保险
  if (prompt.length > 8000) {
    prompt = prompt.slice(0, 7960).replace(/\s+\S*$/, '').trim();
    notes.push('prompt truncated to the plugin limit');
  }

  const names = [...new Set([...prompt.matchAll(SLOT)].map((m) => m[1]))];
  let slots = names.map((name) => {
    // 展开出来的 grid_pose_3 对应上游 grid_pose-2
    const m = /^(.*)_(\d+)$/.exec(name);
    const direct = selections[name];
    const indexedKey = m && expanded.includes(name) ? `${m[1]}-${Number(m[2]) - 1}` : null;
    const entry = direct ?? (indexedKey !== null ? selections[indexedKey] ?? selections[m[1]] : selections[name]);
    const zh = selText(entry, 'zh');
    const en = selText(entry, 'en');
    // 有一类 selections 值不是「可填入的值」，而是给用户的操作说明：
    // {"cn":"使用附图中的人物，确保结果与人物一致性","en":"Use character in attachment, ensure consistency"}。
    // 直接当 label + default 会渲染成
    // "The character is a character in attachment, ensure consistency, with a confident…"（复核第四轮点到 3 条）。
    // 这种一律只留一个短标签，默认值交给 admit 的 fillDefaults / neutralDefault 补。
    if (isInstruction(en) || isInstruction(zh)) {
      return {
        name,
        label: { zh: PERSON_LABEL_ZH(name), en: PERSON_LABEL_EN(name) },
        default: '',
      };
    }
    return {
      name,
      label: {
        ...(zh !== '' ? { zh: zh.slice(0, 60) } : {}),
        ...(en !== '' ? { en: en.slice(0, 60) } : {}),
      },
      default: en !== '' ? en : zh,
    };
  });
  // 注意别把「上游 selections 里没有这一项」的空位过滤掉：它虽然没默认值（后面
  // admit 的 fillDefaults 会补一个），但正文里那个 {{lighting}} 还在 ——
  // 少了对应的 slot 条目，插件就会按正文反推出第 9 个空位，整条被 8 个的上限拦掉
  // （实测 tpl_photo_grid / tpl_photo_grid_v2 / tpl_fisheye_urban / tpl_pixar_deconstruction 四条）。

  // 超过 8 个空位的 6 条：留下前 8 个（按正文出现顺序，等于上游自己的重点顺序），其余烘成默认值。
  if (slots.length > 8) {
    const keep = slots.slice(0, 8);
    for (const slot of slots.slice(8)) {
      prompt = prompt.split(`{{${slot.name}}}`).join(slot.default || 'a simple variation');
    }
    notes.push(`baked ${slots.length - 8} extra blanks so the template fits 8`);
    slots = keep;
  }

  // tags：上游是中文类目词（`["人物","摄影"]`），slugify 之后全成空串，
  // 于是 234 条 tags 全空 —— 插件 searchRecipes 里 tags 权重 4，等于搜不到。走映射表。
  const tags = tagsFor(item);
  const recipe = {
    id: `pf-${slugify(id.replace(/^tpl_/, ''))}`.slice(0, 48),
    title: {
      ...(item.name?.cn ? { zh: String(item.name.cn).trim() } : {}),
      ...(item.name?.en ? { en: String(item.name.en).trim() } : {}),
    },
    // summary 与 title 分开取：title 是名字，summary 要回答「这个模板能做什么」。
    // 原来是同一句，zh 234/234、en 232/234 与标题逐字相同，卡片正文等于白给。
    summary: summaryFor(item, slots.length),
    category: PF_CATEGORY[(item.tags ?? [])[0]] ?? 'illustration',
    tags,
    // 上游 baseImage 一律是字面量 "optional_base_image"（248/248 都是），等于「可以给，也可以不给」，
    // 不是「必须给」。早先把它当成必需项，结果 234 条全部向用户索图，反而挡住了纯文字就能出图的模板。
    // 只按正文是否真的要图来判。
    inputs: needsInput(prompt) ? [{ name: 'photo', label: { zh: '参考照片', en: 'Reference photo' } }] : [],
    slots,
    prompt,
    // ratio 里的 "3:4 Vertical" / "9:16 Vertical" 这类文字也能被 sizeOf 认出来
    params: { size: sizeOf(`${prompt} ${selText(selections.ratio, 'en')}`) },
    author: String(item.author ?? '').trim() || 'github:TanShilongMario',
    source: {
      repo: REPO,
      url: `https://github.com/${REPO}`,
      license: LICENSE,
      author: 'MarioTan',
    },
  };
  const rawCover = item.imageUrl ?? item.imageUrls?.[0];
  const cover = coverOf(rawCover);
  if (cover) recipe.cover = cover;
  else if (String(rawCover ?? '').includes('img.wjwj.top')) {
    // 这张（pf-mirror-selfie-chibi-clones）实测 404，不设封面但**保留这条模板**：
    // cover 是可选的，比挂一块破图强。notes 记一笔，build-report 里能查到。
    notes.push('dropped a dead cover (img.wjwj.top returns 404)');
  } else notes.push('no usable cover');

  return { recipe, notes };
}

/** 整批转换：按 id 排序让顺序稳定；createdAt 由序号反推。 */
export function recipesFromTemplates(config) {
  const all = Array.isArray(config) ? config : [];
  const skipped = [];
  const out = [];
  const sorted = all.slice().sort((a, b) => String(a.id).localeCompare(String(b.id)));
  for (const [i, item] of sorted.entries()) {
    let built;
    try {
      built = recipeFromTemplate(item);
    } catch (error) {
      skipped.push({ id: item?.id ?? null, reason: `mapping failed: ${error.message}` });
      continue;
    }
    built.recipe.createdAt = 1_797_000_000_000 + i * 60_000;
    out.push(built);
  }
  return { candidates: out, skipped };
}
