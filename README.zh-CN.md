# GPT-Image 2 案例库 · DSH Images 订阅源

[English](README.md) | 简体中文

把 [`freestylefly/awesome-gpt-image-2`](https://github.com/freestylefly/awesome-gpt-image-2)（约 36k ⭐，
546 条经过实测的 GPT-Image 案例）搬进 [DSH Images](https://github.com/kadaliao/dsh-images) 的「玩法」面板。
每个案例变成一条**开箱即用的配方**：提示词、尺寸、分类、原作者与原帖都在里面。

## 订阅

在 Images 面板里 **图片 → 玩法 → 订阅源 → 添加**，粘贴其中一个 URL：

| 源 | URL | 内容 |
|---|---|---|
| 案例库 | `https://raw.githubusercontent.com/CocoJiao/dsh-images-gptimage2/main/index.json` | 约 477 条案例，一条一图一提示词 |
| 案例库（国内镜像） | `https://cdn.jsdelivr.net/gh/CocoJiao/dsh-images-gptimage2@main/index.json` | 同上，走 jsDelivr |
| 模板玩法 | `https://raw.githubusercontent.com/CocoJiao/dsh-images-gptimage2/main/templates.json` | 20 条可填空的工业模板 |

插件会每周刷新一次，也可以在「订阅源」里点刷新手动拉。

> 两个源挂在 `CocoJiao` 账号下，由 GitHub Actions **每周一 05:17（UTC+8）** 自动从上游重建，
> 也可以在仓库的 Actions 页面点 **Run workflow** 手动跑一次。同一份数据有两个 URL，哪个快用哪个：
> 上游的 raw 在国内偶尔不通，jsDelivr 通常更稳。

## 里面有什么

- **案例（index.json）**：从上游 546 条里筛出 477 条。每条都过了插件自己的格式校验，按「精选优先、最新在前」排序。
  - 170 条带可填空位（`{{subject}}`、`{{country}}` 之类），填完直接出图；
  - 60 条需要一张参考照片，插件会主动向你要；
  - 竖版、横版、方图按原提示词里的比例自动定。
- **模板（templates.json）**：从上游 `docs/templates.md` 的 13 类工业模板里策展出 20 条通用结构，适合换主题反复用。

## 少了什么，为什么

下面这些**故意没有收录**：

| 类别 | 例子 | 原因 |
|---|---|---|
| 真人 | 特朗普直播间、马斯克篆刻、刘亦菲直播 | 不涉及真实公众人物 |
| 版权角色/IP | 哈利波特、皮卡丘、原神、高达、圣斗士、漫威 | 不点名受版权保护的角色或系列 |
| 品牌被画进画面 | Netflix 首页、Nike 概念板、Vogue 封面、iPhone 抓拍 | 不点名品牌 |

有些品牌只是**当形容词用**（`Instagram-worthy`、`Pinterest-style`），这些不丢，改写成中性说法
（`social-media aesthetic`）后保留。工作室名（Pixar、Ghibli）也一样改成风格描述
（`a high-end 3D animation film`、`a hand-painted animated film`）——这也是上游 DSH Images
内置玩法一直以来的做法。被挡下的每条都记在 [`build-report.json`](build-report.json) 里，写明原因。

## 怎么做的

```
上游 data/cases.json
   ↓ scripts/transform.mjs   字段映射：分类归一、比例推断、占位符转 {{slot}}、JSON 提示词拆壳、双语留中文
   ↓ scripts/guard.mjs       合规门禁：链接 → 品牌改写 → 否定语境 → 真人/IP 丢弃
   ↓ normalizeRecipe()       插件自己的格式函数（副本在 scripts/recipe-format.mjs）
   ↓ scripts/validate.mjs    成品校验：id 唯一、提示词长度、分类合法、体积 ≤5 MB、无链接
   ↓
index.json / templates.json / build-report.json
```

封面**不搬图**，直接热链上游的 `data/images/`，走 jsDelivr 并固定 `@main`
（不能锁 commit：插件按封面 URL 的哈希做缓存，URL 一变就得全量重下 150 MB）。

## 自己跑一遍

```bash
node scripts/sync.mjs --from-file upstream/cases.json --commit 0999cbf   # 离线复现，不联网
node scripts/sync.mjs --check                                            # 只校验不写文件
node scripts/validate.mjs                                                # 校验成品
node --test test/*.test.mjs                                              # 51 项测试
```

`upstream/` 里放着上次抓取的上游快照与 commit，所以离线也能复现同一份结果。

## 许可与署名

- 本仓库的脚本：[MIT](LICENSE)。
- 案例的提示词与图片版权属各自原作者，每条配方都在 `source` / `author` 里写明原帖与作者。
- 上游仓库本身是 MIT；它对第三方内容的说明见其 README 的 Licence 与 Disclaimer 章节。
- 想移除某一条：开个 issue 说明是哪条，会尽快下架。

## 致谢

- [freestylefly/awesome-gpt-image-2](https://github.com/freestylefly/awesome-gpt-image-2) —— 全部案例与图片的来源。
- [kadaliao/dsh-images](https://github.com/kadaliao/dsh-images) —— 玩法格式与订阅源机制。
- [kadaliao/dsh-images-recipes](https://github.com/kadaliao/dsh-images-recipes) —— 本仓库的流水线骨架照它做的。
