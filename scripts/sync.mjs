// 同步：上游 data/cases.json → index.json（案例）+ templates.json（模板玩法）。
//
// node scripts/sync.mjs                 # 联网取上游 main 的 cases.json
// node scripts/sync.mjs --from-file upstream/cases.json --commit 0999cbf     # 离线复现
// node scripts/sync.mjs --check         # 只校验，不写文件
//
// 任一步失败即退出且不写文件：宁可这次不更新，也不发布半成品。

import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { normalizeRecipe } from './recipe-format.mjs';
import { cleanText, loadRules, screen } from './guard.mjs';
import { collapseRepeats, orderRecipes, recipeFromCase } from './transform.mjs';
import { validateIndex } from './validate.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
export const UPSTREAM = 'freestylefly/awesome-gpt-image-2';
const CASES_URL = `https://raw.githubusercontent.com/${UPSTREAM}/main/data/cases.json`;
const REPORT = join(ROOT, 'build-report.json');

const argOf = (name) => {
  const i = process.argv.indexOf(name);
  return i > 0 ? process.argv[i + 1] : undefined;
};

async function fetchUpstream() {
  const res = await fetch(CASES_URL, { signal: AbortSignal.timeout(30_000), headers: { accept: 'application/json' } });
  if (!res.ok) throw new Error(`upstream cases.json: HTTP ${res.status}`);
  const bytes = new Uint8Array(await res.arrayBuffer());
  if (bytes.length > 20 * 1024 * 1024) throw new Error('upstream cases.json is unexpectedly large');
  return { data: JSON.parse(Buffer.from(bytes).toString('utf8')), commit: argOf('--commit') ?? '' };
}

/**
 * 一次完整的转换：案例 → 配方 → 门禁 → 排序。纯函数，测试直接调。
 * @param {object} cases - upstream cases.json
 * @param {object} rules - loadRules() 的结果
 */
