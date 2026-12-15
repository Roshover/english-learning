# SKILL：给「实战英语 Real-Talk English」补充学习内容

> **给 AI / 维护者：补充内容前请先完整读完本文件，并严格遵守。**
> 本项目是**数据驱动**的：交互、样式、朗读、点词释义、生词本、笔记、复习中心等功能都写死在核心代码里。
> **补充内容 = 只新增/编辑 `content/` 下的 JSON 文件；核心代码一律不动。** 这样整体体验保持不变，也不会把项目改乱。

> ⚠️ **内容只来自 `content/*.json`，且前端只走 API**
> - 不再有 `data/*.js`，也不再维护任何静态回退数据；前端**必须**通过后端访问（`http://localhost:3000`），不能双击 `index.html`。
> - 改完内容**通常不用手动导入**：服务启动时会校验并计算内容 hash，变了才自动重新导入数据库。
> - 只想手动强制导入时用 `cd server && npm run import`；只校验不碰数据库用 `cd server && npm run check:content`。
> - 开发模式 `cd server && npm run dev` 已监听 `content/`，保存 JSON 会自动重启并重新导入。

---

## 🟢 使用方式（用户只需说一句）

用户通常只会这样交代，例如：

> **“按照 SKILL.md，帮我新增一篇学习对话，主题是：在机场办理登机和托运行李。”**

收到这类指令后，你（AI）要**自己完成全部工作，包括自动验证**，不需要用户再补充确认。

## 🤖 收到指令后必须按这个流程自动执行

1. **读完本文件全部内容**，理解字段规范与铁律。
2. **选分类（决定放到哪个 tab）**：先看主题能否归入某个**现有分类**（旅游 / IT 职场 / 日常生活…），能就用现有的；
   实在都不合适，再**新建一个分类**——分类写在 `content/scenes-index.json` 里，属于允许编辑的范围，
   **不算改源码**，首页 tab 会自动生成（见下方「➕ 新增一个分类」）。
3. **起 id**：由主题起一个小写连字符英文 id（如 `airport-checkin`）。
4. **建文件**：复制 `content/scenes/_TEMPLATE.json` 为 `content/scenes/<id>.json`，把两处 `REPLACE-scene-id` 换成 `<id>`，按字段规范写入高质量内容（词汇 8–15 个、对话 15–30 句、用 `divider` 分段、中英一一对应）。
5. **登记**：在 `content/scenes-index.json` 对应分类的 `sceneIds` 里加上 `<id>`。
6. **自动验证（必做，不要等用户开口）**：在仓库根目录运行
   ```bash
   node tools/check-content.mjs
   ```
   （也可以 `cd server && npm run check:content`；两者使用同一套服务端校验规则。）
7. **不过就改到过**：若输出有 `✗`，按「文件 → 字段路径：原因」逐条修复（**只改 `content/` 下的 JSON**，绝不改核心代码来“绕过”），然后重新运行第 6 步，直到输出 `✓ 内容检查通过`。
8. **汇报**：告诉用户新增了哪个场景、归入哪个分类、校验已通过；若始终无法通过校验，如实说明卡在哪里，不要谎报成功。

> ⚠️ 整个过程只允许新增/编辑 `content/` 下文件（见下方铁律），**绝不改动 `js/`、`css/`、`index.html`、`server/src/`、`tools/`**。

---

## 🚫 铁律（必须遵守）

**只允许新增 / 编辑：**

- `content/scenes/<id>.json` —— 每个场景一个文件（主要在这里写内容）
- `content/scenes-index.json` —— 分类与场景清单（登记场景 id）
- `content/patterns.json` —— 句型公式
- `content/glossary.json` —— 可选：精修词库 / 常用搭配
- `content/common-words.json` —— 可选：常用基础词（只放简明中文释义）
- `content/README.md` —— 内容编写说明（改文档不影响内容 hash）

**绝对禁止改动：**

- `index.html`
- `js/` 下任何文件（`app.js`、`dict.js`、`speech.js`、`i18n.js`、`wordbook.js`、`notes.js` 等）
- `css/` 下任何文件
- `server/src/` 下的服务端源码（包括校验器、导入器、路由）
- `server/seed/dict-core.js` —— 词典种子（15000 词条 / 17098 变形，由 `tools/build-dict.mjs` 生成；要改词典请重新生成而不是手改）
- `tools/` 下任何文件
- `content/manifest.json` 的 `schemaVersion`（当前固定为 `1`）

