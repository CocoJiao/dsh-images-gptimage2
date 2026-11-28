# 来源与署名

本仓库不生产提示词，只是把 [`freestylefly/awesome-gpt-image-2`](https://github.com/freestylefly/awesome-gpt-image-2)
的公开案例整理成 DSH Images 能读的订阅源格式。

## 上游

- 仓库：<https://github.com/freestylefly/awesome-gpt-image-2>
- 许可：MIT（见其 `LICENSE`）
- 数据文件：`data/cases.json`（546 条）、`docs/templates.md`（13 类工业模板）
- 图片：`data/images/caseN.jpg|png`，由本仓库**热链**引用，不复制、不再分发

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

## 移除请求

如果你是某条提示词或图片的权利人，希望它从本仓库移除：请开一个 issue，写明配方 id（形如 `gi2-550`）
或上游案例链接，核实后会立刻下架并从索引里删掉，无需说明理由。

## 本仓库脚本

脚本以 MIT 发布（见 [`LICENSE`](LICENSE)）。`scripts/recipe-format.mjs` 是
`@kadaliao/dsh-images` 的 `lib/recipes.mjs` 的副本（仅多一个注释头），版权归其作者。
