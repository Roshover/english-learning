# 内容编写说明（content/）

> 给内容作者 / 维护者：**这里就是课程内容的唯一来源**。
> 不需要改 `index.html`、`js/`、`css/` 或任何服务端源码；只写 `content/` 下的 JSON 即可。
> 详细的分步指南见仓库根目录 [SKILL.md](../SKILL.md)。

## 文件分工

| 文件 | 作用 | 是否参与加载 / hash |
| --- | --- | --- |
| `manifest.json` | 内容格式版本：`{ "schemaVersion": 1 }` | ✅ |
| `scenes-index.json` | 首页分类与场景清单：`{ "categories": [...] }`，`sceneIds` 决定场景顺序 | ✅ |
| `scenes/<id>.json` | 一个场景一个文件；`<id>` 必须与文件名、内部 `id`、清单里的 id 完全一致 | 仅清单引用的场景 ✅ |
| `scenes/_TEMPLATE.json` | 新建场景用的模板 | ❌（`_` 开头的文件会被忽略） |
| `patterns.json` | 句型公式：`{ "categories": [...] }` | ✅ |
| `glossary.json` | 精修词库：`{ "word": { phonetic?, pos?, meaning{zh,en}, collocations? } }` | ✅ |
| `common-words.json` | 常用基础词：`{ "word": "中文释义" }` | ✅ |
| `README.md` | 本说明 | ❌ |

- 所有文件都是 **UTF-8 无 BOM、2 空格缩进** 的标准 JSON（不能有注释、不能有末尾多余逗号）。
- `_` 开头的场景文件（包括 `_TEMPLATE.json`）不参与加载和校验；未在清单登记的普通场景文件会给出 warning，但不会被加载。
- 不按发布版本拆 v1/v2 文件：格式版本看 `manifest.schemaVersion`，是否重新导入看内容 hash，历史版本交给 git 管理。

## 场景文件字段

```json
{
  "id": "restaurant-order",
  "category": { "zh": "日常生活", "en": "Daily Life" },
  "icon": "🍽️",
  "minutes": 6,
  "level": { "zh": "初级", "en": "Beginner" },
  "title": { "zh": "餐厅点餐", "en": "Ordering at a Restaurant" },
  "scene": { "zh": "一句话背景", "en": "One-line context" },
  "vocabulary": [
    {
      "word": "menu",
      "phonetic": "/ˈmenjuː/",
      "pos": "n.",
      "meaning": { "zh": "菜单", "en": "a list of dishes" },
      "example": "Could I see the menu, please?"
    }
  ],
  "dialogue": [
    { "divider": { "zh": "① 入座点餐", "en": "① Ordering" } },
    {
      "roleKey": "guest",
      "role": { "zh": "你", "en": "You" },
      "en": "Hi, a table for two, please.",
      "zh": "你好，两位。"
    }
  ]
}
```

必填 / 可选：

- 必填：`id`、`title`（zh/en）、`scene`（zh/en）、`vocabulary`、`dialogue`。
- 可选（出现就会校验类型）：`category`（zh/en 双语）、`icon`（emoji 字符串）、`minutes`（数字）、`level`（zh/en 双语）。
- `vocabulary[]`：`word` 必填；`meaning` 必填（zh/en 都要有）；`phonetic` / `pos` / `example` 可选。
- `dialogue[]` 有两种元素：
  - 分节标题：`{ "divider": { "zh": "...", "en": "..." } }`
  - 对话行：`roleKey`、`role{zh,en}`、`en`、`zh` 全部必填；`en` 不能为空。
  - 至少要有 **一条真实对话行**；`divider` 只是分段标题，不计入“对话行”统计。
- `roleKey` 决定气泡位置：`'guest'`（或 `'me'` / `'self'`）显示在右侧（学习者一方），其它值（`'staff'`、`'pm'`、`'dev'` …）显示在左侧。

## 分类清单字段

`scenes-index.json`：

