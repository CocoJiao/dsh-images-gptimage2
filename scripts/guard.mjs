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

/** 规则文件里的正则源码统一编译；带 (?i) 的要去掉前缀改用 flags。 */
export function compile(source, flags = 'gi') {
  const m = /^\(\?i\)/.exec(source);
  const body = m ? source.slice(4) : source;
  // 默认就带 i：提示词里人名与品牌常常全大写（SAM ALTMAN、NIKE），区分大小写会漏掉。
  const f = flags.includes('i') || m ? flags.includes('i') ? flags : `${flags}i` : flags;
  return new RegExp(body, f);
}

/** 收拢替换留下的空白与重复冠词（"a a short-video platform" → "a short-video platform"）。 */
function tidy(text) {
  return String(text)
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/\b(a|an|the)\s+(a|an|the)\b/gi, '$1')
    // 替换后冠词可能和新的首字母不合（"An phone-camera"）：按实际读音修一次
    .replace(/\ban\s+([bcdfgjklmnpqrstvwxyz])/gi, (m, ch) => `a ${ch}`)
    .replace(/\s+([,.;:!?，。；：！？])/g, '$1')
    // 引号不做任何处理：替换产物的引号问题在 collapseRepeats 之后单独收，
    // 这里动引号会连 JSON 里的 "key": "value" 一起改坏。
    .trim();
}

export function loadRules(file = join(ROOT, 'guard', 'rules.json')) {
  const raw = JSON.parse(readFileSync(file, 'utf8'));
  return {
    t1: (raw.t1?.rules ?? []).map((r) => ({ ...r, re: compile(r.match) })),
    t2: (raw.t2?.map ?? []).map((r) => ({ ...r, re: compile(r.match) })),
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
  if (rules.links) {
    rules.links.lastIndex = 0;
    if (rules.links.test(prompt)) {
      rules.links.lastIndex = 0;
      prompt = prompt.replace(rules.links, '').replace(/[ \t]{2,}/g, ' ').trim();
      changes.push('removed a link');
    }
    rules.links.lastIndex = 0;
    if (rules.links.test(title)) {
      rules.links.lastIndex = 0;
      title = title.replace(rules.links, '').replace(/[ \t]{2,}/g, ' ').trim();
    }
  }

  // 2) T2 改写：标题和提示词都要改，否则标题里的品牌会把整条带走。
  //    替换文本两侧补空格再收拢：直接拼接会得到 phone-cameragraphy、生活方式社区卡 这类粘死词。
  const substitutions = [];
  const rewrite = (text) => {
    let out = String(text ?? '');
    for (const rule of rules.t2) {
      rule.re.lastIndex = 0;
      if (!rule.re.test(out)) continue;
      rule.re.lastIndex = 0;
      out = out.replace(rule.re, (...m) => {
        substitutions.push({ made: rule.to, found: m[0] });
        return ` ${rule.to} `;
      });
    }
    return tidy(out);
  };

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
  let out = raw;
  for (const rule of rules.t2) {
    rule.re.lastIndex = 0;
    if (!rule.re.test(out)) continue;
    rule.re.lastIndex = 0;
    out = out.replace(rule.re, ` ${rule.to} `);
  }
  out = tidy(out);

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
