// jau123/nanobanana-trending-prompts → 配方。
//
// 这个源的特点与案例库不同：它没有标题（1446/1446 全空），但每条带社交热度
// （likes / views / rank）。所以这里做三件案例库没做的事：
//   1) 标题从提示词首句现取；
//   2) 按 likes 降序排，并把它写进 stats.votes —— 面板的社区排序就是按 votes 排的，
//      这样面板里的顺序与上游热度榜一致，而不是靠数组顺序碰运气；
//   3) createdAt 用上游发布日反推，新条目自然排在前面。
//
// 许可：LICENSE 正文是 CC BY 4.0（GitHub 认成 NOASSERTION），署名义务照做，写 MeiGen.ai。

import {
  needsInput,
  dedupeSlotNames,
  fillDefaults,
  normalizeArgumentSlots,
  normalizeCurlySlots,
  sizeOf,
  summaryOf,
  templatize,
  unwrapJsonPrompt,
  truncatePrompt,
} from '../transform.mjs';
import { titleFrom } from '../recipe-format.mjs';

export const REPO = 'jau123/nanobanana-trending-prompts';

// 实测 404 且重试无效的上游图片（`images.meigen.ai/tweets/<id>/0.jpg`）。
const DEAD_COVER_IDS = new Set(['2011823507932659844']);
export const LICENSE = 'CC-BY-4.0';

/** 上游 6 个类目 → 插件 category。 */
export const JAU_CATEGORY = {
  Photography: 'photo',
  'Illustration & 3D': 'illustration',
  'Product & Brand': 'product',
  'Food & Drink': 'photo',
  'Poster Design': 'editorial',
  'UI & Graphic': 'editorial',
};

/**
 * 标题：上游 100% 没有 title，只能从正文现取。直接取首句会踩两个坑：
 *   "9：16竖版高端极简…" → 取到 "9"
 *   "1. 宏观风格与媒介…"   → 取到 "1"
 * 所以先剥掉比例/序号前缀，再取第一个像标题的短语；仍然太短就继续往后取，
 * 最后才退回作者名。中文 4 字、英文 2 个词算够用。
 */
// 标题最短多长才肯交付：太短的短语在面板上等于没标题（"Present a clear"）。
const MIN_TITLE = 24;

