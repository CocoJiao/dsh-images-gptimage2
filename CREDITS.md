# 来源与署名

本仓库不生产提示词，只是把四个公开提示词库整理成 DSH Images 能读的订阅源格式。

## 上游

### 1. 案例库（index.json）

- 仓库：<https://github.com/freestylefly/awesome-gpt-image-2>
- 许可：MIT（见其 `LICENSE`）
- 数据文件：`data/cases.json`（546 条）、`docs/templates.md`（13 类工业模板）
- 图片：`data/images/caseN.jpg|png`，由本仓库**热链**引用，不复制、不再分发

### 2. 海报风格手册（cookbook.json）

- 仓库：<https://github.com/VigoZhao/AI-Visual-Prompt-Cookbook>
- 许可：**MIT**
- 数据文件：`styles/<slug>/style.json` × 344，封面 `styles/<slug>/preview-16x9.jpg`
- 图片：同样**热链**引用，不转存

### 3. 热门提示词榜（trending.json）

- 仓库：<https://github.com/jau123/nanobanana-trending-prompts>
- 许可：**CC BY 4.0**，版权所有 © 2026 MeiGen.ai（其 `LICENSE` 文件正文即 CC BY 4.0 全文，
  GitHub 因无法识别而显示为 NOASSERTION）
- 数据文件：`prompts/prompts.json`（1446 条）
- 图片：`https://images.meigen.ai/tweets/<id>/0.jpg`，热链引用
- **CC BY 4.0 要求署名**：每条配方的 `author`（形如 `x:某作者`）与 `source.author`（原作者名）
  都保留上游原值，`source.license` 写 `CC-BY-4.0`。若在别处再分发这些提示词，请一并保留署名。

### 4. 双语参数模板（promptfill.json）

- 仓库：<https://github.com/TanShilongMario/PromptFill>
- 许可：**MIT**
- 数据文件：`public/data/templates.json`（248 条，其中 4 条视频模板不收录）
- 图片：`imageUrl` 原样引用；其中 100 张的图床 `cms-assets.youmind.com` 在国内直连不通，
  经 `wsrv.nl` 图片代理转出（`https://wsrv.nl/?url=<原图>&w=800`）。

## 逐条例子的署名

每条配方都带两个字段，指向原作者与原帖：

```json
"author": "x:MrLarus",
"source": {
  "repo": "freestylefly/awesome-gpt-image-2",
  "url": "https://x.com/MrLarus/status/...",
  "license": "MIT",
  "author": "x:MrLarus"
}
```

`author` 的取值规则：

| 上游 `sourceLabel` | 本仓库 `author` |
|---|---|
| `@MrLarus` | `x:MrLarus` |
| `小红书号12345` | `xiaohongshu:12345` |
| `未提供` 或空 | `awesome-gpt-image-2` |

## 本仓库做的改动

为了让上游内容能在 DSH Images 里安全使用，逐条做了这些处理（全部可在
[`scripts/transform.mjs`](scripts/transform.mjs)、[`scripts/guard.mjs`](scripts/guard.mjs) 与
[`guard/rules.json`](guard/rules.json) 里查证）：

1. **格式**：字段名与结构改成插件 `lib/recipes.mjs` 的配方格式；上游 13 个分类归一到插件的 9 个 `category`。
2. **占位符**：`[CITY NAME]`、`{argument name="x" default="y"}` 统一改成 `{{city_name}}`，默认值搬到 `slots[].default`。
3. **JSON 提示词**：整个是 JSON 的 82 条，取出其中的 `prompt` 字段，其余扁平字段作为补充说明接在后面。
4. **双语**：`[中文]…[English]…` 的 161 条只保留中文段。
5. **长度**：超过插件 8000 字上限的，显式截断并在 `build-report.json` 记录。
6. **比例**：按提示词里的版式描述推断 `params.size`（竖/横/方）。
7. **合规**：
   - 真实公众人物、受版权保护的角色/IP → **整条不收录**；
   - 品牌作形容词、平台氛围、器材泛指 → **改写成中性说法**；
   - 工作室/在世艺术家名 → **改写成风格描述**；
   - 提示词里的 URL → 删除；
   - 被挡下的每一条都写进 `build-report.json`，含命中的规则与原文片段。
8. **封面**：不下载、不转存，直接引用上游图片 URL。

## 三个新源做的处理

1. **VigoZhao**：上游每个风格是 12–14 个 `{变量}` 的模板，插件上限 8 个空位。
   按语义优先级保留最多 8 个用户向变量当空位，其余**烘焙**成它自己的 `examples[0]` 值写进正文；
   `ASPECT_RATIO`、`STYLE_FIDELITY_ANCHORS`、`SOURCE_CONTENT_TO_AVOID` 三个系统变量一律烘焙
   （它们的示例值是空的，留成空位就会把空位名写进提示词）。
2. **jau123**：上游 1446 条**没有 title 字段**，标题从正文现榨（整段 JSON 的先解析再按语义键拼；
   比例与序号前缀剥掉；榨不出来退回「作者 · 类目」）。`likes`/`views` 写进 `stats.votes`/`stats.works`，
   面板因此按热度排序。
3. **PromptFill**：正文取英文版（中文版中位仅 195 字，英文 499 字）；标题/摘要/空位标签保留中英双语。
   正文里重复出现的空位（如 3×3 九宫格 `grid_pose` 出现 9 次）按上游的 `-0/-1/-2` 索引键拆成
   彼此独立的空位，各自带自己的预设值。

四家共同经过 `scripts/admit.mjs` 的同一套关卡：去重 → 合规门禁（链接 → 品牌改写 → 否定语境 → 真人/IP 丢弃）
→ 摘要与空位默认值、空位标签也过门禁 → 代码/破损占位检测 → 插件格式化。

## 移除请求

如果你是某条提示词或图片的权利人，希望它从本仓库移除：请开一个 issue，写明配方 id
（案例库形如 `gi2-550`，海报手册 `vz-<slug>`，热门榜 `jw-<id>`，双语模板 `pf-<slug>`）
或上游链接，核实后会立刻下架并从索引里删掉，无需说明理由。

## 本仓库脚本

脚本以 MIT 发布（见 [`LICENSE`](LICENSE)）。`scripts/recipe-format.mjs` 是
`@kadaliao/dsh-images` 的 `lib/recipes.mjs` 的副本（仅多一个注释头），版权归其作者。