> 不确定时：**只加不改**。加完必须运行校验脚本确认通过。

---

## ✅ 新增一个场景（两步）

### 第 1 步：创建场景文件

1. 复制模板 `content/scenes/_TEMPLATE.json`。
2. 另存为 `content/scenes/<id>.json`。`<id>` 用小写英文+连字符，例如：
   `it-product-review`、`restaurant-order`、`airport-taxi`、`hotel-checkout`。
3. 把文件里两处 `"REPLACE-scene-id"` 改成这个 `<id>`——**文件名、内部 `id`、清单里的 id 三者必须完全一致**。
4. 填写内容（字段见下），保存为 UTF-8（无 BOM）、2 空格缩进的合法 JSON。

### 第 2 步：登记到清单

打开 `content/scenes-index.json`，把 `<id>` 加到合适分类的 `sceneIds` 数组里：

```json
{
  "categories": [
    {
      "key": "it",
      "name": { "zh": "IT / 职场", "en": "IT / Workplace" },
      "icon": "💼",
      "desc": { "zh": "…", "en": "…" },
      "sceneIds": ["it-product-review"]
    }
  ]
}
```

完成后：
- 开发模式（`npm run dev`）会自动重启并重新导入；
- 生产模式需要重启服务；
- 浏览器刷新即可看到新场景——朗读、逐句练习、点词释义、生词本、笔记、复习中心全部自动生效。

---

## ➕ 新增一个分类（Tab）—— 仍然只改内容 JSON，不算改源码

首页顶部的 tab（全部 / ✈️旅游 / 💼IT职场 / 🍽️日常生活…）**是根据 `content/scenes-index.json` 里的 `categories` 自动生成的**。
想加一个新 tab，只需在 `categories` 数组里加一个分类对象即可，**不要动 `js/`、`css/`、`index.html`**。

```json
{
  "key": "entertainment",
  "name": { "zh": "影音娱乐", "en": "Entertainment" },
  "icon": "🎬",
  "desc": { "zh": "看电影、听音乐、聊剧集等场景", "en": "Movies, music, shows…" },
  "sceneIds": ["movie-tickets"]
}
```

- `key` 全项目唯一（小写英文），不能和已有分类重复。
- `name` 的 zh / en 都必须填；`sceneIds` 必须是数组（可以为空）。
- 所有分类的 `sceneIds` 合起来必须全局唯一：同一个场景 id 只能登记一次。
- 把你的场景文件（`content/scenes/movie-tickets.json`）建好并在 `sceneIds` 里登记，刷新首页就会自动多出「🎬 影音娱乐」tab。

**什么时候才需要新建分类？** 仅当主题明显不属于任何现有分类时。能归入现有分类就优先复用，避免 tab 过多。

---

## 📐 场景数据字段

```json
{
  "id": "<id>",
  "category": { "zh": "出国旅游", "en": "Travel" },
  "icon": "💼",
  "minutes": 8,
  "level": { "zh": "初中级", "en": "Beginner–Intermediate" },
  "title": { "zh": "场景标题", "en": "Scene Title" },
  "scene": { "zh": "一句话背景", "en": "one-line context" },
  "vocabulary": [],
  "dialogue": []
}
```

- **必填**：`id`（三处一致）、`title`（zh/en）、`scene`（zh/en）、`vocabulary`、`dialogue`。
- **可选**（出现就校验类型）：`category`（zh/en）、`icon`（一个 emoji 字符串）、`minutes`（数字）、`level`（zh/en）。
- `title` / `scene` 的 zh 和 en 都必须是**非空字符串**。

**vocabulary 每项：**

```json
{
  "word": "user story",
  "phonetic": "/…/",
  "pos": "n.",
  "meaning": { "zh": "用户故事", "en": "a short feature description" },
  "example": "Let’s break this epic into user stories."
}
```

- `word`、`meaning`（zh 和 en 都要有）必填；`phonetic` / `pos` / `example` 可选（但出现时必须是字符串）。

**dialogue 每项（两选一）：**

```json
{ "divider": { "zh": "① 开场", "en": "① Opening" } }
```

