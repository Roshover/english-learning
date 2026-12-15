# 实战英语 · Real-Talk English

在真实场景里练英语：每个场景先过专业词汇，再逐句对话；**点句子或单词即可朗读**。
前端是零构建的静态 SPA（`index.html` + `js/` + `css/`），由后端同源托管；
后端是 Node.js + Express + SQLite，提供内容、词典、账号、跨设备同步与 SM-2 复习。

> 只想看后端怎么跑、接口有哪些？见 [server/README.md](server/README.md)。
> 想部署？见 [DEPLOY.md](DEPLOY.md)。想补学习内容？见 [SKILL.md](SKILL.md) / [content/README.md](content/README.md)。

---

## 运行方式（API-only，没有离线模式）

本项目现在**只有一种运行方式**：启动后端，访问 **http://localhost:3000**。

- 课程内容（分类 / 场景 / 句型 / 词库）只存在 `content/*.json` 里，由后端启动时**自动校验并导入** SQLite；
- 前端启动后只通过 `/api/v1` 接口取内容，**没有静态降级**，也没有 `data/*.js` 兼容文件；
- 因此双击 `index.html`（`file://`）不可用：页面会显示错误提示，要求改用 `http://localhost:3000`；
- 后端与前端同源托管，**目前不开启 CORS**（没有跨域部署方案）。

---

## 快速开始（全新环境）

需要 **Node.js >= 22**（用到内置 `node:sqlite`，无需任何第三方数据库驱动）。

```bash
cd server
npm install
npm run import:dict   # 把 server/seed/dict-core.js 的词典导入数据库（15000 词；只需做一次）
npm run dev           # 开发模式（tsx watch），监听 http://localhost:3000
```

然后浏览器打开 **http://localhost:3000**。

几点说明（均已实测）：

- 启动时会自动建表（迁移 001~005），并读取 `content/` 校验内容：
  - 首次启动 / 内容有变化：自动导入内容表，日志打印 `[content] 已导入内容（hash ...）`；
  - 内容 hash 没变：跳过导入，日志打印 `[content] 内容未变化，跳过导入（hash ...）`；
  - 内容校验失败：打印全部错误并以退出码 1 退出，**不启动监听**，数据库里的内容与用户数据保持不动。
- **词典仍需单独导入**：`content/` 只管课程内容；`server/seed/dict-core.js` 用 `npm run import:dict` 导入（幂等）。
- 想跑编译后的版本：`npm run build && npm start`（改动 `content/` 后需重启服务才会重新导入）。
- 数据库文件默认在 `server/data/app.db`（已被 `.gitignore` 忽略）；删掉后重启即可自动重建内容，词典再跑一次 `npm run import:dict`。
- 前端界面与错误提示均为中英双语；朗读建议用 Chrome / Edge / Safari。
- **本地 Kokoro 语音（可选）**：`npm install` 会装上 `kokoro-js` / `@huggingface/transformers`，但模型文件（q8，约 92MB）**不在仓库里**；
  默认语音/本地/在线朗读不依赖它。要启用 Kokoro 声音，把 `kokoro-v1.0-en/` 放到 `server/models/`（或设置 `KOKORO_MODEL_DIR`），
  再 `cd server && npm run tts:warm` 预热对话台词（详见 [server/README.md](server/README.md)）。

---

## 功能列表

### 已实现

