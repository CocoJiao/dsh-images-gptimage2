// 三个新玩法源（VigoZhao 海报模板 / jau123 热度榜 / PromptFill 双语题库）的转换器测试。
//
// 这些用例全部对着 upstream/ 下的真实快照跑，而不是手写的小样本：
// 三个上游各有各的脏数据（1446 条无 title、344 条 12+ 空位、248 条带中文索引键），
// 小样本测不出「整体还能不能过插件那 8 个空位的上限」。

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { createAdmitter, dedupeKeyOf } from '../scripts/admit.mjs';
import { needsInput, neutralDefault } from '../scripts/transform.mjs';
import { loadRules, screen } from '../scripts/guard.mjs';
import { normalizeRecipe, renderPrompt } from '../scripts/recipe-format.mjs';
import { recipeFromTemplate, recipesFromTemplates } from '../scripts/sources/pf.mjs';
import { titleOf } from '../scripts/sources/jau.mjs';
import { recipesFromStyles, recipeFromStyle } from '../scripts/sources/vz.mjs';
import { recipesFromPrompts } from '../scripts/sources/jau.mjs';
import { validateIndex } from '../scripts/validate.mjs';

const ROOT = join(fileURLToPath(import.meta.url), '..', '..');
const read = (rel) => JSON.parse(readFileSync(join(ROOT, rel), 'utf8'));

const VZ = read('upstream/vz/styles.json');
const JAU = read('upstream/jau.json');
const PF = read('upstream/pf/templates.json').config;
const rules = loadRules();

/** 走一遍真实的准入链（映射 → 门禁 → 插件格式化），返回收下的配方与跳过原因。
 *  只测 normalizeRecipe 不真实：门禁会挡掉一部分，而 fillDefaults 在门禁里做。 */
function admitAll(candidates) {
  const admit = createAdmitter(rules);
  const kept = [];
  const skipped = [];
  for (const { recipe, notes } of candidates) {
    const got = admit(recipe, { notes });
    if (got.recipe) kept.push(got.recipe);
    else skipped.push(`${recipe.id}: ${got.reason}`);
  }
  return { kept, skipped };
}

/** 只过门禁，不落库——用来验证某句话是否会被拦。 */
function screenPrompt(prompt) {
  return screen({ prompt }, rules);
}

/** 挖掉合法的 {{slot}} 之后还剩花括号，就是破损占位。 */
const strayBraces = (text) => String(text).replace(/\{\{\s*[A-Za-z][A-Za-z0-9_]{0,31}\s*\}\}/g, '');

// --- VigoZhao：烘焙多余变量，让 12–14 个占位压到 8 个以内 ----------------------

test('海报模板的占位符一律不超过 8 个', () => {
  // 上游 prompt_template 中位 12 个空位、最多 14 个，插件硬上限是 8：
  // 超了就整条被 normalizeRecipe 抛掉，所以这条必须在映射阶段就成立。
  let worst = 0;
  for (const style of VZ) {
    const { recipe } = recipeFromStyle(style);
    worst = Math.max(worst, recipe.slots.length);
    assert.ok(recipe.slots.length <= 8, `${style.style_slug} 有 ${recipe.slots.length} 个空位`);
  }
  assert.ok(worst >= 6, `压缩过度：最多只有 ${worst} 个空位，模板会变得没得调`);
});

test('系统变量被烘成实文，不留给用户填', () => {
  // ASPECT_RATIO / STYLE_FIDELITY_ANCHORS / SOURCE_CONTENT_TO_AVOID 的示例值是空的，
  // 留成空位就等于把空位名写进提示词（"Exclude source content to avoid"）。
  const { recipe } = recipeFromStyle(VZ.find((s) => s.style_slug === 'acid-burst-motion-type'));
  assert.doesNotMatch(recipe.prompt, /\{ASPECT_RATIO\}|\{STYLE_FIDELITY_ANCHORS\}|\{SOURCE_CONTENT_TO_AVOID\}/);
  assert.match(recipe.prompt, /\b9:16\b/);
  assert.equal(strayBraces(recipe.prompt).includes('{'), false);
});

test('每个空位都有能直接出图的默认值，且不超插件的 400 字上限', () => {
  for (const style of VZ) {
    const { recipe } = recipeFromStyle(style);
    for (const slot of recipe.slots) {
      assert.ok(String(slot.default ?? '').trim() !== '', `${recipe.id}/${slot.name} 没默认值`);
      assert.ok(slot.default.length <= 400, `${recipe.id}/${slot.name} 默认值 ${slot.default.length} 字`);
    }
  }
});