```json
{
  "roleKey": "guest",
  "role": { "zh": "你", "en": "You" },
  "en": "English line.",
  "zh": "中文翻译。"
}
```

- 分节标题的 `divider` 需要 zh / en 都非空。
- 对话行的 `roleKey`、`role{zh,en}`、`en`、`zh` 全部必填，`en` 不能为空字符串。
- `dialogue` 里**至少要有 1 条真实对话行**（只有 divider 会校验失败）。
- `roleKey` 决定气泡左右与配色：
  - `'guest'`（或 `'me'` / `'self'`）→ **右侧蓝色气泡**，代表“学习者一方 / 你”；
  - 其它任意值（`'staff'`、`'pm'`、`'designer'`、`'dev'`、`'client'`…）→ **左侧灰色气泡**。

---

## ✍️ 文案质量要求

- 对话口语、真实，围绕一个**具体情境的完整流程**展开（有始有终）。
- 用 `divider` 分成几个自然阶段。
- `vocabulary` 收录该场景的生词、专业名词、地道表达（8–15 个为宜）。
- 中英一一对应，翻译自然、不逐字直译。
- 一个场景对话行数建议 15–30 句。

---

## 🔍 加完必须自检

在项目根目录运行（需要 Node >= 22 与已执行的 `cd server && npm install`）：

```bash
node tools/check-content.mjs
```

它会检查：

- `manifest.json` 是否存在、`schemaVersion` 是否为 `1`；
- `scenes-index.json` 的分类 key 是否唯一、字段是否齐全、场景 id 是否全局唯一；
- 清单引用的场景文件是否存在、`id` 是否与文件名/清单一致；
- 场景的 `title` / `scene` / `vocabulary` / `dialogue` 字段与类型；
- 句型、词库、常用词的结构；
- 有没有漏登记的“孤儿”场景文件（warning）；
- 同一份错误会**一次全部列出**（文件 + 字段路径 + 中文原因）。

**必须输出 `✓ 内容检查通过` 才算完成。** 有 `✗` 就按提示修，不要动核心代码去“绕过”。

预览：

```bash
cd server && npm run dev
# 浏览器打开 http://localhost:3000（不要用 file://）
```

服务启动时会自动校验 + 导入内容；如果 `npm run dev` 在跑，改 `content/` 下的 JSON 会自动重启。

---

## 📎 完整最小示例

`content/scenes/restaurant-order.json`：

```json
{
  "id": "restaurant-order",
  "category": { "zh": "日常生活", "en": "Daily Life" },
  "icon": "🍽️",
  "minutes": 6,
  "level": { "zh": "初级", "en": "Beginner" },
  "title": { "zh": "餐厅点餐", "en": "Ordering at a Restaurant" },
  "scene": {
    "zh": "你到一家餐厅坐下点餐、结账的完整流程。",
    "en": "Sitting down, ordering and paying at a restaurant."
  },
  "vocabulary": [
    {
      "word": "menu",
      "phonetic": "/ˈmenjuː/",
      "pos": "n.",
      "meaning": { "zh": "菜单", "en": "a list of dishes" },
      "example": "Could I see the menu, please?"
    },
    {
      "word": "recommend",
      "phonetic": "/ˌrekəˈmend/",
      "pos": "v.",
      "meaning": { "zh": "推荐", "en": "to suggest something" },
      "example": "What do you recommend?"
    }
  ],
  "dialogue": [
    { "divider": { "zh": "① 入座点餐", "en": "① Ordering" } },
    {
      "roleKey": "guest",
      "role": { "zh": "你", "en": "You" },
      "en": "Hi, a table for two, please.",
      "zh": "你好，两位。"
    },
    {
      "roleKey": "staff",
      "role": { "zh": "服务员", "en": "Waiter" },
      "en": "Sure, right this way. Here are your menus.",
      "zh": "好的，这边请。这是菜单。"
    }
  ]
}
```

然后在 `content/scenes-index.json` 的「日常生活」分类 `sceneIds` 里加 `"restaurant-order"`，运行校验脚本通过即可。

---

## 🧩 新增句型公式（Sentence Formulas）

句型公式是一个**全局独立栏目**（路由 `#/patterns`），数据集中在 `content/patterns.json` 一个文件里。
新增句型 = **只编辑 `content/patterns.json`**，不需要改任何其他文件。

