# 五个 DSH Images 订阅源

[English](README.md) | 简体中文

五个配方索引，给 [DSH Images](https://github.com/kadaliao/dsh-images) 的「玩法」面板用。
把四个公开提示词库整成插件自己的格式，一个库一个 JSON 文件 —— 每条配方都带提示词、尺寸、
分类、原作者与原帖。

| # | 源 | 上游 | 条数 | 是什么 |
|---|---|---|---|---|
| 1 | 案例库 | [`freestylefly/awesome-gpt-image-2`](https://github.com/freestylefly/awesome-gpt-image-2)（36k ⭐） | 477 | 一条实测案例，一图一提示词 |
| 2 | 模板玩法 | 从该库 `docs/templates.md` 策展 | 20 | 可填空的工业模板结构 |
| 3 | 海报风格手册 | [`VigoZhao/AI-Visual-Prompt-Cookbook`](https://github.com/VigoZhao/AI-Visual-Prompt-Cookbook)（927 ⭐，MIT） | 328 | 有名字的海报／编辑风格，带参数 |
| 4 | 热门提示词榜 | [`jau123/nanobanana-trending-prompts`](https://github.com/jau123/nanobanana-trending-prompts)（760 ⭐，CC BY 4.0） | 1285 | 按点赞数排序的热门提示词 |
| 5 | 双语参数模板 | [`TanShilongMario/PromptFill`](https://github.com/TanShilongMario/PromptFill)（MIT） | 235 | 中英双语模板，每个空位自带预设值 |

每个源各自一个文件，因为插件对单个源有 5 MB / 3000 条的上限。

## 订阅

在 Images 面板里 **图片 → 玩法 → 订阅源 → 添加**，粘贴其中一个 URL：

| 源 | URL |
|---|---|
| 案例库 | `https://raw.githubusercontent.com/CocoJiao/dsh-images-gptimage2/main/index.json` |
| 模板玩法 | `https://raw.githubusercontent.com/CocoJiao/dsh-images-gptimage2/main/templates.json` |
| 海报风格手册 | `https://raw.githubusercontent.com/CocoJiao/dsh-images-gptimage2/main/cookbook.json` |
| 热门提示词榜 | `https://raw.githubusercontent.com/CocoJiao/dsh-images-gptimage2/main/trending.json` |
| 双语参数模板 | `https://raw.githubusercontent.com/CocoJiao/dsh-images-gptimage2/main/promptfill.json` |

国内 raw 不通时，把 `raw.githubusercontent.com/CocoJiao/dsh-images-gptimage2/main/` 换成
`cdn.jsdelivr.net/gh/CocoJiao/dsh-images-gptimage2@main/` 即可。
五个源互相独立，想订哪几个订哪几个，面板里会分开显示。

插件会每周刷新一次，也可以在「订阅源」里点刷新手动拉。

> 五个文件都挂在 `CocoJiao` 账号下，由 GitHub Actions **每周一 05:17（UTC+8）** 自动从上游重建，
> 也可以在仓库的 Actions 页面点 **Run workflow** 手动跑一次。

## 里面有什么

**案例库（index.json）**：从上游 546 条里筛出 477 条。每条都过了插件自己的格式校验，按「精选优先、最新在前」排序。

- 170 条带可填空位（`{{subject}}`、`{{country}}` 之类），填完直接出图；
- 60 条需要一张参考照片，插件会主动向你要；
- 竖版、横版、方图按原提示词里的比例自动定。

**模板玩法（templates.json）**：从上游 `docs/templates.md` 的 13 类工业模板里策展出 20 条通用结构，适合换主题反复用。

**海报风格手册（cookbook.json）**：344 个命名的风格里收 328 条 —— 字体海报、极简编辑、产品广告、
杂志拼贴、照片涂鸦、旅行城市。上游每个风格是一份带 12–14 个变量的模板，而插件只允许 8 个空位，
所以把不重要的变量**烘焙**成它自己的示例值写进正文，只留用户真想改的那几个当空位。
比例与「不要出现什么」这两类系统变量一律烘焙。封面用各自的 `preview-16x9.jpg`。

**热门提示词榜（trending.json）**：1285 条按原帖点赞数排序 —— 这也是面板的排序依据。
上游这个文件**一条标题都没有**，所以标题从正文里榨：整段 JSON 的提示词先解析再按语义键拼，
比例与序号前缀剥掉，实在榨不出来就退回「作者 · 类目」。

**双语参数模板（promptfill.json）**：235 条中英双语模板（另外 4 条是视频模板，已剔除）。
上游给每个空位都配了中英预设值，所以什么都不改也能直接出图。
空位在正文里重复出现时（3×3 九宫格就是九个姿势），每处拆成彼此独立的空位，而不是把同一个值复制九次。

## 少了什么，为什么

下面这些**故意没有收录**：

| 类别 | 例子 | 原因 |
|---|---|---|
| 真人 | 特朗普直播间、马斯克篆刻、刘亦菲直播 | 不涉及真实公众人物 |
| 版权角色/IP | 哈利波特、皮卡丘、原神、高达、圣斗士、漫威 | 不点名受版权保护的角色或系列 |
| 品牌被画进画面 | Netflix 首页、Nike 概念板、Vogue 封面、iPhone 抓拍 | 不点名品牌 |

三个新源同样处理：真人、版权角色、被当作画面内容点名的品牌一律拦下，能改写品牌词的就不整条丢弃
—— 这就是海报手册 344 条丢 32 条、热门榜 1446 条丢 151 条的原因。

有些品牌只是**当形容词用**（`Instagram-worthy`、`Pinterest-style`），这些不丢，改写成中性说法
（`social-media aesthetic`）后保留。工作室名（Pixar、Ghibli）也一样改成风格描述
（`a high-end 3D animation film`、`a hand-painted animated film`）——这也是上游 DSH Images
内置玩法一直以来的做法。被挡下的每条都记在 [`build-report.json`](build-report.json) 里，写明原因。

## 怎么做的

```
上游 data/cases.json / styles/<slug>/style.json ×344 / prompts.json / templates.json
   ↓ scripts/refresh.mjs    拉三个新源的快照（取不到就用仓库里那份，不让网络挡住构建）
   ↓ scripts/sources/*.mjs  各源自己的字段映射：VigoZhao 烘焙变量 / jau 榨标题 / PromptFill 拆索引空位
   ↓ scripts/transform.mjs   字段映射：分类归一、比例推断、占位符转 {{slot}}、JSON 提示词拆壳、双语留中文
   ↓ scripts/guard.mjs       合规门禁：链接 → 品牌改写 → 否定语境 → 真人/IP 丢弃
   ↓ normalizeRecipe()       插件自己的格式函数（副本在 scripts/recipe-format.mjs）
   ↓ scripts/admit.mjs       四源共用的准入关卡：去重 → 门禁 → 摘要与空位默认值也过门禁 → 格式化
   ↓ scripts/validate.mjs    成品校验：id 唯一、提示词长度、分类合法、体积 ≤5 MB、无链接
   ↓
index.json / templates.json / cookbook.json / trending.json / promptfill.json / build-report.json
```

封面**不搬图**，直接热链上游的 `data/images/`，走 jsDelivr 并固定 `@main`
（不能锁 commit：插件按封面 URL 的哈希做缓存，URL 一变就得全量重下 150 MB）。

## 自己跑一遍

```bash
node scripts/sync.mjs --from-file upstream/cases.json --commit 0999cbf   # 离线复现，不联网
node scripts/sync.mjs --check                                            # 只校验不写文件
node scripts/validate.mjs                                                # 校验成品
node scripts/refresh.mjs                                                 # 刷新三个新源的快照
node --test test/*.test.mjs                                              # 69 项测试
```

`upstream/` 里放着上次抓取的上游快照与 commit，所以离线也能复现同一份结果。
`upstream/vz/`、`upstream/jau.json`、`upstream/pf/` 是三个新源的快照，由 `scripts/refresh.mjs` 更新，
每周的 Action 会先跑它再构建。

## 许可与署名

- 本仓库的脚本：[MIT](LICENSE)。
- 四家的许可各自如下，逐条写在配方的 `source.license` 里：
  - 案例库：MIT（`freestylefly/awesome-gpt-image-2`）
  - 海报风格手册：MIT（`VigoZhao/AI-Visual-Prompt-Cookbook`）
  - 热门提示词榜：**CC BY 4.0**（`jau123/nanobanana-trending-prompts`，© MeiGen.ai）—— 署名是许可要求
  - 双语参数模板：MIT（`TanShilongMario/PromptFill`）
- 提示词与图片版权属各自原作者，每条配方都在 `source` / `author` 里写明原帖与作者。
- 各上游对第三方内容的说明见其 README 的 Licence 与 Disclaimer 章节。
- 想移除某一条：开个 issue 说明是哪条，会尽快下架。

## 致谢

- [freestylefly/awesome-gpt-image-2](https://github.com/freestylefly/awesome-gpt-image-2) —— 案例库全部案例与图片的来源。
- [VigoZhao/AI-Visual-Prompt-Cookbook](https://github.com/VigoZhao/AI-Visual-Prompt-Cookbook) —— 海报风格手册。
- [jau123/nanobanana-trending-prompts](https://github.com/jau123/nanobanana-trending-prompts)（© MeiGen.ai）—— 热门提示词榜。
- [TanShilongMario/PromptFill](https://github.com/TanShilongMario/PromptFill) —— 双语参数模板。
- [kadaliao/dsh-images](https://github.com/kadaliao/dsh-images) —— 玩法格式与订阅源机制。
- [kadaliao/dsh-images-recipes](https://github.com/kadaliao/dsh-images-recipes) —— 本仓库的流水线骨架照它做的。
