# Five recipe sources for DSH Images

[简体中文](README.zh-CN.md) | English

Five recipe indexes for [DSH Images](https://github.com/kadaliao/dsh-images), the image plugin for
DeepSeek Harness. It takes four public prompt libraries, converts them into the plugin's own format,
and publishes one JSON file per library — a prompt, a size, a category, the author and the original
post in every recipe.

| # | Source | Upstream | Recipes | What it is |
|---|---|---|---|---|
| 1 | Case library | [`freestylefly/awesome-gpt-image-2`](https://github.com/freestylefly/awesome-gpt-image-2) (36k ⭐) | 477 | one tested case, one picture, one prompt |
| 2 | Templates | curated here from that repo's `docs/templates.md` | 20 | fill-in-the-blank industrial structures |
| 3 | Poster cookbook | [`VigoZhao/AI-Visual-Prompt-Cookbook`](https://github.com/VigoZhao/AI-Visual-Prompt-Cookbook) (927 ⭐, MIT) | 328 | named poster/editorial styles with parameters |
| 4 | Trending board | [`jau123/nanobanana-trending-prompts`](https://github.com/jau123/nanobanana-trending-prompts) (760 ⭐, CC BY 4.0) | 1285 | the most-liked prompts, ranked by likes |
| 5 | Parameter templates | [`TanShilongMario/PromptFill`](https://github.com/TanShilongMario/PromptFill) (MIT) | 235 | bilingual templates with per-blank presets |

Each source is a separate file because the plugin caps a source at 5 MB and 3000 recipes.

## Subscribe

In the Images panel: **Recipes → Sources → Add**, then paste one of these.

| Source | URL |
|---|---|
| Case library | `https://raw.githubusercontent.com/CocoJiao/dsh-images-gptimage2/main/index.json` |
| Templates | `https://raw.githubusercontent.com/CocoJiao/dsh-images-gptimage2/main/templates.json` |
| Poster cookbook | `https://raw.githubusercontent.com/CocoJiao/dsh-images-gptimage2/main/cookbook.json` |
| Trending board | `https://raw.githubusercontent.com/CocoJiao/dsh-images-gptimage2/main/trending.json` |
| Parameter templates | `https://raw.githubusercontent.com/CocoJiao/dsh-images-gptimage2/main/promptfill.json` |

Swap `raw.githubusercontent.com/CocoJiao/dsh-images-gptimage2/main/` for
`cdn.jsdelivr.net/gh/CocoJiao/dsh-images-gptimage2@main/` if raw is slow from where you are.
Add whichever ones you want — each is independent, and the panel keeps them apart.

The plugin refreshes a source weekly; **Refresh** in the Sources sheet pulls it now.

> All five files live under the `CocoJiao` account and are rebuilt from upstream every **Monday
> 05:17 (UTC+8)** by GitHub Actions. **Run workflow** on the Actions tab rebuilds on demand.

## What is in it

**Case library (`index.json`)** — 477 of the upstream 546, each one checked with the plugin's own
recipe format. Ordered featured-first, then newest.

- 170 carry blanks (`{{subject}}`, `{{country}}`) you fill in before drawing;
- 60 need a reference photo, and the plugin asks for it;
- portrait, landscape or square, read from the ratio the original prompt asked for.

**Templates (`templates.json`)** — 20 general structures curated from the 13 industrial template
families in the upstream `docs/templates.md`; made to be reused with a different subject.

**Poster cookbook (`cookbook.json`)** — 328 of 344 named styles: type posters, editorial minimal,
product campaigns, zine collage, photo-plus-doodle, travel. Each upstream style is a template with
12–14 variables; the plugin allows 8 blanks, so the unimportant ones are **baked** into the text at
their own example value and only the user-facing ones stay as blanks. Aspect ratio and the style's
"avoid this" list are always baked. Every one keeps its `preview-16x9.jpg` as the cover.

**Trending board (`trending.json`)** — 1285 prompts ranked by the likes they got on the original
post, which is also what the panel sorts by. The upstream file has no titles at all, so each title
is derived from the body: JSON prompts are parsed and their semantic keys joined, ratios and list
numbers stripped, and if nothing usable comes out it falls back to `author · category`.

**Parameter templates (`promptfill.json`)** — 235 bilingual templates (four were video templates and
are dropped). The upstream format ships a preset value for every blank, in Chinese and English, so
you get a working image before you change anything. Where a blank repeats in the body (a 3×3 grid
with nine poses) each occurrence becomes its own blank instead of nine copies of one value.

## What was left out, and why

These are **deliberately not included**:

| Kind | Examples | Reason |
|---|---|---|
| Real people | a Trump livestream, a Musk seal carving, a celebrity broadcast | no real public figures |
| Copyrighted characters | Harry Potter, Pikachu, Genshin, Gundam, Saint Seiya, Marvel | names no copyrighted characters or franchises |
| Brands drawn into the frame | a Netflix homepage, a Nike concept board, a Vogue cover, an iPhone snapshot | names no brands |

Plus, from the three new sources: real people, copyrighted characters and brands named as content
are dropped the same way, and brand words are rewritten rather than the recipe being thrown away —
that is why the cookbook drops 32 of 344 and the trending board 151 of 1446.

Brands used merely as **adjectives** (`Instagram-worthy`, `Pinterest-style`) are kept: they are
rewritten into neutral wording (`social-media aesthetic`). Studio names (Pixar, Ghibli) become
style descriptions (`a high-end 3D animation film`, `a hand-painted animated film`) — the same
approach the built-in DSH Images recipes take. Every dropped case is listed with its reason in
[`build-report.json`](build-report.json).

## How it is built

```
four upstreams: cases.json / 344 style.json / prompts.json / templates.json
   ↓ scripts/refresh.mjs     refresh the three new snapshots (a failure keeps the committed one)
   ↓ scripts/sources/*.mjs   per-source mapping: bake variables / derive titles / split indexed blanks
   ↓ scripts/transform.mjs   case library mapping: categories, ratio, [X] → {{slot}}, JSON prompts
   ↓ scripts/admit.mjs       the gate all four share: dedupe → compliance → summaries and defaults
   ↓ scripts/guard.mjs       links → brand rewrites → negations → drop people / IP
   ↓ normalizeRecipe()       the plugin's own format function (copy in scripts/recipe-format.mjs)
   ↓ scripts/validate.mjs    unique ids, prompt length, categories, ≤5 MB, no links
```
→ `index.json`, `templates.json`, `cookbook.json`, `trending.json`, `promptfill.json`, `build-report.json`

Covers are **not mirrored**. They hot-link each upstream's own image host at `@main` — not a pinned
commit: the plugin caches a cover by a hash of its URL, so changing the URL would re-download it all.
The one exception is PromptFill's 100 `cms-assets.youmind.com` covers, which are unreachable
directly and go through `wsrv.nl` — the plugin has no cover fallback for a custom source, so a dead
host would just mean a blank thumbnail.

## Run it yourself

```bash
node scripts/sync.mjs --from-file upstream/cases.json --commit 0999cbf   # offline, no network
node scripts/sync.mjs --check                                            # validate, write nothing
node scripts/validate.mjs                                                # check the built index
node scripts/refresh.mjs                                                 # refresh the three snapshots
node --test test/*.test.mjs                                              # 83 tests
```

`upstream/` holds the last snapshot of each source and its commit, so an offline run reproduces the
same index. `scripts/refresh.mjs` updates them; the weekly Action runs it before building.

## Licence and credit

- The scripts here: [MIT](LICENSE).
- Each upstream's licence is recorded per recipe in `source.license`:
  - case library — MIT (`freestylefly/awesome-gpt-image-2`)
  - poster cookbook — MIT (`VigoZhao/AI-Visual-Prompt-Cookbook`)
  - trending board — **CC BY 4.0** (`jau123/nanobanana-trending-prompts`, © MeiGen.ai); attribution
    is a condition of the licence, so `author` and `source.author` keep the original poster's name
  - parameter templates — MIT (`TanShilongMario/PromptFill`)
- Prompts and pictures belong to the people who wrote and drew them; every recipe names its
  original post and author in `source` and `author`.
- Each upstream's notes on third-party content are in its own README (Licence and Disclaimer).
- Want one entry gone? Open an issue naming it and it is removed.

## Thanks

- [freestylefly/awesome-gpt-image-2](https://github.com/freestylefly/awesome-gpt-image-2) — every case and picture.
- [VigoZhao/AI-Visual-Prompt-Cookbook](https://github.com/VigoZhao/AI-Visual-Prompt-Cookbook) — the poster cookbook.
- [jau123/nanobanana-trending-prompts](https://github.com/jau123/nanobanana-trending-prompts) (© MeiGen.ai) — the trending board.
- [TanShilongMario/PromptFill](https://github.com/TanShilongMario/PromptFill) — the parameter templates.
- [kadaliao/dsh-images](https://github.com/kadaliao/dsh-images) — the recipe format and the source mechanism.
- [kadaliao/dsh-images-recipes](https://github.com/kadaliao/dsh-images-recipes) — this repository's pipeline follows it.