### 数据结构

顶层是 `{ "categories": [...] }`。

**每个分类（category）：**

```json
{
  "key": "requesting",
  "name": { "zh": "请求 & 许可", "en": "Requesting & Permission" },
  "icon": "🙋",
  "patterns": []
}
```

**每个句型（pattern）：**

```json
{
  "formula": "Would you mind if I + past tense …?",
  "meaning": { "zh": "……", "en": "…" },
  "usage": { "zh": "……", "en": "…" },
  "examples": [
    { "en": "Would you mind if I opened the window?", "zh": "你介意我开一下窗户吗？" }
  ]
}
```

- 分类必须有 `key`（唯一）、`name{zh,en}`、`patterns[]`；`icon` 可选。
- 句型必须有 `formula`、`meaning{zh,en}`、`usage{zh,en}`、`examples[]`；每条示例 `en` 必填、`zh` 可选。
- `formula` 用英文写，动词形式用语法术语标注（如 `+ verb-ing`、`+ past tense`）。
- `meaning` 和 `usage` 中英都要填，`usage` 侧重“什么场景下用”和“容易出错的点”。
- `examples` 至少 2 个，要口语化、贴近真实场景（职场/旅行/日常均可）。
- 避免和已有句型重复——先通读现有内容再添加。

### 操作方式

- **给现有分类加句型**：找到对应 `key` 的分类，在其 `patterns` 数组末尾追加新对象。
- **新建一个分类**：在 `categories` 数组末尾追加一个新分类对象。
- **不需要**改 `index.html`、`js/`、`css/`、`scenes-index.json` 或任何其他文件。

---

## 📚 新增 / 修改词库

- **精修词库 `content/glossary.json`**：顶层是 `{ "word": { ... } }`（key 用小写单词）。
  ```json
  {
    "reservation": {
      "phonetic": "/ˌrezərˈveɪʃn/",
      "pos": "n.",
      "meaning": { "zh": "预订（房间、座位等）", "en": "a booking made in advance" },
      "collocations": [
        { "en": "make a reservation", "zh": "进行预订" }
      ]
    }
  }
  ```
  `meaning{zh,en}` 必填；`phonetic` / `pos` 可选；`collocations` 可选（每项 `en` 必填、`zh` 可选）。
- **常用基础词 `content/common-words.json`**：顶层是 `{ "word": "中文释义" }`，value 必须是非空字符串。
  只放简明中文释义；需要音标 / 搭配 / 例句的词请放到 `glossary.json`。
- 改词库后同样会由启动自动导入；前端启动时通过 `/api/v1/lexicon` 一次性取回内存，刷新页面即可生效。
- **服务端大词典**（`server/seed/dict-core.js`，15000 词条）不在这里维护，它由 `tools/build-dict.mjs` 生成，用 `npm run import:dict` 导入，属于另一套流程。

---

## ⚠️ 已发布场景的对话行不要重排 / 插入

前端笔记按 `line_index` 保存（是 `dialogue` 数组的下标，**包含 divider**），学习进度也记录行号。
已经发布过的场景请：

- **不要重排已有对话行，也不要在中间插入 / 删除对话行或分节标题**（都会让索引整体错位，用户的笔记 / 进度会指到别的句子）；
- 需要扩写时，**追加到该场景 `dialogue` 数组末尾**，或另建一个新场景；
- 修正错别字、调整措辞（不改变数组顺序和长度）是安全的。

当前暂不提供对话行稳定 ID 的迁移机制；后续如果要做，会另立迁移方案。

---

## ✅ 提交前检查清单

- [ ] 只改了 `content/` 下文件，没碰 `js/`、`css/`、`index.html`、`server/src/`、`tools/`
- [ ] 文件名 = 内部 `id` = 清单里登记的 id
- [ ] 必填字段齐全，中英双语都填了
- [ ] 没有重排 / 插入已发布场景的对话行
- [ ] `node tools/check-content.mjs`（或 `cd server && npm run check:content`）全部 ✓
- [ ] 需要时重启过服务（`npm run dev` 会自动重启）
- [ ] 本地预览过，首页能看到新场景，对话 / 词汇 / 朗读 / 点词都正常
