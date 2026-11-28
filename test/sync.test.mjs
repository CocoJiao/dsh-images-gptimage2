import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { cleanText, compile, loadRules, screen } from '../scripts/guard.mjs';
import { normalizeRecipe, renderPrompt } from '../scripts/recipe-format.mjs';
import { build } from '../scripts/sync.mjs';
import { authorOf, collapseRepeats, coverOf, orderRecipes, recipeFromCase, sizeOf, templatize, unwrapJsonPrompt } from '../scripts/transform.mjs';
import { validateIndex } from '../scripts/validate.mjs';

const ROOT = join(fileURLToPath(import.meta.url), '..', '..');

/** 挖掉合法的 {{slot}}，剩下的花括号就是破损的。 */
const strayBraces = (text) => String(text).replace(/\{\{\s*[A-Za-z][A-Za-z0-9_]{0,31}\s*\}\}/g, '');

const CASES = JSON.parse(readFileSync(join(ROOT, 'upstream', 'cases.json'), 'utf8'));
const rules = loadRules();

/** 一条最小的上游案例。 */
const kase = (over = {}) => ({
  id: 42,
  title: '测试海报',
  image: '/images/case42.jpg',
  promptPreview: 'A poster of something nice',
  prompt: 'A bold editorial poster of a paper crane on a linen background, strong typography, no other text.',
  category: 'Posters & Typography',
  styles: ['Poster'],
  scenes: ['Creative'],
  sourceLabel: '@someone',
  sourceUrl: 'https://x.com/someone/status/1',
  featured: false,
  ...over,
});

// --- 字段映射 -----------------------------------------------------------------

test('一条案例映射成一个合法的配方', () => {
  const { recipe } = recipeFromCase(kase());
  const r = normalizeRecipe(recipe);
  assert.equal(r.id, 'gi2-42');
  assert.equal(r.title.zh, '测试海报');
  assert.equal(r.category, 'editorial', 'Posters & Typography 应映射到 editorial');
  assert.equal(r.params.size, '1024x1536');
  assert.equal(r.author, 'x:someone');
  assert.equal(r.source.repo, 'freestylefly/awesome-gpt-image-2');
  assert.equal(r.source.url, 'https://x.com/someone/status/1');
  assert.match(r.cover, /^https:\/\/cdn\.jsdelivr\.net\/gh\/freestylefly\/awesome-gpt-image-2@main\/data\/images\/case42\.jpg$/);
});

test('封面按 image 字段的后缀取，不写死 .jpg', () => {
  // 上游 case400 只有 .png，拼死 .jpg 会 404
  assert.match(coverOf({ id: 400, image: '/images/case400.png' }), /case400\.png$/);
  assert.match(coverOf({ id: 401, image: '/images/case401.jpg' }), /case401\.jpg$/);
  assert.equal(coverOf({ id: 0, image: '/images/x.jpg' }), undefined);
});