test('超长 slug 截断后仍然唯一', () => {
  // slugify 自己先截 40 字符：chromatic-gesture-characters-part-36-set-02/03/04 会撞成同一个 id
  const ids = VZ.map((s) => recipeFromStyle(s).recipe.id);
  assert.equal(new Set(ids).size, ids.length, '出现重复 id');
  for (const id of ids) assert.match(id, /^[a-z0-9][a-z0-9-]{0,47}$/);
});

test('海报模板整源能过校验器', () => {
  const { candidates } = recipesFromStyles(VZ);
  const { kept, skipped } = admitAll(candidates);
  assert.ok(kept.length > 280, `只收下 ${kept.length} 条`);
  const v = validateIndex({ format: 1, recipes: kept });
  assert.deepEqual(v.errors, []);
  // 跳过的必须都是合规拦截，不能是格式问题
  for (const line of skipped) {
    assert.match(line, /(person-real|character-copyright|brand-in-scene|same prompt)/, line);
  }
});

// --- jau123：上游 100% 没有 title，只能从正文里榨 ------------------------------

test('热度榜能从正文里榨出标题，而不是把整段提示词当标题', () => {
  const samples = [
    ['9:16 vertical. A serene tea ceremony on a wooden veranda, morning light, shallow depth of field.', /tea ceremony/i],
    ['1. 一张俯拍的美食摄影，木质桌面上摆着日式便当，暖光，浅景深，质感细腻', /俯拍|美食/],
    ['{"subject": "an origami crane on a wet street", "style": "cinematic", "resolution": "8K"}', /origami/i],
  ];
  for (const [input, want] of samples) {
    const got = titleOf(input);
    assert.match(got, want, `拿到的标题是 ${JSON.stringify(got)}`);
    assert.doesNotMatch(got, /^\d{1,2}\s*[:：]\s*\d{1,2}/, '标题不该以比例开头');
  }
});

test('榨不出标题时返回空串，交给「作者 · 类目」兜底', () => {
  // 只写作者名会得到 "Meem" 这种 4 字标题，面板上完全看不出是什么
  for (const input of ['[BRAND NAME]', 'BRAND NAME', '{argument name="x" default="y"}', '']) {
    assert.equal(titleOf(input), '');
  }
});

test('纯大写变量不当标题（大小写敏感，否则等于匹配任意三个字）', () => {
  assert.equal(titleOf('SUBJECT_ACTION'), '');
  assert.notEqual(titleOf('A quiet street at dawn'), '');
});

// --- PromptFill：重复出现的同名空位要拆成彼此独立的空位 ------------------------

