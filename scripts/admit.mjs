// 入库前的统一关卡：一条「候选配方」能不能进订阅源。
//
// 四个源（freestylefly 案例库、VigoZhao 海报模板、jau123 热度榜、PromptFill 双语题库）
// 都从这里过一遍，而不是各写一套判断。理由很直接：合规口径与可生成性口径必须一致，
// 否则同一个品牌词在这个源被拦、在那个源被放行，用户看到的就是两套标准。
//
// 顺序是有讲究的，改动前先读这一段的注释：
//   去重 → 合规门禁（链接→T2改写→T3摘否定→T1判定）→ 收拢重复词 → 摘要/空位默认值也过门禁
//   → 代码检测 → 拼接损坏检测 → 破损花括号 → 插件格式化 → 信息量门槛 → 骨架占位

import { normalizeRecipe } from './recipe-format.mjs';
import { cleanText, hasRewriteArtifact, namesBrand, screen } from './guard.mjs';
import { collapseRepeats, fillDefaults, jsonProse, neutralDefault, summaryOf } from './transform.mjs';

/** 上游提示词里出现这些，说明正文是代码而不是画面描述。 */
const CODE_RE = /\bdef\s+\w+\s*\(|\bself\.\w+\s*=|\bfunction\s*\w+\s*\(|drawx\(|=>\s*\{|:\s*\{\s*$/;

/** 替换词是否紧挨着重复（"Cortelle Cortelle" / "a camera a camera"）：这才是拼接错误。 */export function hasSplicedRewrite(prompt, substitutions) {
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

/**
 * 建一个准入器：它记着已经收过的提示词，用来跨条目去重。
 * `seen` 可以跨源共用：三个新源与案例库来自不同的仓库，但同一个爆款帖子常被
 * 多个仓库同时收录（实测 index.json 与 trending.json 之间有 4 组完全相同），
 * 面板里出现两条一样的配方纯属噪声，所以整次构建共用一个集合。
 * @param {ReturnType<typeof import('./guard.mjs').loadRules>} rules
 * @param {Map<string, string>} [seen] - 跨源共用的去重表（键是提示词正文，值是已有 id）
 */
/** 去重用的归一化键：占位符、空白、标点都不参与比较。 */
/**
 * 面板上摘要的第一句如果是「给用户的操作指令」，读起来像要求用户先填表而不是介绍这条配方
 * （上游有一批提示词写成表单："Enter the brand name here. Goal: Generate …"、
 * "Input Variable: Any Famous Building - Guggenheim, Burj Khalifa …"）。
 * 摘掉这种领句，留后面真正描述画面的部分；摘完太短就保持原样，别把摘要改没。
 */
const META_LEAD =
  /^(?:enter\b|input\b|type\b|insert\b|write\b|provide\b|specify\b|fill\b|add\b|choose\b|select\b|upload\b|create one final image|goal\s*:|instructions?\b|input variable|note\s*:|step\s*\d)/i;

const META_LABEL =
  /^(?:goal|instructions?|note)\s*[:：]\s*|^input\s+variable\s*[:：]?\s*|^input\s+(?:image|photo|picture)\s*[:：]\s*|^user\s+(?:photo|image|picture)\s+/i;

/**
 * 摘要里的占位符被清掉之后会留下半个句子：「a stylized logo icon of is transformed」、
 * 「a soft-focus photograph of a, seen through」。这里只收拾这种删词留下的坑。
 */
function tidySummary(text) {
  return String(text ?? '')
    // 只有确实当助动词用时才摘：`visual of can/bottle floating` 里的 can 是名词，
    // 摘掉会变成 "visual can/bottle"，所以要跟一个空格，别把 `/` 后的名词吃掉。
    .replace(/\b(of|for|with|from|in|on|at|to|by|and|as|the|a|an)\s+(?=(?:is|are|was|were|will|would|can|could|has|have|had)\s)/gi, '')
    .replace(/\b(of|for|with|from|by|to)\s+([,.;:!?，。；：])/gi, '$2')
    .replace(/\b(the|a|an)\s+([,.;:!?，。；：])/gi, '$2')
    // 「a soft-focus photograph of a, seen through」：占位符删掉后介词后面剩一个裸冠词
    .replace(/\b(of|with|for|from|to|in|on|at|by|and)\s+(?:the|a|an)\s*([,.;:!?，。；：])/gi, '$2')
    // 「illustration of a viewed from a dynamic angle」：占位符在句中被删掉，留下「冠词 + 过去分词」。
    // 只在后面紧跟动词性分词时收，否则会误删「a rendered detail」这种正常短语。
    .replace(/\b(of|with|for|from|in|on|at|by|and)\s+(?:a|an|the)\s+(?=(?:viewed|shown|seen|depicted|displayed|standing|sitting|wearing|holding|featuring|surrounded)\b)/gi, '$1 a subject ')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

function trimMetaLead(text) {
  const raw0 = String(text ?? '').trim();
  let raw = raw0.replace(META_LABEL, '').trim();
  const parts = raw.split(/(?<=[.!?。！？])\s+/).filter(Boolean);
  if (parts.length >= 2 && META_LEAD.test(parts[0].trim())) {
    let i = 0;
    while (i < parts.length - 1 && META_LEAD.test(parts[i].trim())) i += 1;
    raw = parts.slice(i).join(' ').trim();
  }
  // 「Enter the brand name here. Goal: Generate …」两句都是领句时上面会停在 Goal 那句上，
  // 这里再把标签剥一遍；剥完只剩标签就没内容了，退回原摘要。
  // 'INPUT IMAGE: USER PHOTO Use the …' 是两个标签叠在一起，要连着剥。
  let peeled = raw;
  for (let i = 0; i < 3; i += 1) {
    const next = peeled.replace(META_LABEL, '').trim();
    if (next === peeled) break;
    peeled = next;
  }
  const out = peeled;
  return out.length >= 24 ? out : raw0;
}

export function dedupeKeyOf(prompt) {
  return (
    String(prompt ?? '')
      .toLowerCase()
      .replace(/[^\p{L}\p{N}]+/gu, ' ')
      .trim()
      // 两个源对同一段话的收尾重复词处理不同（"modern design design" vs "modern design"），
      // 去重键上把连续重复的词压掉，避免同一张图收两遍。
      // 注意只压「紧邻重复」：不同模板靠空位名区分，把空位名也抹平会误杀（案例库实测丢 21 条）。
      .split(' ')
      .filter((w, i, arr) => w !== arr[i - 1])
      .join(' ')
  );
}

/** 重命名后不能和已有空位撞名（撞了正文里两个占位会共用一个值）。 */
function uniqueSlotName(base, slots) {
  const taken = new Set((Array.isArray(slots) ? slots : []).map((s) => s.name));
  if (!taken.has(base)) return base;
  for (let i = 2; i < 100; i += 1) {
    const next = `${base}_${i}`;
    if (!taken.has(next)) return next;
  }
  return `${base}_x`;
}

export function createAdmitter(rules, seen = new Map()) {
  const seenPrompts = seen;

  /** 这段文字里有没有品牌/平台名（用 guard 的同一套规则判断）。 */
  const brandish = (text) => namesBrand(text, rules);

  /**
   * @param {object} candidate - 未归一化的配方
   * @param {object} [options]
   * @param {string[]} [options.notes] - 映射阶段记下的处理说明，会带到 build-report
   * @param {string} [options.dedupeKey] - 换一个去重口径（默认按提示词正文）
   * @returns {{recipe?: object, notes?: string[], reason?: string}}
   */
  return function admit(candidate, options = {}) {
    const recipe = candidate;
    const notes = [...(options.notes ?? [])];

    // 去重：同一条提示词只留第一条（上游编号最大 / 热度最高的那条由调用方先排好）。
    // 去重键要把占位符抹平：同一段提示词在案例库里写成 `(PACKAGE TYPE)`，
    // 在热门榜里写成 `{{package_type}}`，字面不同但内容一样，得算同一条。
    const key = options.dedupeKey ?? dedupeKeyOf(recipe.prompt);
    if (seenPrompts.has(key)) return { reason: `same prompt as ${seenPrompts.get(key)}` };

    // 合规门禁：T1 跳过，T2 改写。
    // 标题有两种语言时必须都判：新源（PromptFill）双语并列，只判中文会让
    // "Pixar-style 3D Furniture" 这样的英文标题整个逃过门禁，而它同样会显示给用户。
    const titleLang = recipe.title?.zh ? 'zh' : 'en';
    const verdict = screen({ title: recipe.title?.[titleLang] ?? '', prompt: recipe.prompt }, rules);
    if (verdict.skip) return { reason: `${verdict.rule}: ${verdict.why} ("${verdict.hit}")` };
    // 品牌替换常把短语并列写出（"A + A"），在 guard 之后收一遍
    recipe.prompt = collapseRepeats(verdict.prompt);
    const substitutions = [...verdict.substitutions];
    if (typeof verdict.title === 'string' && verdict.title.trim() !== '') {
      recipe.title = { ...recipe.title, [titleLang]: verdict.title.trim() };
    }
    for (const lang of Object.keys(recipe.title ?? {})) {
      if (lang === titleLang) continue;
      const other = String(recipe.title[lang] ?? '').trim();
      if (other === '') continue;
      const seen = screen({ title: other, prompt: '' }, rules);
      if (seen.skip) return { reason: `${seen.rule}: ${seen.why} ("${seen.hit}")` };
      if (typeof seen.title === 'string' && seen.title.trim() !== '') recipe.title[lang] = seen.title.trim();
      substitutions.push(...seen.substitutions);
      if (seen.title !== other) notes.push(`rewrote the ${lang} title`);
    }
    // 标题只有一行，替换产物在里面特别显眼（`a watch brand — Track Surface REAL`、
    // `consumer-tech BentoCard 发布会单页`）。标题里把它们收成不带冠词的短词，
    // 既不留品牌，也不至于读成产品说明。
    const TITLE_SHRINK = [
      [/\ba soft-drink can\b/gi, 'soda'],
      [/\ba watch brand\b/gi, 'watch'],
      [/\ba tech company\b/gi, 'tech'],
      [/\ba tech founder\b/gi, 'founder'],
      [/\ba tech executive\b/gi, 'executive'],
      [/\ba fashion house\b/gi, 'fashion'],
      [/\ba beauty brand\b/gi, 'beauty'],
      [/\ba denim brand\b/gi, 'denim'],
      [/\ba streetwear label\b/gi, 'streetwear'],
      [/\ban athletic-wear label\b/gi, 'sportswear'],
      [/\ba running shoe brand\b/gi, 'running shoes'],
      [/\ba camera brand\b/gi, 'camera'],
      [/\ba modern car\b/gi, 'car'],
      [/\ba sports car\b/gi, 'car'],
      [/\ba supercar\b/gi, 'car'],
      [/\ba hypercar\b/gi, 'car'],
      [/\ba VR headset\b/gi, 'VR headset'],
      [/\ban energy drink brand\b/gi, 'energy drink'],
      [/\ba skincare brand\b/gi, 'skincare'],
      [/\ba coffee shop\b/gi, 'coffee shop'],
      [/\bconsumer-tech\b/gi, 'tech'],
      [/\bathletic-wear\b/gi, 'sportswear'],
    ];
    const tidyTitle = (text) => {
      let out = String(text ?? '');
      // 标题是最后拼出来的，走不到 guard 的 tidy；双冠词在这里收一遍。
      // `of a {{subject}}` 碰上默认值本身带冠词（EXAMPLES.subject = "a woman …"）
      // 会拼出 "of a a woman"，再被 a→an 规则修成 "of an a woman"。
      out = out.replace(/\b(a|an|the)\s+(?=(?:a|an|the)\b)/gi, '');
      out = out.replace(/\b(a|an|the)\s+\1\b/gi, '$1');
      for (const [re, to] of TITLE_SHRINK) out = out.replace(re, to);
      // 空位被摘掉后标题会留下「of a viewed…」这种断句（上游是 `of a {{color}} {{brand_model}} viewed`），
      // 补一个中性主语让它读得通。
      out = out.replace(
        /\b(of|with|for|from|in|on|at|by|and)\s+(?:a|an|the)\s+(?=(?:viewed|shown|seen|depicted|displayed|standing|sitting|wearing|holding|featuring|surrounded)\b)/gi,
        '$1 a subject ',
      );
      out = out.replace(/\s{2,}/g, ' ').trim();
      // 上面两步都可能把标题改长，最后按插件给的 60 字上限收一次，退到词边界。
      const chars = [...out];
      if (chars.length > 60) {
        const cut = chars.slice(0, 59).join('');
        const space = cut.lastIndexOf(' ');
        out = `${(space > 24 ? cut.slice(0, space) : cut).replace(/[\s,;:.\-—]+$/, '')}…`;
      }
      return out;
    };
    for (const lang of Object.keys(recipe.title ?? {})) {
      if (typeof recipe.title[lang] === 'string') recipe.title[lang] = tidyTitle(recipe.title[lang]);
    }

    notes.push(...verdict.changes);

    // summary 与空位默认值也要过门禁：它们会被用户看见、被填进提示词送模型，
    // 之前只洗了 prompt，是漏的。
    // 有空位的默认值/标签点名了品牌 → 摘要多半也是拿同一批 selections 拼的。
    const brandishSlot = (recipe.slots ?? []).some(
      (slot) => brandish(slot.default) || brandish(slot.label?.en) || brandish(slot.label?.zh),
    );
    // 摘要里有 9 条（trending）与 19 条（案例库）是上游正文的前缀，自带 {{subject}} 这类占位符。
    // 面板上直接显示花括号很怪，所以先按空位默认值把它填上；没有默认值的用中性词。
    const slotDefault = (name) => {
      const slot = (recipe.slots ?? []).find((s2) => s2.name === name);
      const value = slot?.default ? String(slot.default).trim() : '';
      return value !== '' && value !== name ? value : '';
    };
    // 上游三种占位写法各有自己的命名规则（argument 用下划线、方括号按整词拼接），
    // 拿原文去查空位名查不到，所以两种形态都试一遍。
    const lookUp = (raw) => {
      const text = String(raw ?? '').trim();
      if (text === '') return '';
      const under = text.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 24);
      const joined = text.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean).slice(0, 3).join('_');
      const direct = text.toLowerCase();
      for (const key of [direct, under, joined]) if (key) { const hit = slotDefault(key); if (hit) return hit; }
      return '';
    };
    // 摘要直接取自上游原文，三种占位写法都可能原样露出来：
    //   {{slot}}                         —— 我们自己的空位
    //   {argument name="k" default="v"}  —— 上游 Gemini 的占位语法（案例库 69 条）
    //   [CITY NAME] / [エリア]            —— 上游方括号占位（案例库 22 条）
    // 面板上显示花括号或方括号等于把没做完的模板给用户看，所以三种都要填掉。
    const fillSummary = (text) => {
      let out = String(text);
      // 1) {argument name="k" default="v"}：默认值有内容就用默认值，否则按空位名找默认值。
      out = out.replace(
        /\{argument\s+name\s*=\s*"([^"]*)"(?:\s+default\s*=\s*"([^"]*)")?\s*\}/g,
        (m, name, fallback) => {
          const seeded = lookUp(name);
          const own = String(fallback ?? '').trim();
          return seeded || own || 'a subject';
        },
      );
      // 2) {{slot}}
      out = out.replace(/\{\{\s*([A-Za-z][A-Za-z0-9_]*)\s*\}\}/g, (m, name) => slotDefault(name) || 'a subject');
      // 3) 方括号占位：长度与形态跟 templatize 的判据一致，JSON 字面量与比例写法不动。
      out = out.replace(/\[([^\[\]\n]{1,240})\]/g, (whole, raw) => {
        const inner = String(raw).trim();
        if (inner === '' || /^[[{]/.test(inner) || /^\s*"/.test(inner) || /"[^"]*"\s*,/.test(inner)) return whole;
        if (/^[\d\s.:：x×/]+$/i.test(inner) || /\d+\s*[:：]\s*\d+/.test(inner)) return whole;
        const seeded = lookUp(inner);
        return seeded || 'a subject';
      });
      return out;
    };
    if (recipe.summary) {
      const nextSummary = {};
      for (const [lang, text] of Object.entries(recipe.summary)) {
        // 上游把整段 JSON 当预览给我们（200 多条），原样当摘要就是
        // `{ "type": "…", "background": "" }`，读不出画面还带空引号。
        const source = tidySummary(trimMetaLead(jsonProse(fillSummary(text))));
        const cleaned = cleanText(source, rules);
        if (cleaned.risky) continue; // 点名了不该出现的品牌/IP：整条摘要不展示
        // 摘要原本点名了品牌时，cleanText 会把名字换成中性词，「由 consumer-tech 设计」
        // 这种句子读起来像产品说明而不是图片描述。这时改用「作者 · 类目」式兜底，
        // 交给下面的结构化摘要（空位数量 + 类目）补上。
        // 上游把品牌名写进了 selections，摘要里就成了「由 consumer-tech 设计」这种产品说明。
        // 这种情况退回结构化摘要；其余来源的摘要是正常句子，不做处理。
        if (brandish(source) || (brandishSlot && hasRewriteArtifact(cleaned.text, rules))) continue;
        nextSummary[lang] = cleaned.text;
      }
      const blanks = (recipe.slots ?? []).length;
      const cat0 = recipe.category ?? 'photo';
      // 摘要正文里剩下了「实体名词」型的中性词（"生成一页 consumer-tech 的发布会图片"），
      // 读起来像产品说明而不是画面描述 —— 换成「几个空位可调 · 适合什么题材」的结构化摘要。
      const category = recipe.category ?? 'photo';
      // 中文摘要里不要直接写类目的英文键（"photo题材的提示词" 读起来像机器翻译）。
      const CATEGORY_ZH = {
        photo: '摄影', illustration: '插画', product: '产品', infographic: '图表',
        '3d': '3D', editorial: '版式', comic: '漫画', handdrawn: '手绘', sticker: '贴纸',
      };
      const categoryZh = CATEGORY_ZH[category] ?? '图像';
      const structured = {
        zh: `${blanks} 个空位可调 · 适合${categoryZh}题材`,
        en: `${blanks} blanks to fill · ${category} prompt template`,
      };
      // 摘要里夹着「实体名词」型的中性词（「consumer-tech 思维」「a fashion house 拍摄」）：
      // 中文正文里出现英文替换词只能是品牌被换掉留下的；英文里这类词读起来像产品说明。
      // 有空位就换成「几个空位可调 · 适合什么题材」；没有空位时这句话救不回来，干脆不展示。
      for (const lang of Object.keys(nextSummary)) {
        const text = nextSummary[lang];
        if (!hasRewriteArtifact(text, rules)) continue;
        if (blanks > 0) {
          nextSummary[lang] = structured[lang];
          continue;
        }
        // 没有空位可填时先试一件事：把带替换词的括号补充说明整段删掉。
        // `类似于高端品牌指南封面（如 consumer-tech / Linear / note-taking app 风格）`
        // 去掉括号之后仍是一句能用的摘要，比整条不展示好。
        const trimmed = String(text).replace(/[（(][^（()）]*[）)]/g, (seg) => (hasRewriteArtifact(seg, rules) ? '' : seg)).replace(/\s{2,}/g, ' ').trim();
        if (trimmed && !hasRewriteArtifact(trimmed, rules)) nextSummary[lang] = trimmed;
        else delete nextSummary[lang];
      }

      // 两种语言的摘要都因为点名品牌/IP 被拿掉时，用正文里已经洗过的一句顶上：
      // 卡片上没有摘要比摘要里出现品牌更好，但完全空着又不如给一句能看的话。
      if (nextSummary.zh === undefined && nextSummary.en === undefined) {
        // 兜底句取正文首句，而正文是模板（`of a {{subject}} in {{outfit}}`），
        // 直接摘要会在面板上露出花括号 —— 先按空位默认值填一遍。
        // 有些条目正文本身就是一整段 JSON（`{ "style": "…", "technique": {…} }`），
        // 直接截前 200 字会把 `{ "style": "` 这样的开头原样印在卡片上。
        const fallback = summaryOf(jsonProse(fillSummary(String(recipe.prompt))));
        // 兜底句本身也可能带着替换产物（上游原文里就有 "类似 Apple / Linear / Notion 风格"
        // 这种品牌并列，洗完还剩 consumer-tech）——那就只写题材，不硬凑句子。
        for (const [lang, text] of Object.entries(fallback)) {
          // 这里也要试一次「删掉带替换词的括号补充说明」：
          // `类似于高端品牌指南封面（如 consumer-tech / Linear …）` 去掉括号后仍是一句能读的摘要。
          const trimmed = String(text)
            .replace(/[（(][^（()）]*[）)]/g, (seg) => (hasRewriteArtifact(seg, rules) ? '' : seg))
            .replace(/\s{2,}/g, ' ')
            .trim();
          // 兜底句是从正文里截的，正文已经被 T1 判过，但摘要截的那一段仍可能带着
          // 真人名/版权角色（`"subjects": ["Sydney Sweeney in white cardigan"]`），
          // 这里必须再过一遍 cleanText，risky 就整段不要。
          const safe = cleanText(trimmed, rules);
          if (trimmed && !safe.risky && !hasRewriteArtifact(trimmed, rules)) nextSummary[lang] = safe.text;
        }
        if (nextSummary.zh === undefined && nextSummary.en === undefined) {
          nextSummary.zh = `${categoryZh}题材的提示词`;
          nextSummary.en = `${category} prompt template`;
        }
      }
      // 摘要与标题一字不差等于没写（卡片上标题下面重复一遍标题）。这一步要放在兜底之后：
      // 兜底句就是正文首句，而上游没有标题时标题也取正文首句，两条路径会撞成一样的一行。
      for (const lang of Object.keys(nextSummary)) {
        const same = String(nextSummary[lang]).trim().toLowerCase() === String(recipe.title?.[lang] ?? '').trim().toLowerCase();
        if (!same) continue;
        nextSummary[lang] = blanks > 0
          ? `${nextSummary[lang]} · ${lang === 'zh' ? `${blanks} 个空位可调` : `${blanks} blanks to fill`}`
          // 没有空位可填时补不出一句有意义的话，直接换成题材说明。
          : lang === 'zh' ? `${cat0} 题材 · 整段提示词可直接出图` : `${cat0} prompt · nothing to fill in`;
      }
      // 摘要里可能留着「空位被摘掉」的空洞：上游写成 `of a {{subject}} in {{outfit}}`，
      // 而热门榜的摘要生成器在取句时已经把占位符抹成空白，于是成了 `of a with big eyes`
      // 或 `of, labeled.`；另一路是「模板带冠词 + 默认值也带冠词」拼出 `of a a woman`。
      // 这两种都读不成句子，有空位就退回结构化摘要，没有空位就用正文重建一句再洗一遍。
      // 注意 `\1` 必须指向真正的捕获组：早一版写成 `(?:a|an|the)\s+\1`，
      // 非捕获组没有 `\1`，JS 把 `\1` 当八进制字符，永远匹配不到，双冠词就漏过去了。
      const BROKEN_SUMMARY =
        /\b(a|an|the)\s+\1\b|\b(?:of|with|for|from|in|on|at|by)\s*(?:a|an|the)?\s*(?=,|\s+(?:with|in|and|that|labeled)\b)/i;
      for (const lang of Object.keys(nextSummary)) {
        if (!BROKEN_SUMMARY.test(String(nextSummary[lang]))) continue;
        if (blanks > 0) {
          nextSummary[lang] = structured[lang];
          continue;
        }
        const rebuilt = summaryOf(fillSummary(String(recipe.prompt)))[lang];
        const cleaned2 = rebuilt ? cleanText(rebuilt, rules) : null;
        if (cleaned2 && !cleaned2.risky && !hasRewriteArtifact(cleaned2.text, rules)) nextSummary[lang] = cleaned2.text;
        else delete nextSummary[lang];
      }
      recipe.summary = nextSummary;
      if (recipe.summary.zh === undefined && recipe.summary.en === undefined) {
        return { reason: 'summary named a brand or character that cannot be shown' };
      }
    }
    for (const slot of recipe.slots ?? []) {
      if (slot.default) {
        const cleaned = cleanText(slot.default, rules);
        // 默认值点名了品牌/IP：换成中性的示例，别让「不填」这条路径把品牌送进提示词。
        // 单纯 cleanText 会留下替换产物（`{{company}}` 的默认值成了 "consumer-tech"），
        // 填进 "designed by …" 里读不通，所以原名含品牌时优先用该空位名的具体示例。
        slot.default = cleaned.risky || brandish(slot.default) ? neutralDefault(slot.name) || 'a plain neutral object' : cleaned.text;
      }
      // 变量名本身点名了品牌/IP（adidas_original、lego_typography_theme）：
      // 正文和标签都换了名字，变量名留着等于把这几个字挂在面板上。
      const spokenName = slot.name.replace(/_/g, ' ');
      const nameClean = cleanText(spokenName, rules);
      // 品牌名会被 T2 改写成中性词（adidas → athletic-wear），所以判据不是 risky，
      // 而是「洗完和原来不一样」：不一样就说明这个名字里有不该出现在面板上的字。
      if (nameClean.risky || nameClean.text.trim().toLowerCase() !== spokenName.trim().toLowerCase()) {
        // risky 时 cleanText 原样返回（T1 只判定不改写），拿它当新名字等于把
        // `doraemon_s_2` 这种角色名又贴回面板上 —— 这种情况直接用一个通用槽名。
        const safe = nameClean.risky
          ? 'detail'
          : nameClean.text.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 28) || 'detail';
        const renamed = uniqueSlotName(safe, recipe.slots ?? []);
        recipe.prompt = String(recipe.prompt).replace(
          new RegExp(`\\{\\{\\s*${slot.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*\\}\\}`, 'g'),
          `{{${renamed}}}`,
        );
        slot.name = renamed;
        // 改完名要按新名字重算默认值：上游 `[ADIDAS ORIGINAL]` 的默认值原本是
        // "ADIDAS ORIGINAL"，换成 athletic_wear_original 之后 EXAMPLES 里正好有对应示例，
        // 但这一步在 fillDefaults 之前，所以得在这里补一次（否则留 "a plain neutral object"）。
        if (slot.default) {
          const seeded = neutralDefault(slot.name);
          if (seeded) slot.default = seeded;
        }
      }
      // 空位名与标签都会显示在面板上，而且是从上游原样带过来的
      // （jau 的 "BRAND NAME ex Nike"、PromptFill 的 selections 里就有 "Apple"，
      // 还有直接把品牌塞进变量名的：adidas_original / lego_typography_theme）。
      // 空位名不能随便改（正文里的 {{name}} 要跟着改），所以只洗标签，名字交给下面的重命名。
      if (slot.label) {
        const next = {};
        for (const [lang, text] of Object.entries(slot.label)) {
          if (!text) continue;
          const cleaned = cleanText(text, rules);
          next[lang] = cleaned.risky || brandish(text) ? slot.name.replace(/_/g, ' ') : cleaned.text;
        }
        slot.label = next;
      }
    }

    // 上游原文常带双句点（"youthful optimism.."）；"..." 是有意的省略号，不动。
    // 空括号 `()` 是删链接/吞占位符留下的渣（"THE BACKGROUND (): "），一并收掉。
    recipe.prompt = String(recipe.prompt)
      .replace(/\(\s*\)/g, '')
      .replace(/(?<!\.)\.\.(?!\.)/g, '.')
      .replace(/\s+([,.;:])/g, '$1')
      // 'many many small silver fish'：上游默认值里的重复词，同一个词连排只留一个。
      .replace(/\b([A-Za-z]{3,})\s+\1\b/gi, '$1');

    // 有些「提示词」其实是代码或模板骨架：交绘图片模型只会得到废图。
    if (CODE_RE.test(recipe.prompt)) return { reason: 'the prompt is code, not a description' };
    // 真正的改坏只有一种形态：替换词紧挨着重复出现。两个不同品牌各换成同一个中性词是正常的。
    if (hasSplicedRewrite(recipe.prompt, verdict.substitutions)) {
      return { reason: 'a rewritten brand name is spliced twice in a row' };
    }

    // 嵌套路径式的空位 `{{USER_CUSTOMIZATION.product_description}}`：插件只认
    // `[A-Za-z][A-Za-z0-9_]{0,31}`，带点号的整个匹配不上，用户会看到一对原样输出的花括号。
    // 取最后一段当空位名，并补一个能直接出图的默认值。
    recipe.prompt = String(recipe.prompt).replace(/\{\{\s*[A-Za-z][A-Za-z0-9_]*(?:\s*\.\s*[A-Za-z][A-Za-z0-9_]*)+\s*\}\}/g, (whole) => {
      const leaf = whole.replace(/[{}]/g, '').trim().split(/\s*\.\s*/).pop();
      const name = leaf.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 32);
      if (!/^[a-z]/.test(name)) return whole;
      recipe.slots = Array.isArray(recipe.slots) ? recipe.slots : [];
      if (!recipe.slots.some((s) => s.name === name)) {
        recipe.slots.push({ name, label: { en: leaf.replace(/_/g, ' ').toLowerCase() }, default: 'a single clean product on a plain background' });
      }
      return `{{${name}}}`;
    });

    // 挖掉合法的 {{slot}} 之后还留着花括号的，说明有破损占位或未解析的 JSON
    const stray = String(recipe.prompt).replace(/\{\{\s*[A-Za-z][A-Za-z0-9_]{0,31}\s*\}\}/g, '');
    if (/[{}]/.test(stray) && !String(recipe.prompt).trim().startsWith('{')) {
      return { reason: 'the prompt has a broken brace placeholder' };
    }

    // 最后仍要过一遍插件自己的格式化：格式不认的条目一律不收。
    let checked;
    try {
      checked = normalizeRecipe(recipe);
    } catch (error) {
      return { reason: `normalizeRecipe: ${error.message}` };
    }
    if (checked.prompt.length < 20) return { reason: 'prompt too short after cleaning' };
    // 空位默认值必须非空：插件在空默认值时会把这个空位的名字直接写进提示词
    // （"a photo of wedding_dress"），用户不填就出一道废图。上游有几条的 selections 缺这一项。
    checked.slots = fillDefaults(checked.slots);
    // fillDefaults 补出来的默认值是在上面那轮 cleanText 之后才生成的，必须再洗一遍：
    // 实测它会把 "Terminator" 这类片名当默认值塞进提示词（用户不填就画出版权角色）。
    for (const slot of checked.slots) {
      if (!slot.default) continue;
      const cleaned = cleanText(slot.default, rules);
      // 默认值点名了品牌/IP：换成一个中性名词短语，别让「不填」这条路径把品牌送进提示词。
      // 换成该空位名对应的现成示例；取不到才退回中性名词短语 —— 以前一律写
      // "a classic example"，塞进 "Photographic subject: …" 只是换了个病句。
      if (cleaned.risky || brandish(slot.default)) slot.default = neutralDefault(slot.name) || 'a plain neutral object';
      else slot.default = cleaned.text;
      // 上游有几条把空位默认值写成了指令（"Create an original character"），
      // 填进正文就是 "Character Sheet, based on Create an original character."
      // 去掉动词留名词短语，动词后面本来就是要画的东西。
      const imperative = /^(?:create|use|generate|make|write|describe|design|insert|upload|enter|type)\s+(?:an?\s+|the\s+)?(.+)$/i.exec(String(slot.default).trim());
      if (imperative && imperative[1].length > 3) {
        const rest = imperative[1].trim().replace(/[.,;]+$/, '');
        // `Make upward reach and suspended airtime the defining structure` 剥掉 Make 之后
        // 得到 "a upward reach"（u 开头但读 /ʌ/，是 an）。所以元音判断要把 u 算进来，
        // 再用 uni/use/eu 这类读 /juː/ 的前缀排除。
        const vowelStart = /^[aeiou]/i.test(rest) && !/^(?:one|once|uni|use|usu|eu|uti|ubi|ure)/i.test(rest);
        // "Make calm an active transformation" 剥掉动词后是 "calm an active transformation"，
        // 前面再补一个 a 就成了 "a calm an active"（双冠词，且原句本来就自带冠词）。
        // 所以短语前三个词里已经出现冠词时，不再补。
        const hasArticleSoon = /^(?:[a-z][a-z'’-]*\s+){0,2}(?:a|an|the)\s/i.test(rest);
        slot.default =
          /^(?:a|an|the)\s/i.test(rest) || hasArticleSoon ? rest : `${vowelStart ? 'an' : 'a'} ${rest}`;
      }
    }
    // 模板自带冠词时，默认值不能再带一个：`a {{subject}}` + `a woman in her early thirties`
    // 渲染出来是 "a a woman…"。同理 `the {{camera_model}} camera` 配 `…camera` 会连出两个 camera。
    // 这一步只能在这里做 —— 存盘的 JSON 里两段是分开的，tidy() 看不到拼接结果。
    for (const slot of checked.slots) {
      if (!slot.default) continue;
      // 冠词和空位之间常隔着一两个形容词（"Set in a cozy {{setting}}"），
      // 只认紧邻冠词会漏掉，渲染出来就是 "Set in a cozy a sunlit studio"。
      // 所以往前看最多 2 个修饰词，只要窗口起点是冠词就把默认值的冠词去掉。
      const before = new RegExp(
        `(^|[\\s\"“(])(a|an|the|A|An|The)((?:\\s+[a-zA-Z][a-zA-Z'’-]*){0,2}\\s+)(\\{\\{\\s*${slot.name}\\s*\\}\\})`,
        'i',
      ).exec(checked.prompt);
      if (before) {
        slot.default = String(slot.default).replace(/^(?:a|an|the)\s+/i, '');
        // 删掉默认值的冠词之后，模板自带的那个冠词可能和新首词不合：
        // `An {{product}}` 配 "weathered brass key" 渲染出来就是 "An weathered brass key"。
        // 这里按默认值的实际首音把模板的 a/an 一起改掉（只改 a/an，the 不动）。
        const head = String(slot.default).trim().split(/\s+/)[0] ?? '';
        // 中间隔了形容词时，a/an 由形容词决定而不是默认值首词（"a cozy sunlit studio"），
        // 这种情况不去动模板冠词。
        const adjacent = String(before[3] ?? '').trim() === '';
        const wantsAn =
          /^[aeiou]/i.test(head) && !/^(?:one|once|uni|use|usu|eu)/i.test(head);
        const article = before[2];
        const fixed = !adjacent
          ? null
          : wantsAn
            ? { a: 'an', A: 'An', an: 'an', An: 'An' }[article]
            : { an: 'a', An: 'A', a: 'a', A: 'A' }[article];
        if (fixed && fixed !== article) {
          // 只替换这一处（`before[0]` 是「前导字符 + 冠词 + 空格 + 占位符」），
          // 用 split/join 而不是正则，避免 slot.name 里的字符被当元字符。
          const whole = before[0];
          const patched = whole.replace(article, fixed);
          checked.prompt = checked.prompt.replace(whole, patched);
        }
      }
      // 默认值自己带句点、模板在空位后面又写了一个句点，渲染出来就是 "no logos.. Required…"。
      // 这种只能在拼接前把默认值尾部的句点去掉（JSON 里两段分开存，tidy 看不到）。
      if (/\.\s*$/.test(String(slot.default)) && new RegExp(`\\{\\{\\s*${slot.name}\\s*\\}\\}\\s*[.,;:]`).test(checked.prompt)) {
        slot.default = String(slot.default).replace(/[\s.,;:]+$/, '');
      }
      const after = new RegExp(`\\{\\{\\s*${slot.name}\\s*\\}\\}\\s+(\\w+)`).exec(checked.prompt);
      if (after) {
        const following = after[1];
        const words = String(slot.default).trim().split(/\s+/);
        if (words.length > 2 && words[words.length - 1].toLowerCase() === following.toLowerCase()) {
          slot.default = words.slice(0, -1).join(' ');
        }
      }
    }

    // 「用你上传的图」型空位：正文已经在指一张上传图，就必须让插件向用户索图，
    // 否则用户点生成时没有图可传，提示词里的 "the uploaded photo" 指向空气。
    // 但空位名本身不足以判断：PromptFill 有一批 `{{character_originality}}` 只是
    // 「自己编一个角色」，正文根本没提附件，给它补上传口反而多要一张用不上的图。
    // 所以还要求这个空位自己的文字在说「用附件/上传图」。
    const PHOTO_SLOTS =
      /^(?:upload_your_image|user_photo|attached_input_image|face_from_reference|image_uploaded|reference_image|input_image|uploaded_image|character_originality)$/;
    const PHOTO_HINT = /attach(?:ment|ed)|upload|\bphoto\b|\bimage\b|\bpicture\b/i;
    const asksForPhoto = checked.slots.some(
      (s2) =>
        PHOTO_SLOTS.test(s2.name) &&
        PHOTO_HINT.test(`${s2.default ?? ''} ${s2.label?.en ?? ''} ${s2.label?.zh ?? ''}`),
    );
    if (asksForPhoto && !(checked.inputs ?? []).length) {
      checked.inputs = [{ name: 'photo', label: { zh: '参考照片', en: 'Reference photo' } }];
    }
    // 短不等于不能用：中文一句话也能出图，所以只挡真正没有信息量的
    // （不足 24 字，或整条就是一串占位符）。具体数字来自对上游短条目的实际抽查。
    if (checked.prompt.replace(/\s+/g, '').length < 24) {
      return { reason: `prompt too thin to be a recipe (${checked.prompt.length} chars)` };
    }
    // xxx / 《XXX》 这类没填的占位符说明原文是「模板中的模板」，直接用会出废话。
    if (/(?:^|[^a-zA-Z])x{3,}(?:[^a-zA-Z]|$)|《\s*(?:x{2,}|XXX)\s*》/i.test(checked.prompt)) {
      return { reason: 'prompt is a skeleton with unfilled placeholders (xxx / 《XXX》)' };
    }

    seenPrompts.set(key, checked.id);
    return { recipe: checked, notes };
  };
}