export function titleOf(prompt, minLength = 0, avoid = null) {
  let s = String(prompt ?? '').replace(/\r\n?/g, '\n').replace(/[ \t]{2,}/g, ' ').trim();
  // 标题里不能带占位符与 JSON 外壳：`{{object}}` → `object`、`[LANDMARK]` → `LANDMARK`。
  // 有些正文整段是 JSON（unwrap 没认出来的那种），开头的 `{ "resolution": "8K"` 也不能当标题。
  //    方括号占位整段删掉（保留文字会得到 "brand name The name of the brand" 这种半句话）。
  s = s.replace(/\{\{\s*[A-Za-z0-9_]+\s*\}\}/g, ' ').replace(/\[([^\[\]]{1,60})\]/g, ' ');
  //    有一个大字符串被整个存成一行的形态（开头就是 `"A hyperrealistic ...`），去掉外层引号。
  if (/^\s*"[^"]{20,}/.test(s)) s = s.replace(/^\s*"/, '').replace(/",?\s*$/, '');
  //    整段 JSON 的提示词（约 500 条）不能靠正则猜：直接解析，按语义键拼一个标题。
  const fromJson = jsonTitle(s);
  if (fromJson) s = fromJson;
  else if (/^[{[]/.test(s)) {
    const quoted = s.match(/"(?:description|prompt|scene|subject)"\s*:\s*"([^"]{20,})"/i);
    s = quoted ? quoted[1] : s.replace(/^[{[]\s*"[^"]*"\s*:?\s*/,'');
  }
  // 去掉开头的「角色设定」与「出图指令」——这些是给模型的话，不是这条提示词是什么。
  // 面板上 "Create ONE final image A clean 3×3 …" 读起来像没写完。
  s = s.replace(/^\s*(?:please\s+)?(?:create|generate|make|produce)\s+(?:one|a|an|the)?\s*(?:single\s+)?(?:final\s+)?(?:image|picture|photo|illustration|artwork)\s*[:.,-]?\s*/i, '');
  // 模板正文以 `{{author_name}} Act as a …` 开头时，填进去的示例人名会顶在标题最前面
  // （"A Moreau Act as a high-end sports graphic designer"）——名字本身不带信息，去掉再取标题。
  s = s.replace(/^\s*(?:[A-Z]\.?\s+)?[A-Z][a-z]+(?:\s+[A-Z][a-z]+)?\s+(?=Act\s+as\b)/, '');
  // 开头的比例（9:16 / 4:5 / 16:9 vertical）与序号（1. / 2、/ - 3）
  s = s.replace(/^\s*\d{1,2}\s*[:：]\s*\d{1,2}\s*(?:vertical|horizontal|竖版|横版|square|方图)?[\s,，.。:：-]*/i, '');
  s = s.replace(/^\s*(?:\d{1,3}\s*[.、)）]|[-*•])\s*/, '');
  s = s.replace(/^\s*#{1,6}\s*/, '');
  // 占位符删掉后常留下悬空的介词与重复词（"of with" / "a of"），清一遍再当标题
  const flat = s
    .replace(/\s+/g, ' ')
    //    只收「两个介词连排」（"of with" / "in for"）：介词后面跟冠词是正常英文
    //    （"flat lay on a table"），不能动。
    .replace(/\b(of|for|with|in|on|at|to|by)\s+(?=(of|for|with|in|on|at|to|by)\b)/gi, '')
    .replace(/\s+\b(of|for|with|in|on|at|to|by|and|the|a|an)$/i, '')
    .replace(/^\s*\b(of|for|with|in|on|at|to|by|and)\b\s*/i, '')
    .replace(/\s{2,}/g, ' ')
    .trim();
  // 全是「占位符留下的空壳」的短语不能当标题：`brand name`、`the name of the brand`、
  // 纯大写变量、以及 `Create one final image` 这种没有信息量的发布指令。
  //    注意纯大写那条不能带 i：带了 i 就等于匹配任意 3 个字，把整库都判死。
  // 插件对标题的上限是 60 字，切到 40 会有一大半标题以省略号结尾（"…storyboard grid" 全都看不全）。
  // 能整句放下的就整句放；放不下的在词边界切到 56，尽量不在半个词上断。
  // 一句话装不进 59 字时，先在逗号/分号/破折号处断 —— 断在逗号上的短语本身是完整的，
  // 不用再挂省略号；实在找不到标点才退到词边界加 `…`。实测只按词边界切，1286 条里
  // 有 1041 条以省略号收尾，面板上一片 `…` 比长一行难看得多。
  // 标题里不该出现「表单标签」——`Goal: Generate a single, minimalist` 是给模型的任务说明，
  // 不是这条提示词画的是什么。只剥开头这一个词，正文里的 goal 不动。
  const dropLabel = (t) => String(t).trim().replace(/^(?:goal|task|objective|instructions?|prompt|note)\s*[:：]\s*/i, '');
  // 标题开头的祈使动词也是给模型的话（"Generate a single, minimalist…"）。
  // 剥掉之后剩下的名词短语才是这条提示词画的是什么；太短就不剥，免得剥成空。
  const dropLead = (t) => {
    const v = String(t).trim();
    const m = /^(?:please\s+)?(?:generate|create|make|produce|draw|design|render)\s+(?:one|a|an|the)?\s*(?:single\s+)?(?:final\s+)?(?:image|picture|photo|illustration|artwork|poster)?\s*(?:of|for|showing|featuring|with)?\s+([\s\S]+)$/i.exec(v);
    if (!m) return v;
    const rest = m[1].trim();
    if ([...rest].length < MIN_TITLE) return v;
    return rest.charAt(0).toUpperCase() + rest.slice(1);
  };
  const shortenTitle = (t) => {
    const v = dropLead(dropLabel(t));
    if ([...v].length <= 59) return v;
    const cut = [...v].slice(0, 58).join('');
    const mark = Math.max(cut.lastIndexOf(', '), cut.lastIndexOf('; '), cut.lastIndexOf(' — '), cut.lastIndexOf(' - '));
    if (mark >= MIN_TITLE) return cut.slice(0, mark).replace(/[\s,.;:—–-]+$/, '');
    const space = cut.lastIndexOf(' ');
    return `${(space > 24 ? cut.slice(0, space) : cut).replace(/[\s,.;:—–-]+$/, '')}…`;
  };
  const hollow = /(?:brand|person|product|company|character)\s+name|name\s+of\s+the|^the\s+name\b|^create\s+(?:one|a|an)\s+(?:single\s+)?(?:final\s+)?(?:image|picture|photo|poster)\s*$/i;
  const looksLikeVariable = (t) => /^[A-Z0-9 _-]{3,}$/.test(t.trim());
  const good = (t) => {
    const v = t.trim();
    // minLength 让调用方在「两篇提示词首句一样」时往后多拼一段，
    // 否则同模板不同题材的卡片会在面板上挤成一排同名（实测 42 组）。
    if (minLength > 0 && v.length < minLength) return false;
    if (v === '' || hollow.test(v) || looksLikeVariable(v)) return false;
    // 残留花括号/引号/方括号说明这是 JSON 或占位符碎片，不能当标题
    if (/[{}"\[\]]/.test(v)) return false;
    // 结尾挂着介词（"Create an infographic image of"）是切句留下的半口气
    if (/\b(of|for|with|in|on|at|to|by|and|the|a|an)$/i.test(v)) return false;
    t = v;
    const cjk = [...t].filter((ch) => /[\u4e00-\u9fff]/.test(ch)).length;
    // 中文够 6 字、英文够 3 个实词才算一条能看的标题；"A raw" / "画像生成" 这类
    // 继续往后拼，宁可长一点也不要在面板上显示一个残句。
    if (cjk > 0) return cjk >= 6 || t.length >= 10;
    return t.split(' ').filter((w) => /[a-z]/i.test(w)).length >= 3;
  };
  // 先按标点切短语，逐段加长，直到够长
  // 只用句号/问号/叹号/换行切句 —— 之前把逗号也当边界，`Present a clear, 45° top-down
  // isometric miniature 3D cartoon diorama of …` 会在逗号处断成 "Present a clear"，
  // 拿 3 个词就通过了好标题判据，面板上于是出现 5 张都叫 "present a clear" 的卡片。
  const parts = flat.split(/[。.!?！？\n]/).map((p) => p.trim()).filter(Boolean);
  // 开头常是「说明自己是什么」的空壳段（"The name of the brand."、"Goal: Generate a single…"），
  // 把它拼进 acc 会让 hollow 判据永远成立（判据测的是整段），于是整条退化成类目兜底。
  // 所以这类段落直接跳过，从第一段有信息量的开始累积。
  const boringPart = (t) => hollow.test(t) || /^(?:goal|task|objective|instructions?|note|input\s+variable|the\s+name\s+of)/i.test(t.trim()) || t.trim().length < 3;
  let acc = '';
  for (const part of parts) {
    if (boringPart(part)) continue;
    acc = acc === '' ? part : `${acc} ${part}`;
    // 短语太短就先不交付，继续往后拼：面板上一排 "Present a clear" 比长一行难看得多。
    if (acc.length >= MIN_TITLE && good(acc)) {
      const candidate = shortenTitle(acc);
      // 截断后可能和同组另一条撞成一模一样（"Present a clear, 45° top-down isometric miniature 3D…"
      // 六条模板只有一个字不同），撞了就继续往后拼，把区别那段带出来。
      if (!avoid || !avoid.has(candidate.toLowerCase())) return candidate;
    }
    if (acc.length > 60) break;
  }
  const fromPrompt = titleFrom(flat);
  if (fromPrompt && good(fromPrompt) && !(avoid && avoid.has(fromPrompt.toLowerCase()))) return fromPrompt;
  return '';
}

/**
 * 整段 JSON 的提示词怎么取标题：按「最像题目的键」优先，拼两三个短语就够。
 * 实测 529 条 JSON 提示词里 subject/style/description/scene 覆盖最好。
 */
function jsonTitle(text) {
  const t = String(text ?? '').trim();
  if (!t.startsWith('{')) return '';
  let doc;
  try {
    doc = JSON.parse(t);
  } catch {
    // 上游有一批 JSON 本身是坏的（少逗号、末尾多逗号，实测 299 条里占多数）。
    // 解析不了就按行抓「键: 值」，比放弃更好。
    const lines = t.split(/\n+/);
    const parts = [];
    // 技术参数不能当标题（分辨率/比例/清晰度这些每条都有，等于没说）
    const technical = /^(resolution|aspect_ratio|quality|sharpness|contrast|format|type|version|seed|model|size|width|height|camera|lens|fps)$/i;
    for (const line of lines) {
      const m = /^\s*"([a-z_]+)"\s*:\s*"([^"]{3,200})"/i.exec(line);
      if (m && !technical.test(m[1]) && /[a-z]{2}/i.test(m[2])) parts.push(m[2]);
      if (parts.length >= 2) break;
    }
    if (parts.length > 0) return parts.join(' — ').replace(/\s+/g, ' ').slice(0, 120);
    // 不是对象而是「一个大字符串」的 JSON
    const str = /^\s*"([^"]{20,})"/.exec(t);
    return str ? str[1].slice(0, 120) : '';
  }
  if (!doc || typeof doc !== 'object') return '';
  const flat = [];
  const walk = (node, depth) => {
    if (depth > 4 || node === null) return;
    if (typeof node === 'string') return;
    if (Array.isArray(node)) {
      for (const item of node.slice(0, 20)) if (typeof item === 'string') flat.push(item);
      return;
    }
    for (const [key, value] of Object.entries(node)) {
      if (typeof value === 'string' && value.trim() !== '') flat.push(`${key}: ${value.trim()}`);
      else walk(value, depth + 1);
    }
  };
  walk(doc, 0);
  const pickKey = (keys) => {
    for (const k of keys) {
      const hit = flat.find((line) => line.toLowerCase().startsWith(`${k}:`));
      if (hit) return hit.slice(k.length + 1).trim();
    }
    return '';
  };
  const parts = [
    pickKey(['title', 'name', 'headline']),
    pickKey(['subject', 'main_subject', 'character', 'product']),
    pickKey(['description', 'scene', 'prompt', 'master_prompt_content']),
    pickKey(['style', 'image_style', 'art_style']),
  ]
    .map((v) => v.replace(/\s+/g, ' ').trim())
    .filter((v) => v !== '' && v.length >= 3 && !/^[{[]/.test(v));
  const seen = new Set();
  const uniq = parts.filter((v) => (seen.has(v) ? false : seen.add(v)));
  return uniq.join(' — ').slice(0, 120);
}

/**
 * 摘要：插件的卡片正文（client.js:2402 把 summary 当正文渲染，client.js:2222 还拿它画分享图），
 * 所以必须是给人读的一句话，不能是正文前缀 —— 否则用户看到的是 `{"image_type": "photograph"`。
 *
 * 上游正文三种形态都要处理：
 *   1) 整段 JSON（含坏 JSON）→ 按语义键挑描述类叶子，拼一两句；
 *   2) 散文 → 跳过 markdown 标题行/只有小标题的行，按句子取第一段有实义的；
 *   3) 「前言 + JSON」（`Gemini Nano Banana Pro\n\nPrompt:\n\n{...}`）→ 前言与 JSON 各取一次再拼。
 * 中英分流仍交给 transform.mjs 的 summaryOf（按 CJK 比例归 {zh}/{en}）。
 * 两路都榨不出可读文本就返回 {}，不把原文硬塞进去。
 */

/** JSON 里这些键是技术参数（分辨率、比例、清晰度），拿来当摘要等于什么都没说。 */
const SUMMARY_TECH =
  /^(resolution|aspect_ratio|ratio|quality|sharpness|contrast|format|file_format|type|task_type|version|seed|model|size|width|height|camera|lens|fps|noise|artifacts|motion_freeze|lighting_quality|background_color|hex|color_hex|opacity|batch_size|grid_layout|output|medium|engine|renderer|negative_prompt|weights|steps|cfg)$/i;

/** 摘要里出现这些字符就说明还带着 JSON / markdown / 占位符残渣。 */
const SUMMARY_JUNK = /[{}\[\]|`]/;

/** 抹掉 markdown、占位符与切句剩下的悬空介词，留一句干净的文本。 */
function plainText(s) {
  return String(s)
    .replace(/\r\n?/g, '\n')
    .replace(/\{\{\s*[A-Za-z0-9_]+\s*\}\}/g, ' ')
    .replace(/\[[^\[\]\n]{1,60}\]/g, ' ')
    .replace(/[*_`>]+/g, ' ')
    .replace(/#+/g, ' ')
    .replace(/[{}[\]|]/g, ' ')
    .replace(/\s+/g, ' ')
    .replace(/\b(of|for|with|in|on|at|to|by|and)\s+(?=(of|for|with|in|on|at|to|by|and)\b)/gi, '')
    .replace(/\s*\b(?:of|for|with|in|on|at|to|by|and|from|into|onto|about|as|its|their|the|a|an)\s*([,.;:，。；：])/gi, '$1')
    .replace(/\s+([,.;:!?，。；：！？])/g, '$1')
    .replace(/([,;:，；：])\1+/g, '$1')
    .replace(/^[\s,，。.、:：;；!！?？\-–—·]+/, '')
    // 删掉空位/截断后句尾常剩下一个悬空介词（"…characters from"），读起来像断句
    .replace(/\s*\b(?:of|for|with|in|on|at|to|by|and|from|into|onto|about|as|the|a|an|its|their)\s*([,.;:，。；：])\s*$/i, '$1')
    .replace(/[\s,，、;；:：\-–—]+$/, '')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

const summaryCjk = (s) => [...s].filter((c) => /[\u4e00-\u9fff\u3040-\u30ff]/.test(c)).length;

/** 一句有没有「实义」：中日韩够字，或者英文够词够长；占位符删完剩下的空壳不算。 */
function hasSubstance(s) {
  if (s === '' || SUMMARY_JUNK.test(s)) return false;
  if (summaryCjk(s) >= 12) return true;
  return s.split(/\s+/).filter((w) => /[a-z]{2,}/i.test(w)).length >= 4 && s.length >= 24;
}

/** 截到 max 以内，尽量在词/标点边界断开。 */
const DANGLING_TAIL =
  /\s*\b(?:of|for|with|in|on|at|to|by|and|from|into|onto|about|as|the|a|an|its|their|is|are|was|were)\s*$/i;

/** 截到 max 以内，尽量在词/标点边界断开；顺手清掉截断处剩下的悬空介词/冠词。 */
function clipWords(s, max) {
  const text = String(s);
  if (text.length > max) {
    const cut = text.slice(0, max);
    const at = Math.max(cut.lastIndexOf(' '), cut.lastIndexOf('，'), cut.lastIndexOf('、'), cut.lastIndexOf('；'));
    s = (at > max * 0.5 ? cut.slice(0, at) : cut).replace(/[\s,，、;；:.。]+$/, '').trim();
  } else s = text;
  let out = String(s).replace(/[,;:，；：]+\s*$/, '').trim();
  // 一次跑不干净：「… sitting at a」去掉尾冠词后还留着悬空的 at，循环到稳定为止。
  for (let i = 0; i < 4; i += 1) {
    const next = out.replace(DANGLING_TAIL, '').replace(/[,;:，；：]+\s*$/, '').trim();
    if (next === out) break;
    out = next;
  }
  return out.replace(/[\s,，、;；:：\-–—]+$/, '').trim();
}

/**
 * JSON 形态的正文怎么取摘要：把所有字符串叶子按「像不像描述」打分，
 * 描述类键（description/scene/concept/prompt…）优先，其次主体，最后才是任意叶子。
 * @returns {string} 抽不出可读句子时返回 ''
 */
function jsonSummary(raw) {
  const t = String(raw ?? '').trim();
  let doc = null;
  try {
    doc = JSON.parse(t);
  } catch {
    doc = null; // 上游有一批坏 JSON（缺逗号/尾逗号），走下面的退化分支
  }
  if (doc === null || typeof doc !== 'object') {
    const loose = [];
    for (const line of t.split(/\n+/)) {
      const m = /^\s*"([a-z_]{2,30})"\s*:\s*"([^"]{20,400})"/i.exec(line);
      if (!m || SUMMARY_TECH.test(m[1])) continue;
      const v = plainText(m[2]);
      if (hasSubstance(v)) loose.push(v);
      if (loose.length >= 2) break;
    }
    return loose.join(' — ');
  }
  const leaves = [];
  const walk = (node, path, depth) => {
    if (depth > 6 || node === null) return;
    if (typeof node === 'string') {
      const v = plainText(node);
      if (v !== '') leaves.push({ path, value: v });
      return;
    }
    if (typeof node !== 'object') return;
    if (Array.isArray(node)) {
      for (const item of node.slice(0, 20)) walk(item, path, depth + 1);
      return;
    }
    for (const [k, v] of Object.entries(node)) {
      const key = String(k).toLowerCase();
      // 技术参数不参与摘要，但里面的嵌套对象（composition / lighting 之类）还要进去
      if (typeof v === 'string' && SUMMARY_TECH.test(key)) continue;
      walk(v, path === '' ? key : `${path}.${key}`, depth + 1);
    }
  };
  walk(doc, '', 0);
  const score = (leaf) => {
    let n = 0;
    if (/(description|scene|narrative|concept|story|prompt|visual|composition)/.test(leaf.path)) n += 5;
    if (/(subject|character|product|object|person|hero|main)/.test(leaf.path)) n += 3;
    if (/(style|mood|setting|lighting|environment)/.test(leaf.path)) n += 1;
    if (hasSubstance(leaf.value)) n += 2;
    return n + Math.min(leaf.value.length, 120) / 120;
  };
  const ranked = leaves.slice().sort((a, b) => score(b) - score(a));
  const picked = ranked.filter((l) => hasSubstance(l.value)).slice(0, 2);
  if (picked.length > 0) return picked.map((l) => l.value).join(' — ');
  return ranked.length > 0 ? ranked[0].value : '';
}