```json
{
  "categories": [
    {
      "key": "travel",
      "name": { "zh": "出国旅游", "en": "Travel" },
      "icon": "✈️",
      "desc": { "zh": "交通、酒店、餐厅……", "en": "Transport, hotels, restaurants…" },
      "sceneIds": ["hotel-check-in"]
    }
  ]
}
```

- `key` 必须唯一、非空；`name` 双语必填；`sceneIds` 必须是数组（可以为空）；`icon` / `desc` 可选。
- 所有分类的 `sceneIds` 合起来必须 **全局唯一**（同一个场景 id 只能登记一次）。
- 场景 id 必须对应 `scenes/<id>.json` 文件，且文件里的 `id` 与登记 id 一致。

## 句型、词库、常用词

- `patterns.json`：分类含 `key`（唯一）、`name{zh,en}`、可选 `icon`、`patterns[]`；每条句型含 `formula`、`meaning{zh,en}`、`usage{zh,en}`、`examples[]`（每条示例 `en` 必填，`zh` 可选）。
- `glossary.json`：value 为词条；`meaning{zh,en}` 必填；`phonetic` / `pos` 可选；`collocations` 可选，每项 `en` 必填、`zh` 可选。
- `common-words.json`：value 必须是非空字符串（简明中文释义）。

## 怎么加内容

1. **加场景**：复制 `scenes/_TEMPLATE.json` 为 `scenes/<id>.json`，把 `REPLACE-scene-id` 全部改成 `<id>`，填写内容；再到 `scenes-index.json` 对应分类的 `sceneIds` 里登记 `<id>`。
2. **加分类**：在 `scenes-index.json` 的 `categories` 里追加一个分类对象（注意 `key` 唯一）。
3. **加句型**：编辑 `patterns.json`，在已有分类的 `patterns` 里追加，或新增分类对象。
4. **补词条**：按需要编辑 `glossary.json`（带音标/搭配）或 `common-words.json`（只要中文释义）。

## 校验与生效

```bash
# 只校验，不连接数据库（推荐每次改完先跑）
cd server && npm run check:content
# 或在仓库根目录跑同一套规则的薄包装
node tools/check-content.mjs

# 开发模式：改 content/ 下的 JSON 会自动重启并重新导入
cd server && npm run dev

# 强制重新导入当前内容（一般不用，启动时会自动比较 hash 决定是否导入）
cd server && npm run import
```

- 服务端启动时会自动读取 `content/`、完整校验、计算内容 hash；**hash 与上次导入相同就跳过**，不同（或首次启动）才在一个事务里重新导入内容表。用户数据（账号、生词本、笔记、进度）完全不参与导入。
- 生产环境（`npm run build && npm start`）没有文件监听：改完内容后**重启服务**即可自动重新导入（也可以先 `npm run import` 再重启）。
- 前端只通过后端 API 取内容（API-only），没有离线回退；**必须通过 `http://localhost:3000`** 访问，不要双击 `index.html`（`file://` 会提示加载失败）。
- 校验错误会一次全部列出，格式是 `文件 → 字段路径：中文原因`；按提示修到 `✓ 内容检查通过` 为止。
- 注意：`manifest.schemaVersion` 目前只支持 `1`，改错会直接报错。

## ⚠️ 已发布场景的对话行不要重排 / 插入

前端笔记按 `line_index` 保存（是 `dialogue` 数组的下标，**包含 divider**），学习进度也记录行号。
已经发布过的场景请：

- **不要重排已有对话行，也不要在中间插入/删除对话行或分节标题**（都会让索引整体错位，用户的笔记/进度会指到别的句子）；
- 需要扩写时，**追加到该场景 `dialogue` 数组末尾**，或另建一个新场景；
- 修正错别字、调整措辞（不改变数组顺序和长度）是安全的。

当前暂不提供对话行稳定 ID 的迁移机制；后续如果要做，会另立迁移方案。
