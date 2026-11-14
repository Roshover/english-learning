# 实战英语 · Real-Talk English

在真实场景里练英语：每个场景先过专业词汇，再逐句对话；**点句子或单词即可朗读**。
现在是**前后端分离**项目：前端仍是零构建的静态 SPA（`index.html` + `js/` + `css/`），
后端是 Node.js + Express + SQLite，提供内容、词典、账号、跨设备同步与 SM-2 复习。

> 只想看后端怎么跑、接口有哪些？见 [server/README.md](server/README.md)。
> 想部署？见 [DEPLOY.md](DEPLOY.md)。想补学习内容？见 [SKILL.md](SKILL.md)。

---

## 两种运行模式（先看这个，最容易困惑）

| 模式 | 怎么打开 | 能用到什么 |
|---|---|---|
| **纯静态** | 双击 `index.html`，或托管在 GitHub Pages | 场景/词汇/对话/朗读、点词查释义（本地词库 + 在线词典兜底）、生词本与笔记（localStorage）、句型公式、精学单词（**仅本地 166 词**）。**无法登录**（点登录会提示连不上账号服务）、没有服务端词典、没有跨设备同步、没有 SM-2 复习。 |
| **全栈** | 启动后端，访问 `http://localhost:3000` | 上表全部功能，外加：服务端词典（**15000 词条 / 17098 变形**）、注册登录、跨设备同步（服务端 SQLite）、SM-2 复习调度与复习界面、学习进度接口。 |

纯静态模式是刻意保留的降级路径：页面加载时先尝试后端接口，**连不上就自动回退到 `data/*.js`**，
所以同一个 `index.html` 既能双击打开，也能在后端下跑全栈。降级是静默的，不会弹错误。

---

## 快速开始（全新环境）

需要 **Node.js >= 22**（用到内置 `node:sqlite`，无需任何第三方数据库驱动）。

```bash
cd server
npm install
npm run import        # 把 data/*.js 的内容导入数据库（分类/场景/词汇/句型/词库）
npm run import:dict   # 把 server/seed/dict-core.js 的词典导入数据库（15000 词）
npm run dev           # 开发模式（tsx watch），监听 http://localhost:3000
```

然后浏览器打开 **http://localhost:3000**（不要用 `file://`，那样拿到的是纯静态模式）。

几点说明（均已实测）：

- 第一次启动会自动建表（迁移 001~004），但内容表是空的 —— **不跑 `npm run import` 时 `/api/v1/categories` 返回 `data: []`**。
- 想跑编译后的版本：`npm run build && npm start`。
- 只想看纯静态版：直接双击 `index.html`。朗读建议用 Chrome / Edge / Safari。
- 数据库文件默认在 `server/data/app.db`（已被 `.gitignore` 忽略），删掉重跑 import 即可重建。

---

## 功能列表

### 已实现

- 📂 **分类场景**：3 个分类（出国旅游 / IT·职场 / 日常生活）、2 个示例场景，可数据驱动扩展
- 📘 **词汇预习**：音标、词性、双语释义、例句
- 💬 **情景对话**：中英对照、气泡式角色对话、分节标题
- 🔊 **点击朗读**：整句 / 单词 / 逐句连读（浏览器原生 Web Speech API，无需 key）
- 🃏 **点词看释义**：本地词库 → 服务端词典（全栈模式）→ 在线词典兜底
- 🧩 **句型公式**：10 个分类 / 36 条句型 / 72 个例句
- ⭐ **生词本**、📝 **逐句笔记**：未登录存 localStorage；登录后本地优先 + 后台同步
- 👤 **账号**：注册 / 登录 / 登出 / 恢复登录态；scrypt 密码哈希 + 不透明会话令牌
- 🔄 **跨设备同步**：登录后与服务端双向合并（新设备能把数据拉回来）
- 🧠 **SM-2 复习**：复习队列、4 档评分、复习统计；答错的词本轮末尾再练一次
- 🌐 **中英界面切换**、⚙️ 语速/中文显示开关、🌗 深色模式、移动端自适应

### 未实现 / 待办

