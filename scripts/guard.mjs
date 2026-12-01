// 合规门禁：读 guard/rules.json，对「标题 + 提示词」做三级判定。
//   T1 → 整条不入库（返回 {skip, rule, why}）
//   T2 → 正则替换成中性说法（返回改写后的文本 + 命中记录）
//   T3 → 否定语境（no logos / 不要出现品牌）放行，不做 T1
// 另有一条独立的「不许有链接」规则，命中就把 URL 删掉。
//
// 规则表里的 match 都是正则源码字符串，集中放在 rules.json 里可审可改。

import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

/** 规则文件里的正则源码统一编译；带 (?i)/(?c) 前缀的要去掉前缀再定 flags。 */
export function compile(source, flags = 'gi') {
  // 默认区分大小写地匹配：提示词里人名与品牌常常全大写（SAM ALTMAN、NIKE），
  // 不分大小写会漏掉。所以默认带 i。
  // 个别词既是品牌又是普通名词（Off-White 是品牌、off-white 是颜色；Apple 是公司、
  // apple 是水果），这些规则写 (?c) 前缀，编译时**去掉 i**，只匹配原本的大写形态。
  const forced = /^\(\?(i|c)\)/.exec(source);
  const body = forced ? source.slice(4) : source;
  let f = flags;
  if (forced?.[1] === 'c') f = flags.replace(/i/g, '');
  else if (!f.includes('i')) f = `${f}i`;
  return new RegExp(body, f);
}

/** 收拢替换留下的空白与重复冠词（"a a short-video platform" → "a short-video platform"）。 */
function tidy(text) {
  return String(text)
    .replace(/[ \t]{2,}/g, ' ')
    // 冠词叠冠词：替换产物自带冠词时会写出 "a red a sports car" / "the a modern car"。
    // 中间最多隔三个词，但必须全是形容词 —— "a blinking cursor on a black screen"
    // 里那个 a 是另一个名词的冠词，不能被收掉（实测会把 on 一起吃掉）。
    .replace(/\b(a|an|the)\s+((?:[a-z][a-z-]*\s+){0,3})(a|an)\s+/gi, (m, first, middle, second) => {
      const notch = /\b(?:on|in|of|at|with|by|for|to|from|and|or|as|is|are|was|were|that|which|while|under|over|near|into|onto|than|then|when|where|who|whose|has|have|had|it|its|this|these|those|all|any|each|every|some|no|not)\b/i;
      return middle !== '' && notch.test(middle) ? m : `${first} ${middle}`;
    })
    // 上面把冠词收成一个之后，剩下的那个可能和新首词不合（"an 3D"、"a emblem"），再修一次。
    .replace(/\ban\s+([bcdfgjklmnpqrstvwxyz0-9])/gi, (m, ch) => `${m[0] === 'A' ? 'A' : 'a'} ${ch}`)
    // 替换后冠词可能和新的首字母不合（"An phone-camera"）：按实际读音修一次
    .replace(/\ban\s+([bcdfgjklmnpqrstvwxyz])/gi, (m, ch) => `a ${ch}`)
    // 反过来也要修：替换成元音开头的词会留下 "a emblem" / "A athletic-wear"。
    // one/once 与 uni/use/eu 开头按读音仍用 a（"a one-to-one arrangement"、
    // "a unique frame"），不加这层白名单会把上游本来正确的 "a one-…" 改成 "an one-…"。
    // 大写冠词也要一起修：上游句子常以 "A detailed …" 开头，替换成元音词后就是 "A athletic-wear"。
    .replace(/\b([aA])\s+([A-Za-z][A-Za-z0-9-]*)/g, (m, art, word) => {
      if (!/^[aeiou]/i.test(word)) return m;
      if (/^(?:one|once|uni|use|usu|eu)/i.test(word)) return m;
      const fixed = art === 'A' ? 'An' : 'an';
      return `${fixed} ${word}`;
    })
    // 两个品牌挨在同一句里被换成同一个中性词会写出 "a soft-drink can or a soft-drink can"。
    .replace(/\b(a(?:n)? [\w-]+(?: [\w-]+){0,3}) or \1\b/gi, '$1')
    // 替换文本统一用「两侧补空格」注入，落在引号里侧就会写出 `“ AURELIS ”`。
    // 这里只收「引号紧邻空白」这一种情况 —— 引号外侧的正文分隔照旧不动，
    // JSON 里的 "key": "value" 也不受影响（它两侧本来就没有多余空格）。
    .replace(/([“‘「])\s+/g, '$1')
    .replace(/\s+([”’」])/g, '$1')
    .replace(/\s+([,.;:!?，。；：！？])/g, '$1')
    // 上游偶尔写出 `magnificent,, soft and agile lines` 这种重复逗号（实测 1 条）。
    .replace(/,(\s*,)+/g, ',')
    // '美轮美奂，，线条柔美'：中文逗号重复同样是笔误（实测 index 里 1 条）。
    .replace(/，(\s*，)+/g, '，')
    // 中文逗号后面直接跟英文字母（'，a beautiful…'），当分隔符用时补一个空格，
    // 否则中英混排会粘成一串。
    .replace(/，(?=[A-Za-z])/g, '， ')
    // 'the old tram bridge,the hilltop observatory'：英文逗号后漏空格。
    // 只处理「字母,字母」这种，`1,000` 与 `a, b` 都不受影响。
    .replace(/([A-Za-z]),(?=[A-Za-z])/g, '$1, ')
    // 替换词紧贴连字符时会留下 "consumer-tech -inspired"，连字符前不留空格。
    .replace(/\s+-(?=[a-z])/gi, '-')
    // 引号不做任何处理：替换产物的引号问题在 collapseRepeats 之后单独收，
    // 这里动引号会连 JSON 里的 "key": "value" 一起改坏。
    .trim();
}