- 📂 **分类场景**：3 个分类（出国旅游 / IT·职场 / 日常生活）、2 个示例场景，可由 `content/` 数据驱动扩展
- 📘 **词汇预习**：音标、词性、双语释义、例句
- 💬 **情景对话**：中英对照、气泡式角色对话、分节标题
- 🔊 **点击朗读**：整句 / 单词 / 逐句连读（浏览器原生 Web Speech API，无需 key）；在线整句走百度、单词可走有道（`<audio>` 播放）
- 🎧 **本地 Kokoro 语音（可选）**：`kokoro-js@1.2.1` + `@huggingface/transformers@3.8.1` + 英文 q8 模型，纯本地 CPU 合成、运行时禁网、无需 key；提供 `af_heart`（女）、`am_michael`（男）、`am_puck`（男）三个声音，由后端 `GET /api/v1/tts` 输出 16-bit PCM WAV。模型不可用时自动回退本地语音，服务照常运行。部署与模型说明见 [server/README.md](server/README.md) / [DEPLOY.md](DEPLOY.md)。
- 🗣️ **对话按角色配音**：右侧（`guest` / `me` / `self`，学习者）与左侧（其他 `roleKey`）可在 ⚙️ 设置里各选一个男/女声；首次未配置时自动取本机两个不同性别的本地英文声（如 David / Zira）。对话行按钮、点击气泡、逐句播放、连读全部、笔记列表台词都按角色选声；单词、例句、句型仍用默认语音。角色选择保存在本机 `localStorage`（`rte_role_voice_right` / `rte_role_voice_left`），只有显式选择才写入；保存的声音在当前浏览器不可用时回退到同性别本地声，不会覆盖已保存值。
- 🎙️ **Kokoro 角色默认声**：未保存角色偏好且 Kokoro 可用时，对话右侧默认 `kokoro:af_heart`、左侧默认 `kokoro:am_michael`（另可选 `kokoro:am_puck` 作为左侧男声）；**默认全局语音 `rte_voice` 不会自动改成 Kokoro**，单词/例句/句型仍按用户已有选择（新用户为 `local`）。Kokoro 也出现在默认语音下拉里供自选。Kokoro 播放失败/超时时回退同性别本地声并提示，已保存选择不被覆盖。
- 🛡️ **百度 Referer 防盗链修复**：页面 `<head>` 使用 `<meta name="referrer" content="same-origin" />`，跨域音频请求（百度 / 有道）不再携带本站 Referer，百度整句正常返回 `audio/mpeg`，不再因此触发本地回退提示。
- 🃏 **点词看释义**：API 词库（场景词汇 / glossary / common）→ 服务端词典 → 在线词典兜底
- 🧩 **句型公式**：10 个分类 / 36 条句型 / 72 个例句
- ⭐ **生词本**、📝 **逐句笔记**：未登录存 localStorage；登录后本地优先 + 后台同步
- 👤 **账号**：注册 / 登录 / 登出 / 恢复登录态；scrypt 密码哈希 + 不透明会话令牌
- 🔄 **跨设备同步**：登录后与服务端双向合并（新设备能把数据拉回来）
- 🧠 **SM-2 复习**：复习队列、4 档评分、复习统计；答错的词本轮末尾再练一次
- 🌐 **中英界面切换**、⚙️ 默认语音 / 对话我方与对方声音 / 语速 / 口音全局设置、🌗 深色模式、移动端自适应

### 未实现 / 待办

- ⏳ **学习进度 UI**：后端已有 `GET/POST /api/v1/progress`，前端界面尚未接入
- ⏳ **偏好 UI**：后端已有 `GET/PUT /api/v1/prefs`，前端尚未接入
- ⏳ **学习统计页**：后端有复习统计接口，前端没有独立统计页面
- ⏳ **CORS**：后端目前**没有**开启跨域；前端与后端需同源（或由反向代理转发）
- ⏳ **找回密码 / 邮箱验证 / 刷新令牌**：未做
- ⏳ **在线词典 / 例句的服务端代理与缓存**：仍由浏览器直连第三方
- ⏳ **内容后台**：新增内容靠编辑 `content/*.json`（启动自动校验导入，不再需要手动跑 import）；可视化后台未做
- ⏳ **对话行稳定 ID / 笔记迁移**：暂未做，已发布场景不要重排 / 插入对话行（见下）

---

## 目录结构

```
english-project/
├── index.html              # 前端入口（hash 路由 SPA；只通过 API 加载内容）
├── css/style.css           # 全部样式
├── js/
│   ├── api.js              # 后端接口客户端（内容 / 词典 / 账号 / 同步 / 复习）
│   ├── auth.js             # 登录状态、令牌存储、登录后数据同步
│   ├── review.js           # SM-2 复习界面与状态机
│   ├── i18n.js             # 中英双语文案
│   ├── speech.js           # 朗读封装（Web Speech API）
│   ├── dict.js             # 点词查询（API 内存词库 / 服务端词典 / 在线兜底）
│   ├── wordbook.js         # 生词本（本地缓存 + 登录后同步）
│   ├── notes.js            # 逐句笔记（本地缓存 + 登录后同步）
│   └── app.js              # 路由、渲染、交互、账号区接线、内容加载 / 错误重试
├── content/                # 课程内容唯一来源（JSON）
│   ├── manifest.json       # { "schemaVersion": 1 }
│   ├── scenes-index.json   # 分类与场景清单
│   ├── scenes/             # 每个场景一个 JSON（_TEMPLATE.json 为模板）
│   ├── patterns.json       # 句型公式
│   ├── glossary.json       # 精修词库（24 词，含常用搭配）
│   ├── common-words.json   # 基础词库（279 词，简明中文）
│   └── README.md           # 内容编写说明
├── tools/
│   ├── check-content.mjs   # 内容自检（调用 server 同一套校验规则）
│   └── build-dict.mjs      # 可选：从 ECDICT 重新生成 server/seed/dict-core.js
├── server/                 # 后端（详见 server/README.md）
│   ├── src/                # TypeScript 源码（app / db / content / lib / middleware / repositories / routes / tts / scripts）
│   ├── src/migrations/     # SQL 迁移 001~005（005 = content_meta）
│   ├── src/tts/            # 本地 Kokoro TTS：懒加载引擎 / 队列 / 磁盘缓存 / WAV 编码
│   ├── seed/dict-core.js   # 词典种子（前端不加载，只通过 import:dict 导入）
│   ├── data/app.db         # 运行时 SQLite 数据库（git 忽略）
│   ├── data/tts-cache/     # TTS 磁盘缓存（git 忽略；npm run tts:warm 生成）
│   ├── models/             # 本地 Kokoro 模型与试点文件（git 忽略，不入库）
│   └── scripts/            # 构建辅助脚本（复制迁移到 dist）
├── SKILL.md                # 内容编写分步指南（补内容前必读）
├── DEPLOY.md               # 部署（路线仍待定）
├── README.md
└── server/README.md
```