/**
 * 散文形态的正文怎么取摘要：丢掉 markdown 标题行、只有小标题的行（`**Scene:**`）、
 * 行首编号（`1.` `2、` `- `），按句切开后取第一段够长够实义的句子。
 * @returns {string} 抽不出时返回 ''
 */
function proseSummary(raw) {
  const lines = String(raw ?? '')
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)
    .filter((l) => !/^#{1,6}\s/.test(l))
    .filter((l) => !/^\*{1,2}[^*]{1,60}\*{1,2}[:：]?\s*$/.test(l))
    .filter((l) => !/^([-*•]\s+)?\*{0,2}[^*]{1,50}\*{0,2}[:：]\s*$/.test(l));
  const segments = lines
    .join('\n')
    .split(/(?<=[.!?。！？;；])\s*|\n+/)
    .map((seg) => plainText(seg.replace(/^(?:\d{1,3}\s*[.、)）]|[-*•])\s*/, '')))
    .filter(Boolean);
  let acc = '';
  for (const seg of segments) {
    if (seg.length >= 40 && hasSubstance(seg)) return acc !== '' && hasSubstance(`${acc} ${seg}`) ? `${acc} ${seg}` : seg;
    acc =
      acc === ''
        ? seg
        : /[\u4e00-\u9fff0-9]$/.test(acc) && /^[\u4e00-\u9fff]/.test(seg)
          ? `${acc}${seg}`
          : `${acc} ${seg}`;
    if (acc.length >= 40 && hasSubstance(acc)) return acc;
    if (acc.length > 320) break;
  }
  return hasSubstance(acc) ? acc : '';
}