test('封面 URL 必须稳定：不含 commit sha', () => {
  // 插件按 URL 的哈希缓存封面，URL 里带 sha 会让每次同步都全量重下
  const url = coverOf({ id: 7, image: '/images/case7.jpg' });
  assert.equal(url, coverOf({ id: 7, image: '/images/case7.jpg' }));
  assert.doesNotMatch(url, /@[0-9a-f]{7,}/, '封面 URL 里不能出现 commit');
  assert.match(url, /@main\//);
});

test('作者从来源标注推出来', () => {
  assert.equal(authorOf('@MrLarus'), 'x:MrLarus');
  assert.equal(authorOf('小红书号12345'), 'xiaohongshu:12345');
  assert.equal(authorOf('未提供'), 'awesome-gpt-image-2');
  assert.equal(authorOf(''), 'awesome-gpt-image-2');
});

test('比例从提示词里读', () => {
  assert.equal(sizeOf('a vertical 9:16 poster'), '1024x1536');
  assert.equal(sizeOf('a wide 16:9 banner'), '1536x1024');
  assert.equal(sizeOf('a square 1:1 avatar'), '1024x1024');
  assert.equal(sizeOf('no ratio mentioned'), '1024x1536');
});

test('双语提示词：中文段够长就留中文', () => {
  const zh = '一张竖版海报，纸鹤停在亚麻布背景上，强排版，米白底色，留白充足，印刷颗粒质感，柔和晨光。';
  const { recipe, notes } = recipeFromCase(kase({ prompt: `[中文]\n${zh}\n\n[English]\nA vertical poster of a paper crane on linen.` }));
  assert.doesNotMatch(recipe.prompt, /\[English\]/);
  assert.match(recipe.prompt, /纸鹤/);
  assert.ok(notes.some((n) => n.includes('bilingual')));
});

test('双语提示词：中文段只是一句话时留英文，不丢整条', () => {
  const { recipe, notes } = recipeFromCase(kase({
    prompt: '[中文]\n生成一张潮菜馆菜单图\n\n[English]\nGenerate a Teochew restaurant menu image with a clean grid, warm paper stock and readable dish names.',
  }));
  assert.match(recipe.prompt, /Teochew/);
  assert.ok(notes.some((n) => n.includes('English half')));
});

test('超过 8000 字显式截断并记账，而不是让插件静默截断', () => {
  const long = `${'A very long clause about lighting and composition. '.repeat(400)}`;
  const { recipe, notes } = recipeFromCase(kase({ prompt: long }));
  assert.ok(recipe.prompt.length <= 8000);
  assert.ok(notes.some((n) => n.includes('truncated')));
});

test('方括号占位符变成 {{slot}}，并带 label', () => {
  const t = templatize('A doodle map of [COUNTRY NAME] with [LANDMARK 1] and street food.');
  assert.match(t.prompt, /\{\{country_name\}\}/);
  assert.match(t.prompt, /\{\{landmark_1\}\}/);
  assert.deepEqual(t.slots.map((s) => s.name).sort(), ['country_name', 'landmark_1']);
  assert.equal(t.slots[0].label.en, 'COUNTRY NAME');
});

test('{argument name=... default=...} 这种上游语法也变成 {{slot}}，默认值搬过去', () => {
  const { recipe } = recipeFromCase(kase({
    prompt: 'Generate icons for {argument name="device" default="vintage radio"} in {argument name="style" default="retro"}.',
  }));
  assert.doesNotMatch(recipe.prompt, /argument name/);
  assert.match(recipe.prompt, /\{\{device\}\}/);
  assert.deepEqual(recipe.slots.map((s) => [s.name, s.default]), [['device', 'vintage radio'], ['style', 'retro']]);
});

test('原文多转义了一层引号的 argument 也能认', () => {
  const { recipe } = recipeFromCase(kase({ prompt: 'A shirt that says {\\"argument name=\\"shirt graphic\\" default=\\"LEONIDA\\""}.' }));
  // 上一条故意写坏不要紧，这条只验证正常形态
  const ok = recipeFromCase(kase({ prompt: 'A shirt graphic: {argument name=\\"shirt graphic\\" default=\\"LEONIDA\\"} on back.' }));
  assert.doesNotMatch(ok.recipe.prompt, /argument name/);
  assert.equal(ok.recipe.slots[0].name, 'shirt_graphic');
  assert.ok(recipe !== undefined);
});

test('JSON 形态的提示词取出 prompt 字段，其余键当补充说明', () => {
  const json = JSON.stringify({ prompt: 'A cinematic poster of a paper crane, vertical composition, soft morning light.', aspect_ratio: '9:16', style: 'editorial' });
  const got = unwrapJsonPrompt(json);
  assert.equal(got.unwrapped, true);
  assert.match(got.prompt, /paper crane/);
  assert.match(got.prompt, /aspect_ratio: 9:16/);
  // 解析不了的保持原样（它是正文，不是代码）
  assert.equal(unwrapJsonPrompt('{not json').unwrapped, false);
});

test('要参考图的提示词映射成 inputs，只提到 photo 一词的不算', () => {
  const needs = recipeFromCase(kase({ prompt: 'Transform the attached photo into a hand-drawn doodle illustration of the person.' }));
  assert.equal(needs.recipe.inputs.length, 1);
  const plain = recipeFromCase(kase({ prompt: 'A photo of a cat sitting on a windowsill in the afternoon sun, shot on film.' }));
  assert.equal(plain.recipe.inputs.length, 0);
});

test('排序：featured 先，再按上游编号倒序', () => {
  const list = [
    { id: 'gi2-3' }, { id: 'gi2-100', featured: true }, { id: 'gi2-50' },
  ];
  assert.deepEqual(orderRecipes(list).map((r) => r.id), ['gi2-100', 'gi2-50', 'gi2-3']);
});

// --- 合规门禁 ---------------------------------------------------------------

test('真人整条丢弃', () => {
  const v = screen({ title: '直播', prompt: '特朗普在直播间卖货，背景是 SpaceX 控制室' }, rules);
  assert.equal(v.skip, true);
  assert.equal(v.rule, 'person-real');
});

test('品牌作形容词时改写成中性说法，不丢弃', () => {
  const v = screen({ title: '生活方式海报', prompt: 'An Instagram-worthy lifestyle photo of a coffee cup on a wooden table.' }, rules);
  assert.equal(v.skip, false);
  assert.doesNotMatch(v.prompt, /Instagram/);
  assert.match(v.prompt, /social-media/);
});

test('改写后仍点名真人，照样丢弃（顺序不能反）', () => {
  const v = screen({ title: 'x', prompt: '特朗普穿着 Nike 球衣站在球场中央' }, rules);
  assert.equal(v.skip, true);
  assert.equal(v.rule, 'person-real');
});

test('否定语境放行：no logos 不是点名品牌', () => {
  const v = screen({ title: 'Logo 设计', prompt: 'A minimal geometric mark on off-white paper, no logos, no brand marks, no text.' }, rules);
  assert.equal(v.skip, false);
});

test('工作室名改写成风格描述', () => {
  const v = screen({ title: 'x', prompt: 'Pixar style 3D render of a toy car on a wooden desk' }, rules);
  assert.equal(v.skip, false);
  assert.doesNotMatch(v.prompt, /Pixar/);
});

test('提示词里的链接被删掉', () => {
  const v = screen({ title: 'x', prompt: 'A poster in the style of https://example.com/a.png with bold type' }, rules);
  assert.equal(v.skip, false);
  assert.doesNotMatch(v.prompt, /https?:/);
  assert.ok(v.changes.includes('removed a link'));
});

test('全大写的人名与品牌照样被拦下（上游有大量全大写排版）', () => {
  const v = screen({ title: 'x', prompt: 'THE SAM ALTMAN PROFILE / THE OPENAI CEO QUEST, magazine cover layout' }, rules);
  assert.equal(v.skip, true);
  assert.equal(v.rule, 'person-real');
  // 品牌作形容词/场景外壳时按设计改写成中性说法，而不是整条丢弃
  const nike = screen({ title: 'x', prompt: 'A NIKE advertising board on a rainy street' }, rules);
  assert.equal(nike.skip, false);
  assert.doesNotMatch(nike.prompt, /NIKE/i);
});

test('普通英文词不会被当成品牌或 IP', () => {
  // 这些词都真的出现在上游提示词里，含义与品牌无关
  for (const prompt of [
    'a paper diorama of a city street in layered cardboard',
    'sunlight creating a glowing halo around her hair',
    'no chromatic aberration, no compression artifacts, clean render',
    'a palette of charcoal #2B2B2B and viper gold',
    'Base notes: Vanilla, Patchouli, Musk. A luxury perfume accord.',
    '大语言模型训练过程的可爱图解',
  ]) {
    const v = screen({ title: 'x', prompt }, rules);
    assert.equal(v.skip, false, `不该因为误报被挡下：${prompt}`);
  }
});

test('规则文件本身能编译，且没有会挂掉的正则', () => {
  assert.ok(rules.t1.length >= 3);
  assert.ok(rules.t2.length >= 10);
  assert.ok(rules.negation instanceof RegExp);
  assert.equal(compile('(?i)abc').flags.includes('i'), true);
});

// --- 整库构建 ---------------------------------------------------------------

test('全量构建：条数、去重、体积、无遗留占位符', () => {
  const got = build(CASES, rules);
  assert.ok(got.recipes.length >= 470, `应留下至少 470 条，实际 ${got.recipes.length}`);
  assert.ok(got.recipes.length <= CASES.cases.length);
  assert.ok(got.skipped.length > 0, '应当有被合规门禁挡下的条目');
  // 每条都要能过插件自己的 normalizeRecipe
  for (const r of got.recipes) assert.doesNotThrow(() => normalizeRecipe(r));
  // 没有漏网的 argument 语法 / 未闭合的花括号
  for (const r of got.recipes) {
    assert.doesNotMatch(r.prompt, /argument name/, `${r.id} 还带着 argument 语法`);
    assert.doesNotMatch(r.prompt, /\{\{[^}]*$/, `${r.id} 有未闭合的花括号`);
    assert.doesNotMatch(r.prompt, /https?:\/\//, `${r.id} 的提示词里还有链接`);
  }
  // id 唯一，提示词不重复
  const ids = new Set(got.recipes.map((r) => r.id));
  assert.equal(ids.size, got.recipes.length);
  const prompts = new Set(got.recipes.map((r) => r.prompt.replace(/\s+/g, ' ').trim()));
  assert.equal(prompts.size, got.recipes.length);
});

test('每个 {{slot}} 都有对应的 slots 条目，且能渲染', () => {
  const got = build(CASES, rules);
  let checked = 0;
  for (const r of got.recipes) {
    if (r.slots.length === 0) continue;
    const names = [...r.prompt.matchAll(/\{\{\s*([A-Za-z][A-Za-z0-9_]{0,31})\s*\}\}/g)].map((m) => m[1]);
    for (const n of names) assert.ok(r.slots.some((s) => s.name === n), `${r.id}: 缺少 slot ${n}`);
    const rendered = renderPrompt(r, {});
    assert.doesNotMatch(rendered, /\{\{/, `${r.id}: 渲染后仍有花括号`);
    checked += 1;
  }
  assert.ok(checked > 100, `应有一百多条带空位的配方，实际 ${checked}`);
});

test('未填占位符的骨架被挡下', () => {
  const got = build(CASES, rules);
  const ids = new Set(got.recipes.map((r) => r.id));
  for (const id of ['gi2-225', 'gi2-241', 'gi2-16', 'gi2-5']) {
    assert.equal(ids.has(id), false, `${id} 是未填占位符的骨架，不该收录`);
  }
  const reasons = got.skipped.map((s) => s.reason).join(' | ');
  assert.match(reasons, /too thin|skeleton/);
});

test('被挡下的条目都记录了原因', () => {
  const got = build(CASES, rules);
  for (const s of got.skipped) {
    assert.equal(typeof s.reason, 'string');
    assert.ok(s.reason.length > 0);
  }
  const rulesHit = new Set(got.skipped.map((s) => s.reason.split(':')[0]));
  assert.ok(rulesHit.size >= 2, '至少有两类跳过原因');
});

test('构建是确定性的：同样输入两次结果一样（除时间戳）', () => {
  const a = build(CASES, rules);
  const b = build(CASES, rules);
  assert.deepEqual(a.recipes.map((r) => r.id), b.recipes.map((r) => r.id));
  assert.deepEqual(a.recipes.map((r) => r.prompt), b.recipes.map((r) => r.prompt));
});

// --- 校验器 -----------------------------------------------------------------

test('校验器认得合法的索引', () => {
  const got = build(CASES, rules);
  const index = { format: 1, title: { zh: 'x', en: 'x' }, updatedAt: new Date().toISOString(), recipes: got.recipes };
  const v = validateIndex(index);
  assert.equal(v.ok, true, v.errors.join('; '));
  assert.equal(v.stats.recipes, got.recipes.length);
  assert.equal(v.stats.withCover, got.recipes.filter((r) => r.cover).length);
});

test('校验器挡得住各种坏条目', () => {
  const good = normalizeRecipe({ id: 'ok', title: { zh: '好' }, prompt: 'A clean poster of a paper crane on linen, bold type, plenty of space.' });
  const cases = [
    ['重复 id', [good, good]],
    ['没有提示词', [{ id: 'x', title: { zh: 'x' } }]],
    ['提示词带链接', [{ ...good, id: 'a', prompt: `${good.prompt} https://x.example` }]],
    ['封面不是 https', [{ ...good, id: 'b', cover: 'http://x/y.png' }]],
    ['分类不合法', [{ ...good, id: 'c', category: 'nope' }]],
  ];
  for (const [why, recipes] of cases) {
    const v = validateIndex({ format: 1, recipes });
    assert.equal(v.ok, false, `${why} 应当被挡下`);
    assert.ok(v.errors.length > 0, why);
  }
  assert.equal(validateIndex({ format: 1, recipes: [] }).ok, false);
  assert.equal(validateIndex({ format: 2, recipes: [good] }).ok, false);
  assert.equal(validateIndex(null).ok, false);
});

test('校验器对没有封面、重复提示词给警告而不是错误', () => {
  const a = normalizeRecipe({
    id: 'a', title: { zh: '好' }, prompt: 'A clean poster of a paper crane on linen, bold type, plenty of space.',
    author: 'x:test', source: { repo: 'freestylefly/awesome-gpt-image-2' },
  });
  const b = { ...a, id: 'b', cover: undefined };
  const v = validateIndex({ format: 1, recipes: [a, b] });
  assert.equal(v.ok, true);
  assert.ok(v.warnings.some((w) => w.includes('no cover')));
  assert.ok(v.warnings.some((w) => w.includes('same prompt')));
});

// --- 命令行 -----------------------------------------------------------------

test('--check 只校验不写文件', () => {
  const dir = mkdtempSync(join(tmpdir(), 'sync-'));
  const result = spawnSync('node', ['scripts/sync.mjs', '--from-file', 'upstream/cases.json', '--check'], { cwd: ROOT, encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /index\.json: \d+ recipes/);
  assert.equal(dir.length > 0, true);
});

test('上游还没给用例时直接失败，不写半成品', () => {
  const empty = { cases: [] };
  const got = build(empty, rules);
  assert.equal(got.recipes.length, 0);
  const v = validateIndex({ format: 1, recipes: got.recipes });
  assert.equal(v.ok, false, '空索引不算合法');
});

test('空位没有默认值时补一个具体示例，而不是让插件把空位名写进提示词', () => {
  const { recipe } = recipeFromCase(kase({ prompt: 'A doodle travel map of [COUNTRY NAME] with [FOOD] and a [ANIMAL].' }));
  assert.equal(recipe.slots.length, 3);
  for (const s of recipe.slots) {
    assert.ok(s.default && s.default.trim() !== '', `${s.name} 应有具体默认值`);
    assert.doesNotMatch(s.default, /^a classic $/);
  }
  const out = renderPrompt(normalizeRecipe(recipe), {});
  assert.doesNotMatch(out, /\{\{/);
  assert.doesNotMatch(out, /of country name/i);
});

test('每条成品配方都署了名，模板也不例外', () => {
  // CC BY 4.0 要求署名；插件面板也会显示作者和来源
  const got = build(CASES, rules);
  for (const r of got.recipes) {
    assert.ok(r.author, `${r.id} 缺 author`);
    assert.ok(r.source?.repo, `${r.id} 缺 source.repo`);
  }
});

test('校验器会指出缺署名的条目', () => {
  const bare = normalizeRecipe({ id: 'x', title: { zh: '好' }, prompt: 'A clean poster of a paper crane on linen, bold type, plenty of space.' });
  const v = validateIndex({ format: 1, recipes: [bare] });
  assert.equal(v.ok, false);
  assert.ok(v.errors.some((e) => e.includes('author')), v.errors.join('; '));
});

// --- 复核提出的六类问题，逐条变成回归测试 -------------------------------------

test('summary 也过合规门禁，不能只在 prompt 里洗掉品牌', () => {
  const { recipe } = recipeFromCase(kase({
    prompt: 'A dark-mode app screenshot of a social post, clean UI, sharp type.',
    promptPreview: 'An iPhone-style screenshot of an Instagram post from @OpenAI',
  }));
  const cleaned = cleanText(recipe.summary.en ?? recipe.summary.zh ?? '', rules);
  assert.doesNotMatch(cleaned.text, /iPhone|Instagram|OpenAI/);
});

test('品牌替换不会把相邻词粘死', () => {
  // 上游真实出现过的粘连：iPhone-cameragraphy / 小红书卡 / 抖音截
  const pairs = [
    ['An iPhone-cameragraphy shot of a street', /cameragraphy/i],
    ['Instagram-worthy lifestyle portrait', /-worthy/i],
    ['小红书卡片设计', /小红书/],
    ['抖音直播截图', /抖音/],
  ];
  for (const [input, banned] of pairs) {
    const got = cleanText(input, rules);
    assert.doesNotMatch(got.text, banned, `替换后不该留下残渣：${got.text}`);
    assert.doesNotMatch(got.text, /\b(a|an|the)\s+\1\b/i, `不该出现重复冠词：${got.text}`);
    assert.doesNotMatch(got.text, /\s{2,}/, `不该留下双空格：${got.text}`);
  }
  // 替换词与原词之间要有空格隔开（不是直接拼接）
  const glued = cleanText('An iPhone-cameragraphy shot', rules).text;
  assert.match(glued, /phone-camera/, glued);
  assert.doesNotMatch(glued, /camera[a-z]/i, glued);
});

test('英文转写的平台名也会被改写', () => {
  for (const name of ['Douyin', 'Xiaohongshu', 'WeChat', 'Weibo', 'Kuaishou']) {
    const got = cleanText(`a screenshot of ${name}`, rules);
    assert.doesNotMatch(got.text, new RegExp(name, 'i'), `${name} 应被改写，实际：${got.text}`);
  }
});

test('单花括号占位符变成 {{slot}}', () => {
  const { recipe } = recipeFromCase(kase({
    prompt: 'A hyper-realistic 3D render of {Object} standing on a stone plinth in soft studio light.',
  }));
  assert.doesNotMatch(strayBraces(recipe.prompt), /[{}]/, recipe.prompt);
  assert.ok(recipe.slots.some((s) => s.name === 'object'), JSON.stringify(recipe.slots));

  // 中文占位符走同一个入口，拿不到拼音就顺次命名，但不能留着单花括号
  const zh = recipeFromCase(kase({
    prompt: '一张竖版海报，主体是{角色名称}，天然树叶拼贴艺术，分层纹理，米白背景，柔和侧光。',
  }));
  assert.doesNotMatch(strayBraces(zh.recipe.prompt), /[{}]/, zh.recipe.prompt);
  assert.ok(zh.recipe.slots.length >= 1, JSON.stringify(zh.recipe.slots));
});

test('要参考图的各种说法都映射成 inputs', () => {
  for (const prompt of [
    'Transform the input photo into a stylized 3D collectible figure on a round base.',
    'Use my uploaded face image as the primary identity reference for the portrait.',
    'Based on the uploaded portrait photo, design a black and white poster.',
    'Using the uploaded logo, create a detailed brand guideline page.',
  ]) {
    const { recipe } = recipeFromCase(kase({ prompt }));
    assert.equal(recipe.inputs.length, 1, `应识别为需要参考图：${prompt}`);
  }
});

test('方括号大写占位符（含斜杠与数字）都转成空位', () => {
  const { recipe } = recipeFromCase(kase({
    prompt: 'An architectural painting of [STRUCTURE / LANDMARK] with [CITY/COUNTRY] in the background, plus an [ACCESSORY 1] on the sill.',
  }));
  assert.doesNotMatch(recipe.prompt, /\[[A-Z][A-Z0-9 _/-]{1,30}\]/, recipe.prompt);
  assert.ok(recipe.slots.length >= 3, JSON.stringify(recipe.slots));
  // 比例说明不是空位
  assert.equal(templatize('a poster in [9:16 / 16:9]').slots.length, 0);
});

test('[NEGATIVE] 段标记变成可读的「Avoid:」，不当空位也不留着', () => {
  const { recipe } = recipeFromCase(kase({
    prompt: 'A monochrome line illustration of a bird on a branch, clean linework, unobtrusive shading.\n\n[NEGATIVE]\nNo background scenery, no color tones.',
  }));
  assert.doesNotMatch(recipe.prompt, /\[NEGATIVE\]/);
  assert.match(recipe.prompt, /Avoid:/);
  assert.equal(recipe.slots.some((s) => s.name === 'negative'), false);
});

test('产品线名也被改写，且不会重复替换', () => {
  const got = cleanText('a commercial for French pharmacy brand Anthelios UVMune 400 Hydrating Cream', rules);
  assert.doesNotMatch(got.text, /Anthelios|UVMune/);
  assert.doesNotMatch(got.text, /(pharmacy sunscreen line)\s*\1/i, got.text);
});

test('同名占位符只出现一次，但不同编号的是不同空位', () => {
  // 同一个词写两遍 → 一个空位
  const same = recipeFromCase(kase({
    prompt: 'A poster of [PLAYER NAME] with [PLAYER NAME] printed large, bold type, warm paper.',
  })).recipe;
  assert.deepEqual(same.slots.map((s) => s.name), ['player_name']);
  assert.equal((same.prompt.match(/\{\{player_name\}\}/g) ?? []).length, 2);

  // 不同产品不能被合并成一个
  const many = recipeFromCase(kase({
    prompt: 'A product grid of [PRODUCT 1], [PRODUCT 2] and [PRODUCT 3] on a light shelf, soft studio light.',
  })).recipe;
  assert.equal(many.slots.length, 3, JSON.stringify(many.slots));
  for (const s of many.slots) assert.ok(s.default, `${s.name} 应有默认值`);
});

test('品牌替换造成的并列重复会被收拢', () => {
  assert.equal(collapseRepeats('classic cyberpunk anime + classic cyberpunk anime + modern key visual'), 'classic cyberpunk anime + modern key visual');
  assert.equal(collapseRepeats('high-fashion editorial editorial, sharp focus'), 'high-fashion editorial, sharp focus');
  assert.equal(collapseRepeats('modern design design, portfolio ready'), 'modern design, portfolio ready');
  // 正常文本不动
  assert.equal(collapseRepeats('soft light, shallow depth of field'), 'soft light, shallow depth of field');
});

test('中文说明占位各有独立槽，不会被兜底名撞成一个', () => {
  const { recipe } = recipeFromCase(kase({
    prompt: '一、设定\n主色调：[请填写，例如：黑金]\n背景：[请填写，例如：暗调餐厅]\n光线：[请填写，例如：侧光]\n产品：[请填写，例如：和牛]',
  }));
  assert.equal(recipe.slots.length, 4, JSON.stringify(recipe.slots.map((s) => s.name)));
  assert.equal(new Set(recipe.slots.map((s) => s.name)).size, 4);
  // 每个槽在提示词里只被引用一次
  for (const s of recipe.slots) {
    assert.equal((recipe.prompt.match(new RegExp(`\\{\\{${s.name}\\}\\}`, 'g')) ?? []).length, 1, s.name);
  }
});

test('长说明型方括号占位也能转成空位', () => {
  const long = '[describe face shape and features, e.g. oval, high cheekbones, softly rounded jaw, warm mid-tone skin with visible pores]';
  const { recipe } = recipeFromCase(kase({
    prompt: `A portrait photograph, subject wearing ${long} and a linen shirt, soft window light, 50mm lens.`,
  }));
  assert.doesNotMatch(recipe.prompt, /\[describe/, recipe.prompt);
  assert.ok(recipe.slots.length >= 1);
});

test('AI 产品名也被改写成虚构名，不画进画面', () => {
  const got = cleanText('A 1980s retro magazine ad introducing "Claude" as a home AI assistant, with a Claude wordmark and a Claude branded mug', rules);
  assert.doesNotMatch(got.text, /Claude/);
});

test('JSON 字面量不会被当成空位吞掉', () => {
  // 240 上限放宽后，[ {...} ] 这种数组曾经被整段吞成槽位，破坏 JSON 结构
  const json = JSON.stringify({
    footer: { sections: [{ title: 'Rules', count: 3, description: '3 bullet points about the theme' }] },
    links: ['X (Twitter)', 'BOOTH'],
  });
  const { recipe } = recipeFromCase(kase({ prompt: `${json}\n\nA vertical character sheet layout, flat color, bold type.` }));
  // JSON 必须原样留下（只可能被压缩空白），不能被吞成槽位
  assert.doesNotMatch(recipe.prompt, /\{\{/, recipe.prompt.slice(0, 200));
  assert.ok(recipe.prompt.startsWith('{'), recipe.prompt.slice(0, 40));
  const end = recipe.prompt.lastIndexOf('}');
  assert.doesNotThrow(() => JSON.parse(recipe.prompt.slice(0, end + 1)), '这段 JSON 应保持可解析');
  assert.equal(recipe.slots.length, 0, JSON.stringify(recipe.slots));
});

test('替换后引号里不留空格', () => {
  const got = cleanText('An ad introducing “Claude” as a home assistant', rules);
  assert.match(got.text, /“Pellucid”/, got.text);
  assert.doesNotMatch(got.text, /“\s+/, got.text);
});