---

## 内容从哪来（重要）

1. **`content/*.json`**：课程内容的唯一来源。改了场景 / 句型 / 词库后：
   - 只校验（不碰数据库）：`cd server && npm run check:content`，或在仓库根 `node tools/check-content.mjs`；
   - 生效：`npm run dev` 会自动重启并导入；`npm start` 模式下**重启服务**即可（hash 变化才会导入）；
   - 想强制重新导入：`cd server && npm run import`（幂等）。
   - 不需要再手动编辑 `data/*.js`（该目录已删除）。
2. **`server/seed/dict-core.js`**：词典种子（15000 词条 + 17098 变形），由 `tools/build-dict.mjs` 从 ECDICT 生成。
   只通过 `cd server && npm run import:dict` 导入数据库，不参与启动时的内容同步。
3. **SQLite 数据库**：运行时的数据存储（内容、词典、账号、用户数据、复习记录）。
   `content/*.json` 只是内容源；接口不会去读 JSON 文件。启动同步只动内容表，**绝不触碰用户数据表**。

### 加内容时的一条重要限制

笔记与学习进度按 `line_index`（`dialogue` 数组下标，包含 divider）存储。
**已发布场景暂时不要重排 / 插入对话行**，否则用户的笔记 / 进度会错位；需要扩写请追加到末尾或新建场景。详见 [content/README.md](content/README.md)。

---

## 测试与质量检查

```bash
cd server
npm test              # 72 条测试（内容 / 内容校验与启动同步 / 词典 / 安全 / 账号 / 用户数据 / 复习算法 / 复习接口 / TTS）
npm run typecheck     # TypeScript 严格模式编译检查
npm run lint          # ESLint
npm run format:check  # Prettier 格式检查
npm run check:content # 内容校验（不碰数据库）
npm run build         # 编译到 dist/ 并复制迁移
```

---

## 已知限制

- **没有离线 / 纯静态模式**：必须启动后端并通过 `http://localhost:3000` 访问。
- 后端**未实现 CORS**：前端与后端必须同源，或由反向代理把 `/api` 转发到后端。
- 登录失败限流是**进程内存**实现：多实例部署时各自计数，重启清零。
- `node:sqlite` 是 Node 的实验性内置模块，启动时会打印一条 `ExperimentalWarning`，属正常现象。
- 数据库是 SQLite；迁到 Postgres 需要改 `server/src/repositories/`（以及迁移 / 导入脚本里的 SQL），见 `DEPLOY.md`。
- 内容与词典目前只能在本地用 JSON / 脚本导入；没有在线内容后台。
- 百度 / 有道是第三方免费接口，没有 SLA；页面级 Referrer 策略只解决当前 Referer 防盗链，第三方再改限制仍可能失效（失败时会自动回退本地语音并提示）。
- 对话角色声音列「本机具体本地英文声 / Edge 云端男、女声 / 可用的 Kokoro 声音」，依赖本机语音清单（和按常见语音名的性别启发式）以及 Kokoro 服务是否可用；判不出性别的语音不会出现在角色下拉里。换设备 / 浏览器后不可用的已保存选择会回退到同性别本地声，但不会覆盖保存值。
- **Kokoro 本地语音**：模型文件不入库、需单独提供；CPU 推理较慢（本机 q8 一条 3 秒台词约 1.8–2.2 秒，长句更久，首次还需约 1 秒加载模型），因此后端单并发 + 最多 16 条排队（超出 503），并建议用 `npm run tts:warm` 预热；单次文本上限 400 字符；超长或服务/模型不可用时前端回退同性别本地声。模型支持英文声音（当前白名单 3 个）。
