// 同步：上游快照 → 各自的 index.json 形态文件。
//
//   index.json      案例库（freestylefly/awesome-gpt-image-2）
//   templates.json  策展玩法（templates-src/*.json，手写）
//   cookbook.json   风格手册（VigoZhao/AI-Visual-Prompt-Cookbook）
//   trending.json   热门提示词（jau123/nanobanana-trending-prompts）
//   promptfill.json 双语参数模板（TanShilongMario/PromptFill）
//
// 后三个各占一个独立文件，因为插件对每个源都有 5MB / 3000 条上限。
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
import { loadRules, screen } from './guard.mjs';
import { createAdmitter } from './admit.mjs';
import { orderRecipes, recipeFromCase } from './transform.mjs';
import { validateIndex } from './validate.mjs';
import { REPO as VZ_REPO, recipesFromStyles } from './sources/vz.mjs';
import { REPO as JAU_REPO, recipesFromPrompts } from './sources/jau.mjs';
import { REPO as PF_REPO, recipesFromTemplates } from './sources/pf.mjs';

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
 * 门禁在 admit.mjs 里，四个源共用同一套判定。
 * @param {object} cases - upstream cases.json
 * @param {object} rules - loadRules() 的结果
 */
export function build(cases, rules, seen) {
  const list = Array.isArray(cases?.cases) ? cases.cases : [];
  const kept = [];
  const skipped = [];
  const notesById = new Map();
  const admit = createAdmitter(rules, seen);

  for (const kase of list) {
    let built;
    try {
      built = recipeFromCase(kase);
    } catch (error) {
      skipped.push({ id: kase?.id ?? null, reason: `mapping failed: ${error.message}` });
      continue;
    }
    const got = admit(built.recipe, { notes: built.notes });
    if (got.reason) {
      skipped.push({ id: kase.id, title: built.recipe.title.zh, reason: got.reason });
      continue;
    }
    const checked = got.recipe;
    if (kase.featured === true) checked.featured = true;
    checked.createdAt = built.recipe.createdAt;
    if (got.notes.length > 0) notesById.set(checked.id, got.notes);
    kept.push(checked);
  }

  return { recipes: orderRecipes(kept), skipped, notes: Object.fromEntries(notesById) };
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

/**
 * 三个新玩法源共用的构建流程：上游条目 → 配方 → 同一套门禁 → 保留。
 * 与案例库完全一致，区别只在转换器和排序（jau123 按热度，另外两个按 id）。
 * @param {'vz'|'jau'|'pf'} kind
 * @param {{candidates: Array<{recipe: object, notes?: string[]}>, skipped: object[]}} mapped
 * @param {object} rules
 * @param {Map<string, string>} [seen] - 整次构建共用的去重表（跨源也去重）
 */
export function admitAll(mapped, rules, seen) {
  const admit = createAdmitter(rules, seen);
  const kept = [];
  const skipped = [...mapped.skipped];
  const notesById = new Map();
  for (const item of mapped.candidates) {
    const got = admit(item.recipe, { notes: item.notes });
    if (got.reason) {
      skipped.push({ id: item.recipe.id, title: item.recipe.title?.en ?? item.recipe.title?.zh, reason: got.reason });
      continue;
    }
    if (got.notes.length > 0) notesById.set(got.recipe.id, got.notes);
    kept.push(got.recipe);
  }
  return { recipes: kept, skipped, notes: Object.fromEntries(notesById) };
}

/** 上游快照的读取：三个新源都从 upstream/ 下的快照走，离线也能重跑。 */
function snapshot(rel) {
  const file = join(ROOT, rel);
  if (!existsSync(file)) return null;
  return JSON.parse(readFileSync(file, 'utf8'));
}

export const NEW_SOURCES = [
  {
    key: 'cookbook',
    file: 'cookbook.json',
    repo: VZ_REPO,
    snapshot: 'upstream/vz/styles.json',
    title: { zh: '海报风格手册', en: 'Poster style cookbook' },
    from: (data) => recipesFromStyles(data),
  },
  {
    key: 'trending',
    file: 'trending.json',
    repo: JAU_REPO,
    snapshot: 'upstream/jau.json',
    title: { zh: '热门提示词榜', en: 'Trending prompt board' },
    from: (data) => recipesFromPrompts(data),
  },
  {
    key: 'promptfill',
    file: 'promptfill.json',
    repo: PF_REPO,
    snapshot: 'upstream/pf/templates.json',
    title: { zh: '双语参数模板', en: 'Bilingual parameter templates' },
    from: (data) => recipesFromTemplates(data?.config ?? []),
  },
];

function indexFor(recipes, title, extra = {}) {
  return { format: 1, title, ...extra, updatedAt: new Date().toISOString(), recipes };
}

async function main() {
  const checkOnly = process.argv.includes('--check');
  const fromFile = argOf('--from-file');
  const commit = argOf('--commit') ?? '';

  const rulebook = loadRules();
  const { data, commit: liveCommit } = fromFile
    ? { data: JSON.parse(readFileSync(fromFile, 'utf8')), commit }
    : await fetchUpstream();

  if (!Array.isArray(data?.cases) || data.cases.length === 0) throw new Error('upstream has no cases');

  // 整次构建共用一张去重表：三个新源与案例库常常收录同一个爆款帖子
  // （实测 index.json 与 trending.json 有 4 组提示词完全相同）。
  const seen = new Map();
  const built = build(data, rulebook, seen);
  const tpl = buildTemplates(rulebook);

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

  // 三个新玩法源：快照不存在就跳过（不是错误），这样只跑案例库也不会挂。
  const extras = [];
  for (const source of NEW_SOURCES) {
    const raw = snapshot(source.snapshot);
    if (raw === null) {
      console.log(`${source.file}: skipped (no ${source.snapshot})`);
      continue;
    }
    const mapped = source.from(raw);
    const kept = admitAll(mapped, rulebook, seen);
    const doc = indexFor(kept.recipes, source.title, {
      upstream: { repo: source.repo, fetchedAt: new Date().toISOString(), candidates: mapped.candidates.length, skipped: kept.skipped.length },
    });
    const verdict = validateIndex(doc);
    console.log(`${source.file}: ${mapped.candidates.length} mapped, ${kept.recipes.length} kept, ${kept.skipped.length} skipped, ${verdict.stats.mb ?? '?'} MB`);
    if (!verdict.ok) for (const e of verdict.errors.slice(0, 12)) console.error(`  ${source.key} error: ${e}`);
    extras.push({ source, doc, verdict, kept });
  }

  const failed = !a.ok || !b.ok || extras.some((e) => !e.verdict.ok);

  const report = {
    at: new Date().toISOString(),
    upstream: upstreamMeta,
    index: a.stats,
    templates: b.stats,
    skipped: built.skipped,
    templateSkipped: tpl.skipped,
    notes: built.notes,
    sources: Object.fromEntries(
      extras.map(({ source, doc, verdict, kept }) => [
        source.key,
        { repo: source.repo, file: source.file, recipes: doc.recipes.length, stats: verdict.stats, skipped: kept.skipped, notes: kept.notes },
      ]),
    ),
  };

  if (failed) {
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
  for (const { source, doc } of extras) writeIfChanged(join(ROOT, source.file), doc);
  writeFileSync(REPORT, `${JSON.stringify(report, null, 2)}\n`);
  console.log(`build-report.json: ${built.skipped.length} skipped entries recorded`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(error?.message ?? error);
    process.exit(1);
  });
}
