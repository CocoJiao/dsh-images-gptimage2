// 成品索引的准入校验。用插件自己的 normalizeRecipe（scripts/recipe-format.mjs 是它的副本），
// 不另写一套规则——插件认什么，这里就认什么。
//
// node scripts/validate.mjs [index.json …]   # 不带参数就校验根下全部索引文件

import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { CATEGORIES, normalizeRecipe } from './recipe-format.mjs';

export const MAX_INDEX_BYTES = 5 * 1024 * 1024; // 插件 lib/library.mjs 的 MAX_INDEX_BYTES

/** 仓库根下的索引文件。CLI 不带参数时全部校验，新增源不会漏检。 */
export const INDEX_FILES = ['index.json', 'templates.json', 'cookbook.json', 'trending.json', 'promptfill.json'];
export const MAX_RECIPES = 3000;

/**
 * 校验一个索引对象。返回 {ok, errors[], warnings[], stats}。
 * @param {object} index
 */
export function validateIndex(index) {
  const errors = [];
  const warnings = [];

  if (!index || typeof index !== 'object' || Array.isArray(index)) {
    return { ok: false, errors: ['the index is not an object'], warnings, stats: {} };
  }
  if (index.format !== undefined && index.format !== 1) errors.push(`format must be 1, got ${index.format}`);
  if (!Array.isArray(index.recipes)) {
    errors.push('recipes must be an array');
    return { ok: false, errors, warnings, stats: {} };
  }
  if (index.recipes.length === 0) errors.push('the index has no recipes');
  if (index.recipes.length > MAX_RECIPES) errors.push(`${index.recipes.length} recipes, the plugin reads at most ${MAX_RECIPES}`);

  const bytes = Buffer.byteLength(JSON.stringify(index));
  if (bytes > MAX_INDEX_BYTES) errors.push(`the index is ${(bytes / 1048576).toFixed(2)} MB, the plugin reads at most 5 MB`);

  const ids = new Set();
  const prompts = new Map();
  let normalized = 0;
  for (const [i, raw] of index.recipes.entries()) {
    let recipe;
    try {
      recipe = normalizeRecipe(raw);
    } catch (error) {
      errors.push(`#${i}: ${error.message}`);
      continue;
    }
    normalized += 1;
    if (recipe.id === '') errors.push(`#${i}: the recipe has no usable id`);
    if (ids.has(recipe.id)) errors.push(`#${i}: duplicate id "${recipe.id}"`);
    ids.add(recipe.id);
    if (!recipe.title.zh && !recipe.title.en) errors.push(`#${i} (${recipe.id}): no title`);
    if (recipe.prompt.length < 20) errors.push(`#${i} (${recipe.id}): prompt shorter than 20 characters`);
    if (recipe.prompt.length > 8000) errors.push(`#${i} (${recipe.id}): prompt longer than the plugin's 8000 limit`);
    // normalizeRecipe 会把不认识的 category 悄悄换成默认值；校验要看原始值。
    const rawCategory = raw?.category;
    if (rawCategory !== undefined && !CATEGORIES.includes(String(rawCategory))) {
      errors.push(`#${i} (${recipe.id}): bad category "${String(rawCategory).slice(0, 30)}"`);
    }
    if (!CATEGORIES.includes(recipe.category)) errors.push(`#${i} (${recipe.id}): bad category "${recipe.category}"`);
    if (raw.prompt !== undefined && String(raw.prompt).length > 8000) warnings.push(`#${i} (${recipe.id}): prompt was truncated on read`);
    if (recipe.slots.length > 8) errors.push(`#${i} (${recipe.id}): ${recipe.slots.length} blanks, at most 8`);
    if (recipe.tags.length > 6) errors.push(`#${i} (${recipe.id}): ${recipe.tags.length} tags, at most 6`);
    if (recipe.inputs.length > 6) errors.push(`#${i} (${recipe.id}): ${recipe.inputs.length} input images, at most 6`);
    // normalizeRecipe 会把非 https 的封面直接丢掉；要拿原始条目才看得出来。
    const rawCover = raw?.cover;
    if (typeof rawCover === 'string' && rawCover.trim() !== '' && !/^https:\/\//.test(rawCover.trim())) {
      errors.push(`#${i} (${recipe.id}): cover is not an https URL ("${rawCover.slice(0, 60)}")`);
    }
    if (recipe.cover && !/^https:\/\//.test(recipe.cover)) errors.push(`#${i} (${recipe.id}): cover is not an https URL`);
    if (!recipe.cover) warnings.push(`#${i} (${recipe.id}): no cover`);
    // 每条都必须是原文可复现的映射：prompt 里的 {{slot}} 与 slots 一一对应（normalizeRecipe 已经保证）
    const key = recipe.prompt.replace(/\s+/g, ' ').trim();
    if (prompts.has(key)) warnings.push(`#${i} (${recipe.id}): same prompt as "${prompts.get(key)}"`);
    else prompts.set(key, recipe.id);
    // 署名是 CC BY 4.0 的义务，也是面板上要显示的信息
    if (!recipe.author) errors.push(`#${i} (${recipe.id}): no author`);
    if (!recipe.source?.repo) errors.push(`#${i} (${recipe.id}): no source.repo`);
    // 单花括号占位符（上游混用写法残留）：挖掉合法的 {{slot}} 后不该还有花括号
    const stray = String(raw.prompt ?? '').replace(/\{\{\s*[A-Za-z][A-Za-z0-9_]{0,31}\s*\}\}/g, '');
    if (/[{}]/.test(stray) && !String(raw.prompt ?? '').trim().startsWith('{')) {
      const at = stray.search(/[{}]/);
      errors.push(`#${i} (${recipe.id}): a stray brace in the prompt ("${stray.slice(Math.max(0, at - 15), at + 15)}")`);
    }
    // 空位默认值不能为空：插件会退化成把空位名写进提示词
    for (const slot of recipe.slots) {
      if (!slot.default || slot.default.trim() === '') errors.push(`#${i} (${recipe.id}): the blank "${slot.name}" has no default`);
    }
    // 提示词里不允许有链接（插件规则）
    if (/https?:\/\//i.test(recipe.prompt)) errors.push(`#${i} (${recipe.id}): the prompt contains a link`);
  }

  const stats = {
    recipes: index.recipes.length,
    normalized,
    bytes,
    mb: Number((bytes / 1048576).toFixed(2)),
    withCover: index.recipes.filter((r) => r.cover).length,
    withInputs: index.recipes.filter((r) => Array.isArray(r.inputs) && r.inputs.length > 0).length,
    withSlots: index.recipes.filter((r) => Array.isArray(r.slots) && r.slots.length > 0).length,
    categories: countBy(index.recipes.map((r) => r.category)),
    duplicatePrompts: warnings.filter((w) => w.includes('same prompt')).length,
  };

  return { ok: errors.length === 0, errors, warnings, stats };
}

function countBy(list) {
  const out = {};
  for (const v of list) out[v] = (out[v] ?? 0) + 1;
  return out;
}

const readJson = (file) => JSON.parse(readFileSync(file, 'utf8'));

function main() {
  const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
  const files = process.argv.slice(2);
  const targets = files.length > 0 ? files : INDEX_FILES.filter((f) => existsSync(join(ROOT, f))).map((f) => join(ROOT, f));
  let failed = false;
  for (const file of targets) {
    let index;
    try {
      index = readJson(file);
    } catch (error) {
      if (files.length === 0 && error.code === 'ENOENT') continue;
      console.error(`${file}: ${error.message}`);
      failed = true;
      continue;
    }
    const got = validateIndex(index);
    const name = file.split('/').pop();
    console.log(`${name}: ${got.stats.recipes} recipes, ${got.stats.mb} MB, ${got.stats.withCover} covers, ${got.stats.withSlots} with blanks, ${got.stats.duplicatePrompts} duplicate prompts`);
    for (const w of got.warnings.slice(0, 10)) console.warn(`  warning: ${w}`);
    for (const e of got.errors) console.error(`  error: ${e}`);
    if (!got.ok) failed = true;
  }
  if (failed) process.exitCode = 1;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) main();