test('同一段正文里重复出现的空位被拆开，各填各的', () => {
  const grid = PF.find((t) => t.id === 'tpl_photo_grid');
  const { recipe, notes } = recipeFromTemplate(grid);
  const names = recipe.slots.map((s) => s.name);
  assert.equal(new Set(names).size, names.length, `空位名重复：${names.join(',')}`);
  assert.ok(names.includes('grid_pose_1'), names.join(','));
  // 拆开之后每个都要有自己的值，不能全靠第一个
  const defaults = new Set(recipe.slots.map((s) => s.default));
  assert.ok(defaults.size > 4, `默认值几乎一样，说明没拆开：${[...defaults].slice(0, 3).join(' | ')}`);
  assert.ok(notes.some((n) => /expanded \d+ repeated blanks/.test(n)), notes.join('; '));
  assert.doesNotMatch(renderPrompt(normalizeRecipe(recipe), {}), /\{\{/);
});

test('视频模板被挡在门外', () => {
  const video = PF.filter((t) => t.type === 'video' || t.videoUrl);
  assert.ok(video.length > 0, '快照里应该有视频模板');
  for (const item of video) assert.throws(() => recipeFromTemplate(item), /video/);
  const { skipped } = recipesFromTemplates(PF);
  assert.ok(skipped.some((s) => s.reason === 'mapping failed: this is a video template, not an image one'));
});

test('连不上的图床走 wsrv 代理，能直连的保持原样', () => {
  // cms-assets.youmind.com 在本机 TCP 不可达；插件对自定义源没有镜像回退，封面就是空图
  const proxied = PF.filter((t) => String(t.imageUrl ?? '').includes('cms-assets.youmind.com'));
  assert.ok(proxied.length > 0);
  for (const item of proxied.slice(0, 5)) {
    const { recipe } = recipeFromTemplate(item);
    assert.match(recipe.cover, /^https:\/\/wsrv\.nl\/\?url=https%3A%2F%2F/);
  }
  const direct = PF.find((t) => String(t.imageUrl ?? '').includes('raw.githubusercontent.com'));
  assert.match(recipeFromTemplate(direct).recipe.cover, /^https:\/\/raw\.githubusercontent\.com\//);
});

test('双语题库整源能过校验器', () => {
  const { candidates } = recipesFromTemplates(PF);
  const { kept, skipped } = admitAll(candidates);
  assert.ok(kept.length > 220, `只收下 ${kept.length} 条`);
  const v = validateIndex({ format: 1, recipes: kept });
  assert.deepEqual(v.errors, []);
  for (const line of skipped) {
    assert.match(line, /(person-real|character-copyright|brand-in-scene|same prompt|broken brace)/, line);
  }
});

// --- 去重键：只压紧邻重复词，不抹平空位名 --------------------------------------

test('两个源收尾重复词不同，仍算同一条', () => {
  // 案例库 "modern design" vs 热门榜 "modern design design"
  assert.equal(
    dedupeKeyOf('A product shot. Style: modern design.'),
    dedupeKeyOf('A product shot. Style: modern design design.'),
  );
});

test('只靠空位名区分的模板不算重复', () => {
  // 案例库 gi2-145..148 正文逐字相同，靠 {argument name="platform"} 区分场景；
  // 早一版把空位名也抹平，一次误杀 21 条。
  assert.notEqual(dedupeKeyOf('A {{platform}} product page for {{robot_model}}'), dedupeKeyOf('A {{scene}} product page for {{robot_model}}'));
});

// --- 空位形态：插件只认 [A-Za-z][A-Za-z0-9_]{0,31} ------------------------------

test('嵌套路径式空位被改成插件认得的空位名，而不是原样输出花括号', () => {
  // jw-2016559834456273296 的正文是 JSON 提示词，里面写着
  // {{USER_CUSTOMIZATION.product_description}}；插件匹配不到带点号的形态，
  // 用户看到的就是一对花括号。取末段当空位名，并给一个能出图的默认值。
  const admit = createAdmitter(rules);
  const { recipe } = admit({
    id: 'nested-slot',
    title: { en: 'Nested slot' },
    prompt: 'A JSON prompt with {{USER_CUSTOMIZATION.product_description}} rendered on pure black, hero lighting, no props.',
    slots: [],
    category: 'product',
    author: 'x:someone',
    source: { repo: 'jau123/nanobanana-trending-prompts' },
  });
  assert.ok(recipe, '这条应该被收下');
  assert.doesNotMatch(recipe.prompt, /\{\{[^}]*\./);
  assert.match(recipe.prompt, /\{\{product_description\}\}/);
  const slot = recipe.slots.find((s) => s.name === 'product_description');
  assert.ok(slot?.default, '空位要有能出图的默认值');
  assert.doesNotMatch(renderPrompt(normalizeRecipe(recipe), {}), /\{\{/);
});

test('每个成品的正文都能被插件渲染成不含花括号的提示词', () => {
  // 五个文件都过一遍真实的 renderPrompt：空位名不合规、默认值缺失，都会在这里露出来
  const files = ['index.json', 'templates.json', 'cookbook.json', 'trending.json', 'promptfill.json'];
  for (const file of files) {
    const doc = read(file);
    for (const recipe of doc.recipes) {
      const out = renderPrompt(normalizeRecipe(recipe), {});
      assert.doesNotMatch(out, /\{\{/, `${file} / ${recipe.id} 渲染后还留着花括号`);
    }
  }
});

test('要求用户出图的说法都被认成需要参考图', () => {
  // 这一类的措辞很绕：不是 "reference image"，而是 "Use uploaded selfie"、"Exact uploaded bottle"、
  // "based on the attached logo"、"the person I uploaded"、"reference_mode: strict"。
  // 漏掉的后果是用户点生成时没有图可传，所以专门扫一遍。
  const needs = [
    'Use uploaded selfie as ONLY face reference; preserve everything else.',
    'Exact uploaded {{bottle_name}} bottle (label unchanged).',
    'A premium 3D stylized version of attached logo, rendered in crystal.',
    'Hyper-realistic shot of a young man use image uploaded, leaning on a car.',
    '"subject_configuration": { "identity": { "name": "the person I uploaded", "reference_mode": "strict_identity_match" } }',
    '参考照片里的人保持同一张脸',
  ];
  for (const prompt of needs) assert.equal(needsInput(prompt), true, prompt);

  // 反例：只是画面里出现 photo / image 这个词，不该向用户索图。
  const plain = [
    'a photo of a cat sitting on a windowsill at dawn',
    'a glossy magazine cover with the headline "IMAGE" in bold serif',
    'a woman attached to a parachute, mid-air, golden hour',
  ];
  for (const prompt of plain) assert.equal(needsInput(prompt), false, prompt);
});

test('双语题库不把「可选底图」当成必需参考图', () => {
  // 上游每条都带 baseImage: "optional_base_image"，那是「可以提供」而不是「必须提供」。
  // 早先把它当必需项，234 条全部向用户索图，纯文字能出图的模板反而被挡住。
  const doc = JSON.parse(readFileSync(join(ROOT, 'upstream/pf/templates.json'), 'utf8'));
  const config = doc.config.filter((item) => !item.videoUrl && item.type !== 'video');
  const recipes = recipesFromTemplates(config).candidates;
  const asking = recipes.filter((r) => (r.inputs ?? []).length > 0);
  assert.ok(recipes.length > 200, `only ${recipes.length} recipes`);
  assert.ok(asking.length < recipes.length / 2, `${asking.length}/${recipes.length} ask for a photo`);
  // 真要图的那几条，正文里必须真的提到上传或参考图。
  for (const r of asking) assert.match(r.prompt, /upload|reference|attached/i, r.id);
});

test('空位默认值不会等于空位名（用户不填就等于没写）', () => {
  // 上游大量用 `[BRAND NAME]` 这类占位并把标签也写成 "brand name"，
  // 早先的兜底直接拿标签当默认值，面板上每个空位都预填 "BRAND NAME"。
  const flat = (v) => String(v ?? '').trim().toLowerCase().replace(/[\s_-]+/g, ' ');
  const { kept: recipes } = admitAll([...recipesFromStyles(VZ).candidates, ...recipesFromPrompts(JAU).candidates]);
  let same = 0;
  for (const r of recipes) {
    for (const s of r.slots ?? []) {
      if (!/^[a-z]+$/.test(s.name) && flat(s.default) === flat(s.name)) same += 1;
    }
  }
  assert.equal(same, 0, `${same} blanks fall back to their own name`);
});

test('空位名里点名的品牌会被换掉，面板上看不到品牌', () => {
  // 上游有 adidas_original / lego_typography_theme 这类把品牌写进变量名的情况。
  const { kept: recipes } = admitAll(recipesFromPrompts(JAU).candidates);
  const branded = recipes.filter((r) => (r.slots ?? []).some((s) => /adidas|nike|lego|barbie|crocs/i.test(s.name + JSON.stringify(s.label))));
  assert.deepEqual(branded.map((r) => r.id), []);
});

test('「别照抄参考图」不算要用户上传，版式参照也不算', () => {
  // 海报手册大量在 source_content_to_avoid 里写「不要复刻参考图里的元素」，
  // 早先一律当成索图，cookbook 15 条被误标；「close to the source image length」是排版参照。
  const no = [
    'Avoid copying anything from the reference image. Keep the layout only.',
    'Do not use the reference image as a direct image-to-image remake.',
    'Main prop or attached object: a ceramic jug.',
    'Tall vertical samples should read as one continuous scrolling poster, close to the source image length.',
    'Avoid real logos, watermarks, copied source text, snowboarding and any direct recreation of the source image.',
  ];
  for (const prompt of no) assert.equal(needsInput(prompt), false, prompt);

  // 真索图的新说法：original photo / 上传产品 / Input images: / Image 2: style reference。
  const yes = [
    'Transform the original photo into a 64K DSLR shot.',
    'Keep the original photo fully realistic.',
    '"color_palette": "retain original colors from source image"',
    '以上传产品为中心主体，保持包装文字清晰。',
    '9:16 image in the "Orange Brush" style using Image 2 as style reference only. Input images: Image 2: style reference',
  ];
  for (const prompt of yes) assert.equal(needsInput(prompt), true, prompt);
});

test('品牌/IP 写进默认值时换成正对该空位的具体示例', () => {
  // 以前一律换成 "a classic example"，"Photographic subject: a classic example" 只是换了个病句。
  assert.equal(neutralDefault('game_title'), 'STARFALL');
  assert.equal(neutralDefault('shell'), 'the aluminium shell');
  // subject 在模板里几乎都是人像位（"portrait of {{subject}}"），默认值要是个人。
  assert.equal(neutralDefault('subject'), 'a woman in her early thirties');
  // 后缀编号的名字要能回退到词干上的示例（city_2 → city）。
  assert.equal(neutralDefault('city_2'), neutralDefault('city'));
});

test('通用词不会被当成游戏或人名拦下', () => {
  // rules.json 里 Battlefield 只匹配 "Battlefield 6"/"Battlefield V"；
  // Trump/Modi/Messi 加了词边界，否则 trumpet → trump、modify → modi 会被静默丢弃。
  const pass = ['ruined battlefield with rocky terrain', 'a chrome trumpet bell', 'modify the layout', 'momentum'];
  for (const prompt of pass) assert.equal(screenPrompt(prompt).skip, false, prompt);
  const stop = ['Battlefield 6 key art', 'Battlefield V poster', 'a photo of a woman with a Trump-style red tie'];
  for (const prompt of stop) assert.equal(screenPrompt(prompt).skip, true, prompt);
});

test('摘要不会以操作指令或表单标签开头', () => {
  // 上游有一批提示词写成了表单：「Enter the brand name here. Goal: Generate …」、
  // 「Input Variable: Any Famous Building - …」，卡片正文读起来像要用户先填表。
  const { kept } = admitAll(recipesFromPrompts(JAU).candidates);
  const LEAD = /^(?:enter|input\b|type\b|insert|write|provide|specify|fill|add|choose|select|upload|goal\s*[:：]|instructions?|note\s*[:：]|create one final)/i;
  const bad = kept.filter((r) => LEAD.test(String(r.summary?.en ?? '').trim())).map((r) => `${r.id}: ${r.summary.en.slice(0, 60)}`);
  assert.deepEqual(bad, []);
});

test('摘要里占位符被清掉后不留半句', () => {
  const { kept } = admitAll(recipesFromPrompts(JAU).candidates);
  // 「a stylized logo icon of is transformed」/「a soft-focus photograph of a, seen through」
  const BROKEN = /\b(?:of|for|with|from|in|on|at|to|by)\s+(?:is|are|was|were|will|would|into)\s|\b(?:the|a|an)\s*[,.;:]/i;
  const bad = kept.filter((r) => BROKEN.test(String(r.summary?.en ?? ''))).map((r) => `${r.id}: ${r.summary.en.slice(0, 80)}`);
  assert.deepEqual(bad, []);
});

test('品牌名后面跟着型号时整段换掉，不留半截型号', () => {
  // 只换品牌名会留下 "an off-road SUV Defender" / "a retro basketball sneaker 1 High OG"，
  // 所以型号要一起吃掉；反过来像素画的 sprite 不是饮料 Sprite，不能被换。
  const cases = [
    ['leaning against a Land Rover Defender in a garage', 'an off-road SUV'],
    ['an infographic of Nike Air Jordan 1 High OG sneaker', 'a retro basketball sneaker'],
    ['shot on Kodak Portra 400 film', 'a film stock'],
    ['a Porsche 911 GT3 RS on a road', 'a sports car'],
    ['headphones branded "Apple Pods Pro 3"', 'wireless earbuds'],
  ];
  for (const [prompt, want] of cases) {
    const got = screenPrompt(prompt).prompt;
    assert.ok(got.includes(want), `${prompt} → ${got}`);
    assert.ok(!/Defender|Jordan|Portra|911|Pods/.test(got), `型号残留：${got}`);
  }
  // 像素精灵与饮料品牌同名，必须靠大小写区分。
  const pixel = 'a 4x4 combat sprite atlas for a chibi knight';
  assert.equal(screenPrompt(pixel).prompt, pixel);
});

test('英文品牌词只在品牌语境下才改写，颜色与水果原样保留', () => {
  // off-white 是颜色（上游 898 次里 896 次）、apple 是水果，
  // 而 compile() 默认带 i 标志，所以这两条规则必须写成 (?c)。
  const keep = [
    'a narrow off-white paper border',
    'a red apple on the table',
    'the white windows glow at dusk',
    'silver threads of syrup',
    'a blinking cursor on a black screen',
  ];
  for (const prompt of keep) {
    assert.equal(screenPrompt(prompt).prompt, prompt, prompt);
  }
  const changed = [
    ['an Off-White hoodie on a chrome rack', 'a fashion house hoodie'],
    ['Apple Notes screenshot', 'consumer-tech Notes'],
    ['a Windows 11 desktop screenshot', 'a tech company 11 desktop'],
  ];
  for (const [prompt, want] of changed) {
    assert.ok(screenPrompt(prompt).prompt.includes(want), `${prompt} → ${screenPrompt(prompt).prompt}`);
  }
});

test('同一套模板换题材时，标题不会挤成一排同名', () => {
  // 上游有一批「同一段模板换题材」的提示词，首句完全相同（"Create an infographic image
  // of {{object}}, combining …"）。标题只取首句的话，面板上 42 组 109 条卡片完全同名，
  // 只能靠封面区分。这里要求撞名时把空位默认值填进去再取，把题材带进标题。
  const { candidates } = recipesFromPrompts(JAU);
  const seen = new Map();
  let repeated = 0;
  for (const { recipe } of candidates) {
    const key = String(recipe.title?.en ?? '').toLowerCase();
    if (key === '') continue;
    if (seen.has(key)) repeated += 1;
    seen.set(key, true);
  }
  // 上游原文里确实还有几组连空位都一样的重复模板，留一点余量但不能放任。
  assert.ok(repeated < 60, `同名卡片 ${repeated} 条`);
});

test('标题不超过插件给标题留的 60 字', () => {
  const files = ['index.json', 'cookbook.json', 'trending.json', 'promptfill.json'];
  for (const file of files) {
    const doc = read(file);
    for (const recipe of doc.recipes) {
      for (const [lang, text] of Object.entries(recipe.title ?? {})) {
        assert.ok([...String(text)].length <= 60, `${recipe.id} ${lang} 标题 ${[...text].length} 字`);
      }
    }
  }
});

test('没有一条规则的替换结果会被另一条规则再吃一遍', () => {
  const rules = loadRules();
  const all = [...rules.t2, ...(rules.t2tail ?? [])];
  const broken = [];
  for (const rule of all) {
    // 把 `$1` 这类分组引用换成占位字，只检查静态文本里有没有别条规则的词。
    const made = String(rule.to).replace(/\$\d+/g, 'sample');
    for (const other of all) {
      if (other === rule) continue;
      // tail 规则是等主循环全部跑完才执行的收尾步骤，专门用来消化主循环产出的词
      // （品牌规则先产出 `a watch brand`，收尾规则再把它收成 `a watch`）。
      // 所以「主循环的产物被 tail 规则命中」是设计意图，不算级联；
      // 反过来（tail 的产物被主循环规则再吃）才是真级联，照查。
      if (other.tail) continue;
      other.re.lastIndex = 0;
      if (other.re.test(made)) broken.push(`${rule.to} → 被 ${other.re.source.slice(0, 48)} 命中`);
    }
  }
  assert.deepEqual(broken.slice(0, 8), [], `规则级联：${broken.length} 处`);
});

test('品牌换成的中性词后面不会再留半截型号', () => {
  const files = ['index.json', 'cookbook.json', 'trending.json', 'promptfill.json'];
  const leftover = /\b(?:modern car|sports car|supercar|hypercar)\s+(?:CSL|GTS|CS|GT3|GT2|RS|M\d|Gloss|roundel|badge|crest|race car|car)\b/;
  for (const file of files) {
    for (const recipe of read(file).recipes) {
      const text = renderPrompt(recipe.prompt, {});
      assert.ok(!leftover.test(text), `${recipe.id} 型号残尾：${text.match(leftover)?.[0]}`);
    }
  }
});

test('画面里的域名不会被预填成 example.com', () => {
  const files = ['index.json', 'cookbook.json', 'trending.json', 'promptfill.json'];
  for (const file of files) {
    for (const recipe of read(file).recipes) {
      assert.ok(!JSON.stringify(recipe).includes('example.com'), `${recipe.id} 带着 example.com`);
    }
  }
});