export function build(cases, rules) {
  const list = Array.isArray(cases?.cases) ? cases.cases : [];
  const kept = [];
  const skipped = [];
  const notesById = new Map();
  const seenPrompts = new Map();

  for (const kase of list) {
    let built;
    try {
      built = recipeFromCase(kase);
    } catch (error) {
      skipped.push({ id: kase?.id ?? null, reason: `mapping failed: ${error.message}` });
      continue;
    }
    const { recipe, notes } = built;

    // 去重：同一条提示词只留上游编号最大的（最新那条）。
    const key = recipe.prompt.replace(/\s+/g, ' ').trim();
    if (seenPrompts.has(key)) {
      skipped.push({ id: kase.id, reason: `same prompt as case ${seenPrompts.get(key)}` });
      continue;
    }

    // 合规门禁：T1 跳过，T2 改写。
    const verdict = screen({ title: recipe.title.zh, prompt: recipe.prompt }, rules);
    if (verdict.skip) {
      skipped.push({ id: kase.id, title: recipe.title.zh, reason: `${verdict.rule}: ${verdict.why} ("${verdict.hit}")` });
      continue;
    }
    // 品牌替换常把短语并列写出（"A + A"），在 guard 之后收一遍
    recipe.prompt = collapseRepeats(verdict.prompt);
    if (typeof verdict.title === 'string' && verdict.title.trim() !== '') recipe.title = { ...recipe.title, zh: verdict.title.trim() };
    const allNotes = [...notes, ...verdict.changes];

    // summary 与空位默认值也要过门禁：它们会被用户看见、被填进提示词送模型，
    // 之前只洗了 prompt，是漏的。
    if (recipe.summary) {
      const nextSummary = {};
      for (const [lang, text] of Object.entries(recipe.summary)) {
        const cleaned = cleanText(text, rules);
        if (cleaned.risky) {
          // 摘要里点名了不该出现的品牌/IP：整条摘要不展示，而不是留一段带品牌的话
          continue;
        }
        nextSummary[lang] = cleaned.text;
      }
      recipe.summary = nextSummary;
      if (recipe.summary.zh === undefined && recipe.summary.en === undefined) {
        skipped.push({ id: kase.id, title: recipe.title.zh, reason: 'summary named a brand or character that cannot be shown' });
        continue;
      }
    }
    for (const slot of recipe.slots ?? []) {
      if (!slot.default) continue;
      const cleaned = cleanText(slot.default, rules);
      if (cleaned.risky) {
        // 默认值点名了品牌/IP：换成中性的示例，别让「不填」这条路径把品牌送进提示词
        slot.default = 'a classic example';
      } else {
        slot.default = cleaned.text;
      }
    }

    // 有些「提示词」其实是代码或模板骨架：Python 片段、绘图函数、带说明文字的花括号。
    // 这些交给图片模型只会得到废图，整条不收。
    if (/\bdef\s+\w+\s*\(|\bself\.\w+\s*=|\bfunction\s*\w+\s*\(|drawx\(|=>\s*\{|:\s*\{\s*$/.test(recipe.prompt)) {
      skipped.push({ id: kase.id, title: recipe.title.zh, reason: 'the prompt is code, not a description' });
      continue;
    }
    // 真正的改坏只有一种形态：替换词紧挨着重复出现（"brand Cortelle Cortelle"）。
    // 两个不同品牌各自换成同一个中性词是正常的，不能算错。
    if (hasSplicedRewrite(recipe.prompt, verdict.substitutions)) {
      skipped.push({ id: kase.id, title: recipe.title.zh, reason: 'a rewritten brand name is spliced twice in a row' });
      continue;
    }

    // 挖掉合法的 {{slot}} 之后还留着花括号的，说明有破损占位或未解析的 JSON
    const stray = String(recipe.prompt).replace(/\{\{\s*[A-Za-z][A-Za-z0-9_]{0,31}\s*\}\}/g, '');
    if (/[{}]/.test(stray) && !String(recipe.prompt).trim().startsWith('{')) {
      skipped.push({ id: kase.id, title: recipe.title.zh, reason: 'the prompt has a broken brace placeholder' });
      continue;
    }

    // 最后仍要过一遍插件自己的格式化：格式不认的条目一律不收。
    let checked;
    try {
      checked = normalizeRecipe(recipe);
    } catch (error) {
      skipped.push({ id: kase.id, title: recipe.title.zh, reason: `normalizeRecipe: ${error.message}` });
      continue;
    }
    if (checked.prompt.length < 20) {
      skipped.push({ id: kase.id, title: recipe.title.zh, reason: 'prompt too short after cleaning' });
      continue;
    }
    // 短不等于不能用：中文一句话也能出图，所以只挡真正没有信息量的
    // （不足 24 字，或整条就是一串占位符）。具体数字来自对上游短条目的实际抽查。
    if (checked.prompt.replace(/\s+/g, '').length < 24) {
      skipped.push({ id: kase.id, title: recipe.title.zh, reason: `prompt too thin to be a recipe (${checked.prompt.length} chars)` });
      continue;
    }
    // xxx / 《XXX》 这类没填的占位符说明原文是「模板中的模板」，直接用会出废话。
    if (/(?:^|[^a-zA-Z])x{3,}(?:[^a-zA-Z]|$)|《\s*(?:x{2,}|XXX)\s*》/i.test(checked.prompt)) {
      skipped.push({ id: kase.id, title: recipe.title.zh, reason: 'prompt is a skeleton with unfilled placeholders (xxx / 《XXX》)' });
      continue;
    }

    seenPrompts.set(key, kase.id);
    if (kase.featured === true) checked.featured = true;
    checked.createdAt = recipe.createdAt;
    if (allNotes.length > 0) notesById.set(checked.id, allNotes);
    kept.push(checked);
  }

  return { recipes: orderRecipes(kept), skipped, notes: Object.fromEntries(notesById) };
}

/** 替换词是否紧挨着重复（"Cortelle Cortelle" / "a camera a camera"）：这才是拼接错误。 */
export function hasSplicedRewrite(prompt, substitutions) {
  const low = String(prompt ?? '').toLowerCase();
  for (const sub of Array.isArray(substitutions) ? substitutions : []) {
    const made = String(sub?.made ?? '').toLowerCase().trim();
    if (made.length < 4) continue;
    if (low.includes(`${made} ${made}`)) return true;
    const words = made.split(/\s+/).filter(Boolean);
    if (words.length > 1 && low.includes(`${words.join(' ')} ${words.join(' ')}`)) return true;
  }
  return false;
}

/** 模板源：templates-src/*.json 里的手写玩法，逐条过同一套校验。 */
export function buildTemplates(rules, dir = join(ROOT, 'templates-src')) {
  const out = [];
  const skipped = [];
  if (!existsSync(dir)) return { recipes: out, skipped };
  for (const name of readdirSorted(dir)) {
    if (!name.endsWith('.json')) continue;
    let raw;
    try {
      raw = JSON.parse(readFileSync(join(dir, name), 'utf8'));
    } catch (error) {
      skipped.push({ file: name, reason: `JSON: ${error.message}` });
      continue;
    }
    for (const item of Array.isArray(raw?.recipes) ? raw.recipes : [raw]) {
      const verdict = screen({ title: item?.title?.zh ?? item?.title?.en, prompt: item?.prompt }, rules);
      if (verdict.skip) {
        skipped.push({ file: name, id: item?.id, reason: `${verdict.rule}: ${verdict.why}` });
        continue;
      }
      try {
        // 模板的提示词改写自上游 docs/templates.md，署名与来源缺了要补上：
        // CC BY 4.0 要求署名，插件面板也会显示作者。
        const recipe = normalizeRecipe({
          ...item,
          prompt: verdict.prompt,
          author: item.author ?? 'dsh-images-gptimage2',
          source: {
            repo: 'freestylefly/awesome-gpt-image-2',
            url: 'https://github.com/freestylefly/awesome-gpt-image-2/blob/main/docs/templates.md',
            license: 'MIT',
            author: item.source?.author ?? 'awesome-gpt-image-2',
            ...(item.source ?? {}),
          },
        });
        if (recipe.id === '') throw new Error('no id');
        out.push(recipe);
      } catch (error) {
        skipped.push({ file: name, id: item?.id, reason: error.message });
      }
    }
  }
  return { recipes: out, skipped };
}

function readdirSorted(dir) {
  return readdirSync(dir).sort();
}

function indexFor(recipes, title, extra = {}) {
  return { format: 1, title, ...extra, updatedAt: new Date().toISOString(), recipes };
}

async function main() {
  const checkOnly = process.argv.includes('--check');
  const fromFile = argOf('--from-file');
  const commit = argOf('--commit') ?? '';

  const rules = loadRules();
  const { data, commit: liveCommit } = fromFile
    ? { data: JSON.parse(readFileSync(fromFile, 'utf8')), commit }
    : await fetchUpstream();

  if (!Array.isArray(data?.cases) || data.cases.length === 0) throw new Error('upstream has no cases');

  const built = build(data, rules);
  const tpl = buildTemplates(rules);

  const upstreamMeta = {
    repo: UPSTREAM,
    commit: (liveCommit || commit || 'unknown').slice(0, 40),
    cases: data.cases.length,
    fetchedAt: new Date().toISOString(),
    skipped: built.skipped.length,
  };

  const index = indexFor(built.recipes, { zh: 'GPT-Image 2 案例库', en: 'GPT-Image 2 case library' }, { upstream: upstreamMeta });
  const templates = indexFor(tpl.recipes, { zh: 'GPT-Image 2 模板玩法', en: 'GPT-Image 2 template recipes' }, { upstream: upstreamMeta });

  const a = validateIndex(index);
  // 模板源可以暂时为空（还没策展）：那就当它不存在，而不是让整次同步失败。
  const hasTemplates = tpl.recipes.length > 0;
  const b = hasTemplates ? validateIndex(templates) : { ok: true, errors: [], warnings: [], stats: {} };
  console.log(`cases: ${data.cases.length} read, ${built.recipes.length} kept, ${built.skipped.length} skipped`);
  console.log(`index.json: ${a.stats.recipes} recipes, ${a.stats.mb} MB`);
  console.log(`templates.json: ${hasTemplates ? `${b.stats.recipes} recipes` : 'not yet (templates-src is empty)'}`);
  if (!a.ok) for (const e of a.errors) console.error(`  index error: ${e}`);
  if (!b.ok) for (const e of b.errors) console.error(`  templates error: ${e}`);

  const report = {
    at: new Date().toISOString(),
    upstream: upstreamMeta,
    index: a.stats,
    templates: b.stats,
    skipped: built.skipped,
    templateSkipped: tpl.skipped,
    notes: built.notes,
  };

  if (!a.ok || !b.ok) {
    if (!checkOnly) writeFileSync(REPORT, `${JSON.stringify(report, null, 2)}\n`);
    throw new Error('validation failed; nothing was written');
  }
  if (checkOnly) return;

  // 只在内容真的变了的时候写，避免每天一个空提交。
  const writeIfChanged = (file, value) => {
    const next = `${JSON.stringify(value, null, 2)}\n`;
    const prev = existsSync(file) ? readFileSync(file, 'utf8') : '';
    // updatedAt 每次都变，比较时忽略它
    const strip = (s) => s.replace(/"updatedAt": "[^"]*",\n?\s*/, '');
    if (strip(prev) === strip(next)) {
      console.log(`${file.split('/').pop()}: unchanged`);
      return false;
    }
    writeFileSync(file, next);
    console.log(`${file.split('/').pop()}: written`);
    return true;
  };
  writeIfChanged(join(ROOT, 'index.json'), index);
  if (hasTemplates) writeIfChanged(join(ROOT, 'templates.json'), templates);
  else if (existsSync(join(ROOT, 'templates.json'))) console.log('templates.json: left as it is (templates-src is empty)');
  writeFileSync(REPORT, `${JSON.stringify(report, null, 2)}\n`);
  console.log(`build-report.json: ${built.skipped.length} skipped entries recorded`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(error?.message ?? error);
    process.exit(1);
  });
}