/** 一条上游提示词的摘要（仍未分中英）。 */
export function summaryText(raw) {
  const t = String(raw ?? '').trim();
  if (t === '') return '';
  let out = /^[{[]/.test(t) ? jsonSummary(t) : '';
  if (out === '') {
    // JSON 不一定从头开始：「Gemini Nano Banana Pro\n\nPrompt:\n\n{...}」这种前言 + JSON
    const at = /(?:^|\n)\s*([{[])/.exec(t);
    if (at) {
      const lead = proseSummary(t.slice(0, at.index));
      const json = jsonSummary(t.slice(at.index + at[0].length - 1));
      out = json !== '' ? (hasSubstance(lead) ? `${lead} — ${json}` : json) : '';
    }
  }
  if (out === '') out = proseSummary(t);
  const clean = clipWords(plainText(out), 200);
  return hasSubstance(clean) ? clean : '';
}

const num = (v) => {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
};

/** 一条上游推文 → 未过门禁的配方。 */
export function recipeFromPrompt(item) {
  const id = String(item.id ?? '').trim();
  if (!/^\d{6,}$/.test(id)) throw new Error('the entry has no usable id');
  const raw = String(item.prompt ?? '').replace(/\r\n?/g, '\n').trim();
  if (raw === '') throw new Error('the entry has no prompt');

  const notes = [];
  // 有一批提示词整段是 JSON（含 master_prompt 之类），取正文更稳。
  const unwrapped = unwrapJsonPrompt(raw);
  let prompt = unwrapped.prompt;
  if (unwrapped.unwrapped) notes.push('unwrapped a JSON prompt');

  // 方括号占位（[BRAND NAME]/[COLOR]/[OBJECT]，323 条）与零星的单花括号占位。
  const curly = normalizeCurlySlots(prompt);
  prompt = curly.prompt;
  const template = templatize(prompt);
  prompt = template.prompt;
  let slots = [...curly.slots, ...template.slots].filter((s, i, arr) => arr.findIndex((o) => o.name === s.name) === i);
  slots = fillDefaults(slots);

  // 上游有 20 条空位超过 8 个（最多 21 个）。多出来的不删模板，直接烤成示例值：
  // 用户能改的仍是前 8 个最关键的，其余保留原文里已经足够具体的说明。
  if (slots.length > 8) {
    const keep = slots.slice(0, 8);
    for (const slot of slots.slice(8)) {
      prompt = prompt.split(`{{${slot.name}}}`).join(slot.default || 'a simple variation');
    }
    notes.push(`baked ${slots.length - 8} extra blanks so the template fits 8`);
    slots = keep;
  }
  prompt = dedupeSlotNames(prompt, slots);

  // 插件上限 8000 字会静默截断；这里显式截断并记账（12 条超限）。
  if (prompt.length > 8000) {
    prompt = truncatePrompt(prompt);
    notes.push('prompt truncated to the plugin limit');
  }

  // 摘要从「上游原文」里取，不从处理后的 prompt 取：prompt 已经过空位归一、超长截断与
  // 多余空位烘焙，开头常常只剩 `{{subject}} …`，而摘要要的是整段里最像描述的那句。
  const category = JAU_CATEGORY[item.categories?.[0]] ?? 'illustration';
  const likes = num(item.likes);
  const views = num(item.views);
  const date = /^\d{4}-\d{2}-\d{2}$/.test(String(item.date ?? '')) ? String(item.date) : '';

  // 取标题时必须用「空位已填上默认值」的正文：直接拿模板去取标题，占位符被删掉
  // 会留下 `of a in , with a expression` 这种空洞（成品里 5 条标题读成
  // "A simple illustration of an in with an expression"）。
  const filledPrompt = String(prompt).replace(/\{\{\s*([A-Za-z][A-Za-z0-9_]*)\s*\}\}/g, (whole, name) => {
    const slot = (slots ?? []).find((s2) => s2.name === name);
    return slot?.default ? String(slot.default) : whole;
  });
  const recipe = {
    id: `jw-${id}`,
    // 上游没有标题；取提示词首句，太短或全是符号时退回类目兜底。
    // 兜底不能写作者名：上游有一批作者叫 "Zara"，过门禁时被改写成 "a fashion house"，
    // 于是 6 条卡片标题全都成了 "a fashion house · Photography"。
    // 作者本来就会单独显示在卡片上，标题里只留类目 + 序号。
    title: {
      en:
        titleOf(filledPrompt) ||
        [String(item.categories?.[0] ?? '').trim() || 'Trending', `prompt ${item.rank ?? ''}`.trim()]
          .filter(Boolean)
          .join(' · '),
    },
    // 摘要一定要用「占位已填」的正文：feed 原文会留下 `[COLOR]`，
    // 而抹掉占位符会留下 `of placed` / `featuring positioned in within` 这种断句
    // （终审 B4 报了 11 条）。filledPrompt 的方括号已经换成默认值。
    summary: summaryOf(summaryText(filledPrompt)),
    category,
    tags: [...new Set([...(item.categories ?? []).map((c) => String(c)), item.model === 'nanobanana' ? 'nano-banana' : 'gpt-image'].map((s) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-')).filter(Boolean))].slice(0, 6),
    inputs: needsInput(prompt) ? [{ name: 'photo', label: { zh: '参考照片', en: 'Reference photo' } }] : [],
    slots,
    prompt,
    params: { size: sizeOf(prompt) },
    author: String(item.author ?? '').trim() ? `x:${String(item.author).trim()}` : 'github:jau123',
    // stats.votes 驱动面板的社区排序：likes 高的话题型提示词排前面
    ...(likes > 0 ? { stats: { votes: likes, works: views > likes ? 0 : views } } : {}),
    source: {
      repo: REPO,
      url: /^https:\/\//.test(String(item.source_url ?? '')) ? String(item.source_url) : `https://github.com/${REPO}`,
      license: LICENSE,
      author: 'MeiGen.ai',
    },
  };
  if (/^https:\/\//.test(String(item.image ?? ''))) recipe.cover = String(item.image);
  else if (/^https:\/\//.test(String(item.images?.[0] ?? ''))) recipe.cover = String(item.images[0]);
  // 上游图床偶尔整条 404（反复重试仍是 404，不是限流）。留着一个死链等于给用户一张空卡：
  // 插件对自定义源没有封面镜像回退，取不到就是空图。cover 不设即可，条目照常保留。
  if (DEAD_COVER_IDS.has(String(item.id ?? ''))) {
    delete recipe.cover;
    notes.push('dropped a dead cover (images.meigen.ai returns 404)');
  }
  // createdAt 用上游发布日反推（稳定可重复），同日按 likes 排
  if (date !== '') recipe.createdAt = Date.parse(`${date}T00:00:00Z`) + Math.min(likes, 86_399) * 1000;

  return { recipe, notes };
}

/**
 * 整批转换：先按 likes 降序（热度高的先入，去重时留下的是热度高的那条），
 * 再按日期倒序作为次要键。
 */
export function recipesFromPrompts(list) {
  const all = Array.isArray(list) ? list : [];
  const skipped = [];
  const out = [];
  const ordered = all.slice().sort((a, b) => num(b.likes) - num(a.likes) || String(b.date ?? '').localeCompare(String(a.date ?? '')));
  const byId = new Map();
  for (const item of ordered) {
    try {
      const candidate = recipeFromPrompt(item);
      byId.set(candidate.recipe.id, item);
      out.push(candidate);
    } catch (error) {
      skipped.push({ id: item?.id ?? null, reason: `mapping failed: ${error.message}` });
    }
  }

  // 同一套模板换题材的提示词，首句一模一样（"Present a clear、"Ultra-clean modern recipe
  // infographic."），面板上会挤出一排同名卡片 —— 实测 42 组 109 条。撞名的那条往后多拼一段，
  // 拼出来的往往正是区别所在（"Showcase briyani" / "Showcase Pizza"）。
  const groups = new Map();
  for (const { recipe } of out) {
    const key = String(recipe.title?.en ?? '').toLowerCase();
    if (key === '') continue;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(recipe);
  }
  for (const list of groups.values()) {
    if (list.length < 2) continue;
    const seen = new Set([String(list[0].title.en).toLowerCase()]);
    for (const recipe of list.slice(1)) {
      const item = byId.get(recipe.id);
      let picked = '';
      // 先试「把空位默认值填进去」的标题：同一模板换题材时，区别几乎总在空位里
      //（"an infographic image of {{object}}" → "… of a weathered brass key"）。
      // 用配方里已归一的正文（上游写的是 [OBJECT]，配方里才是 {{object}}），
      // 直接把每个空位的默认值填进去再取标题。
      const templated = String(recipe.prompt ?? '');
      const filled = templated.replace(/\{\{\s*([A-Za-z][A-Za-z0-9_]*)\s*\}\}/g, (whole, name) => {
        const slot = (recipe.slots ?? []).find((s2) => s2.name === name);
        return slot?.default ? String(slot.default) : whole;
      });
      for (const min of [0, 40, 52, 64]) {
        const next = filled === templated ? '' : titleOf(filled, min, seen);
        if (next !== '' && !seen.has(next.toLowerCase())) {
          picked = next;
          break;
        }
      }
      // 空位也分不开（模板只用同一个默认值）时，往后多拼一段正文。
      if (picked === '') {
        for (const min of [40, 52, 64, 76]) {
          const next = item ? titleOf(String(item.prompt ?? ''), min, seen) : '';
          if (next !== '' && !seen.has(next.toLowerCase())) {
            picked = next;
            break;
          }
        }
      }
      // 两条提示词只在正文中段差几个字（同模板只换了画幅 `3:4` / `2:3`）时，
      // 前面所有尝试都会撞回同一句。这时把「与组内第一条的差异处」截一小段挂上去，
      // 面板上至少能分辨出这是两张不同的卡片。
      if (picked === '') {
        const first = String(list[0].prompt ?? '');
        const mine = String(recipe.prompt ?? '');
        let i = 0;
        while (i < first.length && i < mine.length && first[i] === mine[i]) i += 1;
        const tailText = mine.slice(i, i + 120).replace(/^[\s"'`{}[\],.:;-]+/, '');
        const tailTitle = titleOf(tailText, 0, seen);
        if (tailTitle) picked = `${String(recipe.title.en).replace(/…$/, '')} · ${tailTitle}`;
      }
      if (picked !== '') recipe.title.en = picked;
      seen.add(String(recipe.title.en).toLowerCase());
    }
  }
  return { candidates: out, skipped };
}