- ⏳ **学习进度 UI**：后端已有 `GET/POST /api/v1/progress`，前端界面尚未接入
- ⏳ **偏好 UI**：后端已有 `GET/PUT /api/v1/prefs`，前端尚未接入
- ⏳ **学习统计页**：后端有复习统计接口，前端没有独立统计页面
- ⏳ **CORS**：后端目前**没有**开启跨域；前端与后端需同源（或由反向代理转发）
- ⏳ **找回密码 / 邮箱验证 / 刷新令牌**：未做
- ⏳ **在线词典 / 例句的服务端代理与缓存**：仍由浏览器直连第三方
- ⏳ **内容后台**：新增内容仍靠编辑 `data/*.js` + 跑导入脚本

---

## 目录结构

```
english-project/
├── index.html              # 前端入口（hash 路由 SPA）
├── css/style.css           # 全部样式
├── js/
│   ├── api.js              # 后端接口客户端（内容/词典/账号/同步/复习）
│   ├── auth.js             # 登录状态、令牌存储、登录后数据同步
│   ├── review.js           # SM-2 复习界面与状态机
│   ├── i18n.js             # 中英双语文案
│   ├── speech.js           # 朗读封装（Web Speech API）
│   ├── dict.js             # 点词查询（本地词库 / 服务端词典 / 在线兜底）
│   ├── wordbook.js         # 生词本（本地缓存 + 登录后同步）
│   ├── notes.js            # 逐句笔记（本地缓存 + 登录后同步）
│   └── app.js              # 路由、渲染、交互、账号区接线
├── data/                   # 内容种子 + 静态降级数据（前端直接 <script> 加载）
│   ├── scenes-index.js     # 分类与场景清单
│   ├── patterns.js         # 句型公式
│   ├── glossary.js         # 精修词库（24 词，含常用搭配）
│   ├── common-words.js     # 基础词库（279 词，简明中文）
│   └── scenes/             # 每个场景一个文件（_TEMPLATE.js 为模板）
├── tools/
│   ├── check-content.mjs   # 内容自检（场景字段/清单一致性）
│   └── build-dict.mjs      # 可选：从 ECDICT 重新生成 server/seed/dict-core.js
├── server/                 # 后端（详见 server/README.md）
│   ├── src/                # TypeScript 源码（app / db / lib / middleware / repositories / routes / scripts）
│   ├── src/migrations/     # SQL 迁移 001~004
│   ├── seed/dict-core.js   # 词典种子（前端不再加载它）
│   ├── data/app.db         # 运行时 SQLite 数据库（git 忽略）
│   └── scripts/            # 构建辅助脚本（复制迁移到 dist）
├── SKILL.md                # 内容维护说明（补内容前必读）
├── DEPLOY.md               # 部署（纯静态 + 后端）
├── README.md
└── server/README.md
```

---

## 数据从哪来（重要）

1. **`data/*.js`**：既是内容种子，也是**纯静态模式的降级数据**。改了场景/句型/词库后：
   - 纯静态模式：刷新页面即可生效；
   - 全栈模式：**必须执行 `cd server && npm run import`**，否则接口返回的仍是旧内容。
   - 改完建议先跑 `node tools/check-content.mjs` 自检。
2. **`server/seed/dict-core.js`**：词典种子（15000 词条 + 17098 变形），由 `tools/build-dict.mjs` 从 ECDICT 生成。
   它不再被前端加载，只通过 `cd server && npm run import:dict` 导入数据库。
3. **SQLite 数据库**：全栈模式运行时的唯一真相源（内容、词典、账号、用户数据、复习记录）。
   `data/*.js` 只是种子；接口不会去读它们。

---

## 测试与质量检查

```bash
cd server
npm test            # 52 条测试（内容/词典/安全/账号/用户数据/复习算法/复习接口）
npm run typecheck   # TypeScript 严格模式编译检查
npm run lint        # ESLint
npm run format:check # Prettier 格式检查
```

---

## 已知限制

- **纯静态模式的精学单词只有本地 166 个候选词**（`glossary` 24 + `common-words` 279 经过滤后去重 166）。
  想用完整 15000 词请启动后端。
- 后端**未实现 CORS**：前端与后端必须同源，或由反向代理把 `/api` 转发到后端。
- 登录失败限流是**进程内存**实现：多实例部署时各自计数，重启清零。
- `node:sqlite` 是 Node 的实验性内置模块，启动时会打印一条 `ExperimentalWarning`，属正常现象。
- 数据库是 SQLite；迁到 Postgres 需要改 `server/src/repositories/`（以及迁移/导入脚本里的 SQL），见 `DEPLOY.md`。
- 内容与词典目前只能在本地用脚本导入；没有在线内容后台。
