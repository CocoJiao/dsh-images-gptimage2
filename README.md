# GPT-Image 2 case library — a DSH Images recipe source

[简体中文](README.zh-CN.md) | English

A recipe source for [DSH Images](https://github.com/kadaliao/dsh-images), the image plugin for
DeepSeek Harness. It turns [`freestylefly/awesome-gpt-image-2`](https://github.com/freestylefly/awesome-gpt-image-2)
— about 546 tested GPT-Image cases, ~36k stars — into recipes the plugin can draw from: a prompt,
a size, a category, the author and the original post, all in the plugin's own format.

## Subscribe

In the Images panel: **Recipes → Sources → Add**, then paste one of these.

| Source | URL | What it is |
|---|---|---|
| Case library | `https://raw.githubusercontent.com/CocoJiao/dsh-images-gptimage2/main/index.json` | 477 cases, one picture and one prompt each |
| Case library (CDN) | `https://cdn.jsdelivr.net/gh/CocoJiao/dsh-images-gptimage2@main/index.json` | The same file over jsDelivr |
| Templates | `https://raw.githubusercontent.com/CocoJiao/dsh-images-gptimage2/main/templates.json` | 20 fill-in-the-blank industrial templates |

The plugin refreshes a source weekly; **Refresh** in the Sources sheet pulls it now.

> Both sources live under the `CocoJiao` account and are rebuilt from upstream every **Monday 05:17
> (UTC+8)** by GitHub Actions. **Run workflow** on the Actions tab rebuilds it on demand.

> Both URLs serve one file — use whichever is reachable. `raw.githubusercontent.com` can be slow
> from mainland China; jsDelivr usually is not.

## What is in it

- **Cases (`index.json`)** — 477 of the upstream 546, each one checked with the plugin's own
  recipe format. Ordered featured-first, then newest.
  - 170 carry blanks (`{{subject}}`, `{{country}}`) you fill in before drawing;
  - 60 need a reference photo, and the plugin asks for it;
  - portrait, landscape or square, read from the ratio the original prompt asked for.
- **Templates (`templates.json`)** — 20 general structures curated from the 13 industrial template
  families in the upstream `docs/templates.md`; made to be reused with a different subject.

## What was left out, and why

These are **deliberately not included**:

| Kind | Examples | Reason |
|---|---|---|
| Real people | a Trump livestream, a Musk seal carving, a celebrity broadcast | no real public figures |
| Copyrighted characters | Harry Potter, Pikachu, Genshin, Gundam, Saint Seiya, Marvel | names no copyrighted characters or franchises |
| Brands drawn into the frame | a Netflix homepage, a Nike concept board, a Vogue cover, an iPhone snapshot | names no brands |

Brands used merely as **adjectives** (`Instagram-worthy`, `Pinterest-style`) are kept: they are
rewritten into neutral wording (`social-media aesthetic`). Studio names (Pixar, Ghibli) become
style descriptions (`a high-end 3D animation film`, `a hand-painted animated film`) — the same
approach the built-in DSH Images recipes take. Every dropped case is listed with its reason in
[`build-report.json`](build-report.json).

## How it is built

```
upstream data/cases.json
   ↓ scripts/transform.mjs   field mapping: categories, ratio, [X] → {{slot}}, JSON prompts, bilingual
   ↓ scripts/guard.mjs       compliance: links → brand rewrites → negations → drop people / IP
   ↓ normalizeRecipe()       the plugin's own format function (copy in scripts/recipe-format.mjs)
   ↓ scripts/validate.mjs    checks: unique ids, prompt length, categories, ≤5 MB, no links
```
→ `index.json`, `templates.json`, `build-report.json`

Covers are **not mirrored**. They hot-link the upstream `data/images/` through jsDelivr at `@main`
— not a pinned commit: the plugin caches a cover by a hash of its URL, so changing the URL would
re-download all 150 MB.

## Run it yourself

```bash
node scripts/sync.mjs --from-file upstream/cases.json --commit 0999cbf   # offline, no network
node scripts/sync.mjs --check                                            # validate, write nothing
node scripts/validate.mjs                                                # check the built index
node --test test/*.test.mjs                                              # 51 tests
```

`upstream/` holds the last snapshot and its commit, so an offline run reproduces the same index.

## Licence and credit

- The scripts here: [MIT](LICENSE).
- Prompts and pictures belong to the people who wrote and drew them; every recipe names its
  original post and author in `source` and `author`.
- The upstream repository is MIT; its notes on third-party content are in its README (Licence and
  Disclaimer).
- Want one entry gone? Open an issue naming it and it is removed.

## Thanks

- [freestylefly/awesome-gpt-image-2](https://github.com/freestylefly/awesome-gpt-image-2) — every case and picture.
- [kadaliao/dsh-images](https://github.com/kadaliao/dsh-images) — the recipe format and the source mechanism.
- [kadaliao/dsh-images-recipes](https://github.com/kadaliao/dsh-images-recipes) — this repository's pipeline follows it.