// 已替换的区间打上私用区哨兵，后面的规则一律跳过这些区间。
// 起因：`Issey Miyake → Akira Mori` 换上来的 `Akira` 被后面那条
// `Akira|Ghost in the Shell|… → classic cyberpunk anime` 又吃了一遍，
// 成品里就出现了 `a coat by classic cyberpunk anime Mori`。
// 哨兵本身不是单词字符，`\b` 照样能命中，所以不能只靠哨兵隔开 ——
// 必须显式判断「这个匹配落在受保护区间里」。
const MARK_START = '\uE000';
const MARK_END = '\uE001';

function inProtected(text, index, length = 0) {
  const s = text.lastIndexOf(MARK_START, index);
  if (s === -1) return false;
  const e = text.indexOf(MARK_END, s);
  if (e === -1) return true;
  // 只有整段匹配都落在同一个保护区里才算「自己刚写进去的」。
  // 越过保护区右侧的情况要放行：`a modern car` 被换上之后，
  // 后面还有 `a modern car CSL` / `a modern car race car` 这种「新词 + 残留型号」，
  // 那条收尾规则必须能吃到它，否则残尾永远清不掉。
  return index + length <= e;
}

/**
 * 按规则表逐条改写，且不再回头吃自己刚写进去的内容。
 * @param {string} text
 * @param {{re: RegExp, to: string}[]} rules
 * @param {(found: string, made: string) => void} [onHit]
 */
function rewriteWith(text, rules, onHit) {
  let out = String(text ?? '');
  for (const rule of rules) {
    const scan = new RegExp(rule.re.source, rule.re.flags.includes('g') ? rule.re.flags : `${rule.re.flags}g`);
    let m;
    let last = 0;
    let changed = false;
    const parts = [];
    while ((m = scan.exec(out))) {
      const start = m.index;
      if (m[0] === '') { scan.lastIndex += 1; continue; }
      if (inProtected(out, start, m[0].length)) continue;
      parts.push(out.slice(last, start), `${MARK_START}${rule.to}${MARK_END}`);
      last = start + m[0].length;
      changed = true;
      onHit?.(m[0], rule.to);
    }
    if (!changed) continue;
    parts.push(out.slice(last));
    out = parts.join('');
  }
  return out.split(MARK_START).join('').split(MARK_END).join('');
}

/**
 * 收尾规则：吃的是「上一步替换出来的中性词 + 原文残留」，
 * 例如 `a modern car CSL`、`a modern car race car`。
 * 这类规则必须在哨兵全部拿掉之后再跑，否则哨兵卡在中间匹配不到。
 */
function rewriteTail(text, rules) {
  let out = String(text ?? '');
  for (const rule of rules) {
    const scan = new RegExp(rule.re.source, rule.re.flags.includes('g') ? rule.re.flags : `${rule.re.flags}g`);
    out = out.replace(scan, rule.to);
  }
  return out;
}

/**
 * 这段文字里有没有点名的品牌/平台。命中就说明 cleanText 会把它换成中性词，
 * 而中性词塞进「由 X 设计」「由 X 主办」这类句式里常常读不通。
 * @param {string} text
 * @param {ReturnType<typeof loadRules>} rules
 */
export function namesBrand(text, rules) {
  const s = String(text ?? '');
  if (s.trim() === '') return false;
  for (const rule of rules.t2) {
    rule.re.lastIndex = 0;
    const hit = rule.re.test(s);
    rule.re.lastIndex = 0;
    if (hit) return true;
  }
  return false;
}

