// 刷新 upstream/ 下的三个新源快照。
//
// 为什么需要这个：三个新源的转换器读的是 upstream/ 里提交进仓库的快照（这样离线、
// 可复现、测试直接对着真实数据跑）。代价是快照不会自己更新 —— 每周的 Action 只
// 重建而不能拉新数据，源就冻在第一天了。所以同步流程里先跑这个脚本把快照取新的。
//
// 三条规矩：
//   1. 全部取成功才落盘。半截失败就保留旧快照，绝不写一个残缺文件让转换器读。
//   2. 拿到的数据结构不对（条数为 0、字段全空）算失败。
//   3. 网络不通不算致命：调用方（sync.yml）允许失败后继续用旧快照。
//
// node scripts/refresh.mjs               # 刷新三个新源
// node scripts/refresh.mjs --only jau    # 只刷一个（vz / jau / pf）

import { mkdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

const RAW = (repo, branch, path) => `https://raw.githubusercontent.com/${repo}/${branch}/${path}`;

/** GitHub API 在 Actions 里是匿名调用（每小时 60 次、按出口 IP 算），带上仓库内建的
 *  GITHUB_TOKEN 就宽松得多。本地跑没有这个变量，匿名也够用（一次构建只调一次）。 */
const API_HEADERS = {
  accept: 'application/vnd.github+json',
  ...(process.env.GITHUB_TOKEN ? { authorization: `Bearer ${process.env.GITHUB_TOKEN}` } : {}),
};

/** 上游三源的位置。`fetch` 各自返回要落盘的 JSON 与条数。 */
const SOURCES = {
  vz: {
    repo: 'VigoZhao/AI-Visual-Prompt-Cookbook',
    branch: 'main',
    out: 'upstream/vz/styles.json',
    async fetch() {
      // 上游没有聚合文件（data/catalog.json 只有 slug 与摘要，没有 prompt_template），
      // 344 个 styles/<slug>/style.json 得逐个取。
      const treeRes = await fetch(`https://api.github.com/repos/${this.repo}/git/trees/${this.branch}?recursive=1`, {
        headers: API_HEADERS,
        signal: AbortSignal.timeout(60_000),
      });
      if (!treeRes.ok) throw new Error(`tree: HTTP ${treeRes.status}`);
      const tree = await treeRes.json();
      const paths = (tree.tree ?? []).map((n) => n.path).filter((p) => /^styles\/[^/]+\/style\.json$/.test(p));
      if (paths.length < 300) throw new Error(`only ${paths.length} style.json in the tree`);
      return { data: await getMany(paths.map((p) => RAW(this.repo, this.branch, p)), (d) => d?.style_slug), count: paths.length };
    },
  },
  jau: {
    repo: 'jau123/nanobanana-trending-prompts',
    branch: 'main',
    out: 'upstream/jau.json',
    async fetch() {
      const data = await getJson(RAW(this.repo, this.branch, 'prompts/prompts.json'));
      if (!Array.isArray(data) || data.length < 1000) throw new Error(`unexpected shape: ${Array.isArray(data) ? data.length : typeof data}`);
      return { data, count: data.length };
    },
  },
  pf: {
    repo: 'TanShilongMario/PromptFill',
    branch: 'main',
    out: 'upstream/pf/templates.json',
    async fetch() {
      const data = await getJson(RAW(this.repo, this.branch, 'public/data/templates.json'));
      if (!Array.isArray(data?.config) || data.config.length < 200) throw new Error('no config[] in the payload');
      return { data, count: data.config.length };
    },
  },
};

async function getJson(url, tries = 3) {
  let last;
  for (let i = 0; i < tries; i++) {
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(45_000), headers: { accept: 'application/json' } });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const text = await res.text();
      if (text.length > 40 * 1024 * 1024) throw new Error('payload too large');
      return JSON.parse(text);
    } catch (error) {
      last = error;
      await new Promise((r) => setTimeout(r, 400 * (i + 1)));
    }
  }
  throw new Error(`${url}: ${last?.message ?? last}`);
}

/** 并发取一批 JSON；任何一条取失败或认不出，整批算失败。 */
async function getMany(urls, identify, concurrency = 10) {
  const out = new Array(urls.length);
  let next = 0;
  let failure = null;
  const worker = async () => {
    while (next < urls.length && failure === null) {
      const i = next++;
      try {
        const data = await getJson(urls[i]);
        if (!identify(data)) throw new Error(`${urls[i]}: no style_slug`);
        out[i] = data;
      } catch (error) {
        failure ??= error;
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, urls.length) }, worker));
  if (failure) throw failure;
  return out;
}

/** 稳定写入：按 slug 排序，避免上游顺序变化造成整份文件的假 diff。 */
const stable = (key, data) => (Array.isArray(data) ? data.slice().sort((a, b) => String(a?.[key] ?? '').localeCompare(String(b?.[key] ?? ''))) : data);

async function main() {
  const only = process.argv.includes('--only') ? process.argv[process.argv.indexOf('--only') + 1] : null;
  const keys = only ? [only] : Object.keys(SOURCES);
  let failed = 0;

  for (const key of keys) {
    const source = SOURCES[key];
    if (!source) throw new Error(`unknown source: ${key}`);
    const file = join(ROOT, source.out);
    try {
      const { data, count } = await source.fetch();
      const next = `${JSON.stringify(key === 'vz' ? stable('style_slug', data) : data, null, 2)}\n`;
      const prev = existsSync(file) ? readFileSync(file, 'utf8') : '';
      const before = prev === '' ? 0 : countIn(prev);
      if (prev === next) {
        console.log(`${key}: unchanged (${count} entries)`);
        continue;
      }
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, next);
      console.log(`${key}: refreshed, ${count} entries (was ${before})`);
    } catch (error) {
      failed++;
      console.error(`${key}: refresh failed, keeping the snapshot on disk — ${error.message}`);
    }
  }
  if (failed > 0) {
    console.error(`refresh: ${failed} source(s) failed; the build will use the committed snapshots`);
    process.exit(1);
  }
}

/** 粗略数一下旧文件里有多少条，只为在日志里显示「从多少变成多少」。 */
function countIn(text) {
  const m = text.match(/"(?:style_slug|id|tpl_[a-z0-9_]+)"/g);
  return m ? m.length : 0;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(error?.message ?? error);
    process.exit(1);
  });
}