/**
 * 这段文字里有没有「品牌被换成中性词」后的产物。
 * 摘要是先由各源自己 cleanText 一遍再交过来的，到这一步原名已经不在了，
 * 只能反过来看有没有 "consumer-tech"/"athletic-wear" 这类替换目标串 ——
 * 「一张由 consumer-tech 设计…」这种句子读起来像产品说明，不如退回结构化兜底。
 * @param {string} text
 * @param {ReturnType<typeof loadRules>} rules
 */
export function hasRewriteArtifact(text, rules) {
  const s = String(text ?? '');
  if (s.trim() === '') return false;
  // 只挑「实体名词」类的中性词：`consumer-tech`、`a fashion house` 塞进
  // 「由 X 设计」读起来是产品说明书；而 `phone-camera`、`athletic-wear`、`film stock`
  // 出现在 "taken with a …" / "an advertisement for …" 里本来就通顺，不能算。
  // 只认「读起来像产品说明书」的那几个：`an email template for a beauty brand`（原 Fenty Beauty）
  // 或 `a tropical drink with a soft-drink can branding`（原 Fanta）都是通顺句，不该动。
  // 真正别扭的是 `designed by consumer-tech`、`要 a tech founder 三人头像` 这类。
  // `social-media` 不算：它被替换出来后仍是正常定语（`a social-media post frame`、
  // `a social-media platform profile interface` 都读得通），把它算进来会让一批
  // 本来能用的摘要被换成「摄影题材的提示词」。
  const ENTITY =
    /^(?:(?:a|an)\s+)?(?:consumer-tech|tech company|tech founder|tech executive|social platform)$/i;
  for (const rule of rules.t2) {
    const to = String(rule.to ?? '').trim();
    if (!ENTITY.test(to)) continue;
    const literal = to.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    // 同一个词既能当定语也能当名词，得看它后面是什么：
    //   `a consumer-tech launch poster` / `consumer-tech-style event` → 定语，读得通，不动
    //   `designed by consumer-tech.` / `consumer-tech / Linear` / `consumer-tech 思维` → 名词，产品说明，要换
    const scan = new RegExp(`(?:^|[^a-z])${literal}(.{0,2})`, 'gi');
    let m;
    while ((m = scan.exec(s))) {
      const after = m[1] ?? '';
      const nextWord = /^[\s-]*([A-Za-z])/.exec(after);
      if (nextWord) continue;
      return true;
    }
  }
  return false;
}

export function loadRules(file = join(ROOT, 'guard', 'rules.json')) {
  const raw = JSON.parse(readFileSync(file, 'utf8'));
  return {
    t1: (raw.t1?.rules ?? []).map((r) => ({ ...r, re: compile(r.match) })),
    // `tail: true` 的规则留到哨兵拿掉之后再跑（见 rewriteTail 的注释）。
    t2: (raw.t2?.map ?? []).filter((r) => !r.tail).map((r) => ({ ...r, re: compile(r.match) })),
    t2tail: (raw.t2?.map ?? []).filter((r) => r.tail).map((r) => ({ ...r, re: compile(r.match) })),
    negation: raw.t3?.negation ? compile(raw.t3.negation) : null,
    links: raw.links?.match ? compile(raw.links.match) : null,
  };
}

/**
 * 判定一条候选（标题 + 提示词）。顺序很重要：
 *   1) 先删链接（插件禁止提示词含链接）
 *   2) 再做 T2 改写（品牌作形容词 → 中性说法）
 *   3) 再摘掉否定语境（no logos / 不要出现品牌）
 *   4) 最后做 T1 判定（改写后仍点名 → 整条丢弃）
 * 顺序反了会把「Instagram 风海报」这类好内容全误杀。
 * @param {{title?: string, prompt: string}} input
 * @param {ReturnType<typeof loadRules>} rules
 * @returns {{skip: boolean, rule?: string, why?: string, hit?: string, prompt: string, changes: string[]}}
 */
export function screen(input, rules) {
  let title = String(input.title ?? '');
  let prompt = String(input.prompt ?? '');
  const changes = [];

  // 1) 链接
  //    上游用 markdown 链接做实体标注（`[Porsche 911 GT3 RS](chatgpt://generic-entity?number=0)`）：
  //    直接把 URL 抹掉会剩下 `[文字](`，括号落单、方括号还会被当成空位。所以先把整条
  //    markdown 链接收成它的文字，再删裸 URL，最后清掉落单的括号。
  const stripLinks = (text) => {
    let out = String(text ?? '');
    out = out.replace(/\[([^\[\]]{1,200})\]\((?:[a-z][a-z0-9+.\-]{1,12}:\/\/)?[^()\s]*(?:\([^()]*\)[^()\s]*)*\)/gi, '$1');
    if (rules.links) {
      rules.links.lastIndex = 0;
      out = out.replace(rules.links, '');
      rules.links.lastIndex = 0;
    }
    return out
      .replace(/\(\s*\)/g, '')
      .replace(/\[\s*\]/g, '')
      // 删掉 URL 后可能留下一个开括号（`文字(\n`）：括号到行尾都没有内容就整段收掉，换行保留
      .replace(/\([ \t]*(?=\n)/g, '')
      .replace(/\([ \t]*(?=[A-Za-z])/g, '')
      // 删掉 URL 会在中文句式里留下空洞：「介绍来自 http://x 的 AI 平台」→「介绍来自 的 AI 平台」。
      // 补一个中性来源词，句子才读得通（英文侧 "from X the …" 收掉空格就够了）。
      .replace(/来自[ \t]*的/g, '来自某处的')
      .replace(/[ \t]{2,}/g, ' ')
      .trim();
  };
  if (rules.links) {
    rules.links.lastIndex = 0;
    const hadPromptLink = rules.links.test(prompt) || /\]\(/.test(prompt);
    rules.links.lastIndex = 0;
    if (hadPromptLink) {
      const next = stripLinks(prompt);
      if (next !== prompt.trim()) {
        prompt = next;
        changes.push('removed a link');
      }
    }
    const nextTitle = stripLinks(title);
    if (nextTitle !== title.trim()) title = nextTitle;
  }

  // 2) T2 改写：标题和提示词都要改，否则标题里的品牌会把整条带走。
  //    替换文本两侧补空格再收拢：直接拼接会得到 phone-cameragraphy、生活方式社区卡 这类粘死词。
  const substitutions = [];
  const rewrite = (text) =>
    tidy(rewriteTail(rewriteWith(text, rules.t2, (found, made) => substitutions.push({ made, found })), rules.t2tail ?? []));

  /** 只改写、不判定的入口，给 summary / 空位默认值用。 */
  const clean = (text) => rewrite(text);
  const beforePrompt = prompt;
  prompt = rewrite(prompt);
  title = rewrite(title);
  if (prompt !== beforePrompt) changes.push('brand names became neutral descriptions');

  // 3) 否定语境摘除
  const hay = `${title}\n${prompt}`;
  let scanned = hay;
  if (rules.negation) {
    const flags = rules.negation.flags.includes('g') ? rules.negation.flags : `${rules.negation.flags}g`;
    scanned = scanned.replace(new RegExp(rules.negation.source, flags.replace(/g(?=.*g)/, '')), ' ');
  }

  // 4) T1
  for (const rule of rules.t1) {
    rule.re.lastIndex = 0;
    const m = rule.re.exec(scanned);
    rule.re.lastIndex = 0;
    if (m) return { skip: true, rule: rule.id, why: rule.why, hit: m[0], prompt, title, changes, substitutions };
  }

  return { skip: false, prompt, title, changes, substitutions };
}

/**
 * 只做合规清洗、不做丢弃判定。给 summary、空位默认值这些「用户看得见或会被填进提示词」
 * 的字段用：它们之前完全没经过门禁，是上一轮的漏洞。
 * @param {string} text
 * @param {ReturnType<typeof loadRules>} rules
 * @returns {{text: string, risky: boolean}}
 */
export function cleanText(text, rules) {
  const raw = String(text ?? '');
  if (raw.trim() === '') return { text: '', risky: false };
  let out = tidy(rewriteTail(rewriteWith(raw, rules.t2), rules.t2tail ?? []));

  // 否定语境摘掉后再判 T1
  let scanned = out;
  if (rules.negation) {
    const flags = rules.negation.flags.includes('g') ? rules.negation.flags : `${rules.negation.flags}g`;
    scanned = scanned.replace(new RegExp(rules.negation.source, flags.replace(/g(?=.*g)/, '')), ' ');
  }
  let risky = false;
  for (const rule of rules.t1) {
    rule.re.lastIndex = 0;
    if (rule.re.test(scanned)) { risky = true; break; }
    rule.re.lastIndex = 0;
  }
  // 收拢替换留下的引号内侧空格（只碰引号里侧，不动引号外面的正文分隔）
  out = out.replace(/([“"])\s+([^“”"\n]{1,80}?)\s+([”"])/g, '$1$2$3');
  return { text: out, risky };
}
