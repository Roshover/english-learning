# 后端（server/）

实战英语的后端服务：Node.js 22 + Express 4 + TypeScript（strict）+ SQLite（内置 `node:sqlite`）。
提供内容接口、词典查询、账号、用户数据同步、SM-2 复习调度与学习进度，
以及本地 Kokoro TTS（`/api/v1/tts`，可选；模型文件不入库）。

前端是零构建的静态 SPA；启动后端后由它顺便托管前端静态文件，所以全栈模式直接访问
`http://localhost:3000` 即可（见根目录 [README.md](../README.md)）。

---

## 技术栈与设计取舍

| 选择                               | 为什么                                                                                                                                               |
| ---------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| **`node:sqlite`（Node 22 内置）**  | 不引入 `better-sqlite3` 这类需要 C++ 编译的原生依赖；零安装、纯内置，适合本项目的体量。                                                              |
| **`crypto.scryptSync` 做密码哈希** | 不引入 `bcrypt`（原生模块，本机没有 C++ 工具链）；scrypt 是 Node 内置、被广泛认可的口令派生函数。                                                    |
| **不透明随机令牌 + 数据库会话**    | 不引入 `jsonwebtoken`，也不手写 JWT 签名；令牌可随时吊销，数据库只存 `sha256(token)` 的 hex，泄露也无法直接冒用。                                    |
| **Express 4 + TypeScript strict**  | 依赖少、模型简单；strict + ESLint/Prettier 保证质量。                                                                                                |
| **统一 JSON 信封**                 | 成功 `{"ok":true,"data":...}`、失败 `{"ok":false,"error":{"code":"...","message":"..."}}`，客户端只处理一种结构。                                    |
| **本地 Kokoro TTS（q8 / CPU）**    | `kokoro-js@1.2.1` + `@huggingface/transformers@3.8.1` 精确版本；模型本地加载、运行时禁网，浏览器只收 16-bit PCM WAV，无需任何云端 key 或第三方 TTS。 |

---

## 目录结构

```
server/
├── src/
│   ├── app.ts              # createApp(db)：中间件顺序、路由挂载、静态托管、404/错误处理
│   ├── index.ts            # 进程入口：打开数据库 → 校验/同步内容 → 监听端口 → 优雅关闭
│   ├── db.ts               # 打开 SQLite、PRAGMA(WAL/外键)、按 user_version 执行迁移
│   ├── env.ts              # 读取 .env 与环境变量（PORT / DB_PATH / JWT_SECRET / KOKORO_MODEL_DIR / TTS_CACHE_DIR）
│   ├── content/
│   │   └── loader.ts       # 读取 content/*.json、全量校验、内容 hash（唯一校验规则）
│   ├── lib/                # 纯工具与业务算法（无 SQL）
│   │   ├── password.ts     # scrypt 哈希 / 校验（timingSafeEqual）
│   │   ├── token.ts        # 随机令牌生成、sha256、定长比较、30 天有效期
│   │   ├── srs.ts          # SM-2 算法（纯函数，可单测）
│   │   ├── validation.ts   # email/密码/字符串/时间戳等参数校验
│   │   ├── rateLimit.ts    # 登录失败限流（内存计数，15 分钟 / 5 次）
│   │   └── response.ts     # sendOk / sendCreated / sendError
│   ├── middleware/
│   │   └── auth.ts         # Bearer 令牌校验中间件 + getAuth(res)
│   ├── repositories/       # 所有常规 SQL 集中在这里（按领域拆文件）
│   │   ├── contentRepo.ts      # 分类 / 场景 / 句型 / 词库 / lexicon / content_meta
│   │   ├── dictionaryRepo.ts   # 词典词条、变形还原、随机词
│   │   ├── userRepo.ts         # users / sessions
│   │   ├── userDataRepo.ts     # 生词本 / 笔记 / 偏好
│   │   └── reviewRepo.ts       # 复习调度 / 复习日志 / 学习进度
│   ├── routes/             # 路由：只做参数校验 + 调仓库 + 包响应
│   │   ├── content.ts  dictionary.ts  auth.ts  userData.ts  review.ts  tts.ts
│   ├── tts/                # 本地 Kokoro TTS（与路由分层，可注入 fake 引擎）
│   │   ├── voices.ts       # 声音白名单（af_heart / am_michael / am_puck）与长度等常量
│   │   ├── model.ts        # 模型必需文件检查（只 stat，不加载模型）
│   │   ├── engine.ts       # KokoroEngine：懒加载模型、强制离线、调用 generate
│   │   ├── service.ts      # 校验 → 模型可用性 → 缓存 → 去重/排队 → 引擎 → WAV → 写缓存
│   │   ├── queue.ts        # 单并发 + 有界排队（超出 503 TTS_BUSY）
│   │   ├── cache.ts        # 磁盘缓存（sha256 key、原子写入、损坏文件按未命中）
│   │   ├── wav.ts          # Float32 → 16-bit PCM 单声道 WAV 编码/校验
│   │   └── errors.ts       # TtsError（code/status）
│   ├── migrations/         # SQL 迁移（001~005，按 user_version 顺序执行）
│   └── scripts/            # 导入脚本（可被测试直接调用）
│       ├── import-content.ts   # content/*.json → SQLite（含 ensureContentFresh 启动同步）
│       ├── check-content.ts    # 只校验 content/，不碰数据库（npm run check:content）
│       ├── import-dict.ts      # seed/dict-core.js → SQLite
│       └── warm-tts.ts         # 预热对话台词的 3 个 Kokoro 声音（npm run tts:warm，不碰数据库）
├── scripts/copy-migrations.mjs  # 构建时把 src/migrations/*.sql 复制到 dist/
├── seed/dict-core.js       # 词典种子（15000 词条 / 17098 变形，前端不再加载）
├── data/app.db             # 运行时数据库（git 忽略，首次启动自动创建）
├── data/tts-cache/         # TTS 磁盘缓存（git 忽略，运行时生成）
├── models/                 # 本地 Kokoro 模型与试点运行时（git 忽略，不入库；部署时单独提供）
├── .env.example            # 环境变量示例
├── eslint.config.mjs  .prettierrc.json  .prettierignore  .gitattributes
├── package.json  tsconfig.json  package-lock.json
└── README.md
```

> 说明：常规业务 SQL 都在 `repositories/`；此外 `db.ts` 里有 PRAGMA / `user_version` 相关语句，
> `scripts/import-*.ts` 里有批量写入与清表的 SQL（导入脚本不属于请求链路）。
> 课程内容源在仓库根的 `content/`（不属于 `server/`，但后端启动时会读取它；见 [content/README.md](../content/README.md)）。

---

## 数据库迁移（5 个版本）

| 迁移                   | 建了什么                                                                                                                                                                        |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `001_init.sql`         | 内容表：`categories`、`scenes`、`scene_vocabulary`、`scene_dialogue`、`pattern_categories`、`patterns`、`pattern_examples`、`glossary`、`glossary_collocations`、`common_words` |
| `002_dictionary.sql`   | 词典表：`dict_entries`（词条/音标/中文释义）、`dict_forms`（变形 → 原形）                                                                                                       |
| `003_users.sql`        | 账号表：`users`、`sessions`、`user_wordbook`、`user_notes`、`user_prefs`                                                                                                        |
| `004_review.sql`       | 复习表：`review_schedule`、`review_log`、`user_progress`                                                                                                                        |
| `005_content_meta.sql` | 内容元信息表：`content_meta`（当前内容 hash + 最近导入时间）                                                                                                                    |

迁移用 SQLite 的 `PRAGMA user_version` 记录版本，启动时按文件名顺序补齐未应用的迁移；
每个迁移在事务里执行，失败回滚。当前版本：`user_version = 5`。

---

## npm 脚本

| 脚本                    | 作用                                                                                                             |
| ----------------------- | ---------------------------------------------------------------------------------------------------------------- |
| `npm run dev`           | 开发模式：`tsx watch --include ../content src/index.ts`，改代码或 `content/` 自动重启（重启即自动校验/导入内容） |
| `npm run build`         | `tsc` 编译到 `dist/`，并把 `src/migrations/*.sql` 复制到 `dist/migrations/`                                      |
| `npm start`             | 运行编译产物：`node dist/index.js`                                                                               |
| `npm run typecheck`     | `tsc --noEmit`（严格模式类型检查）                                                                               |
| `npm run lint`          | ESLint（flat config，忽略 `dist/`、`node_modules/`、`seed/`、`models/`）                                         |
| `npm run format`        | Prettier 写入格式化                                                                                              |
| `npm run format:check`  | Prettier 只检查不修改                                                                                            |
| `npm test`              | 运行 10 个测试文件、共 72 条测试（node:test；TTS 用 fake 引擎，不加载真实模型）                                  |
| `npm run check:content` | 只校验 `content/*.json`（不连接数据库）；有错误退出码 1                                                          |
| `npm run import`        | 把 `content/*.json` 的内容强制导入数据库（幂等：先清内容表再全量写，并更新 content_meta）                        |
| `npm run import:dict`   | 把 `seed/dict-core.js` 的词典导入数据库（幂等）                                                                  |
| `npm run tts:warm`      | 读 `content/` 对话行，为 3 个 Kokoro 声音预热 `data/tts-cache/`（`-- --voices=af_heart` 可只选部分；不碰数据库） |

> 正常启动（`npm run dev` / `npm start`）会先执行 `ensureContentFresh`：完整校验 + 计算内容 hash；
> hash 与 `content_meta` 相同就跳过，不同 / 首次才在事务里重新导入内容表。
> 校验失败会打印全部错误并以退出码 1 退出，数据库的内容表与用户数据表都不改动。

---

## 环境变量

复制 `.env.example` 为 `.env`（可选；不建则用默认值）。

| 变量               | 默认值                  | 说明                                                                                        |
| ------------------ | ----------------------- | ------------------------------------------------------------------------------------------- |
| `PORT`             | `3000`                  | HTTP 监听端口；非 1~65535 的整数会直接报错退出                                              |
| `DB_PATH`          | `./data/app.db`         | SQLite 文件路径（相对**启动目录**，即 `server/`）；目录不存在会自动创建                     |
| `JWT_SECRET`       | 无                      | **当前版本未使用**：认证用不透明令牌 + 数据库会话，不签发 JWT；保留给将来扩展               |
| `KOKORO_MODEL_DIR` | `models/kokoro-v1.0-en` | 本地 Kokoro 模型目录；相对路径相对 **`server/`** 解析（与启动 cwd 无关），绝对路径原样使用  |
| `TTS_CACHE_DIR`    | `data/tts-cache`        | TTS 磁盘缓存目录；相对路径同样相对 **`server/`** 解析；部署时如需保留跨重启缓存请指向持久盘 |

---

## API 一览

- 前缀：除健康检查外都是 `/api/v1`。
- 成功统一 `{"ok":true,"data":...}`；失败 `{"ok":false,"error":{"code":"...","message":"..."}}`。
- **例外**：`GET /healthz` 直接返回 `{"ok":true}`（没有 `data` 包装）。
- **例外**：`GET /api/v1/tts` 成功（200）直接返回 `audio/wav` 二进制（音频无法再包 JSON）；失败仍返回统一 JSON 错误信封。
- `204` 响应没有响应体。
- “需登录”= 需要请求头 `Authorization: Bearer <token>`，缺失/失效返回 `401 UNAUTHORIZED`。

### 健康检查

| 方法 | 路径       | 登录 | 成功              |
| ---- | ---------- | ---- | ----------------- |
| GET  | `/healthz` | 否   | `200 {"ok":true}` |

### 内容（公开）

| 方法 | 路径                                       | 登录 | 成功                                                                    | 主要错误        |
| ---- | ------------------------------------------ | ---- | ----------------------------------------------------------------------- | --------------- |
| GET  | `/api/v1/categories`                       | 否   | 200，`data` 为分类数组（含 `sceneIds`、`sceneCount`）                   | —               |
| GET  | `/api/v1/scenes?category=<key>&q=<关键词>` | 否   | 200，场景摘要数组                                                       | —               |
| GET  | `/api/v1/scenes/bundle?ids=a,b,c`          | 否   | 200，完整场景数组（顺序按传入 ids，不存在的跳过）                       | —               |
| GET  | `/api/v1/scenes/:id`                       | 否   | 200，完整场景对象                                                       | 404 `NOT_FOUND` |
| GET  | `/api/v1/patterns`                         | 否   | 200，`{categories:[...]}`                                               | —               |
| GET  | `/api/v1/lexicon`                          | 否   | 200，`{glossary:{word:entry}, common:{word:meaningZh}}`（前端内存词库） | —               |
| GET  | `/api/v1/glossary/:word`                   | 否   | 200，词条（音标/词性/释义/搭配）                                        | 404 `NOT_FOUND` |

### 词典（公开）

| 方法 | 路径                                | 登录 | 成功                                                                           | 主要错误        |
| ---- | ----------------------------------- | ---- | ------------------------------------------------------------------------------ | --------------- |
| GET  | `/api/v1/dictionary/:word`          | 否   | 200，`{query,word,phonetic?,translationZh,matchedBy}`                          | 404 `NOT_FOUND` |
| GET  | `/api/v1/dictionary/random?count=4` | 否   | 200，随机词数组；`count` 只夹上限 20；缺省 / 非数字 / 0 / 负数一律回退默认值 4 | —               |

### 本地 TTS（公开，Kokoro）

| 方法 | 路径                                     | 登录 | 成功                                                                                                                                             | 主要错误                                                                        |
| ---- | ---------------------------------------- | ---- | ------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------- |
| GET  | `/api/v1/tts/voices`                     | 否   | 200，`data:{provider:'kokoro',available,model:'kokoro-v1.0-en',dtype:'q8',voices:[{id,name,gender,lang},...]}`；不加载模型                       | —                                                                               |
| GET  | `/api/v1/tts?voice=af_heart&text=Hello.` | 否   | 200，`Content-Type: audio/wav`（16-bit PCM 单声道 24kHz），带 `Content-Length`、`Cache-Control: public, max-age=86400`、`X-TTS-Cache: hit\|miss` | 400 `VALIDATION_ERROR`、503 `TTS_UNAVAILABLE`、503 `TTS_BUSY`、500 `TTS_FAILED` |

- 声音白名单只有 3 个：`af_heart`（女，Heart）、`am_michael`（男，Michael）、`am_puck`（男，Puck）；其它 voice 一律 400。
- `text` 会先 trim；空值 → 400；长度上限 400 字符（超限 → 400）；查询参数里的中文/空格/`&` 等按 URL 解码后处理。
- `/tts/voices` 的 `available` 只看模型必需文件是否存在（`config.json`、`tokenizer.json`、`tokenizer_config.json`、`onnx/model_quantized.onnx`），**不会为了回答它加载模型**；缺文件时 `available=false`，`voices` 仍列出 3 个声音，由前端按 `available` 处理。
- 不需要鉴权（与内容接口一致）；文本长度上限、声音白名单、单并发 + 有界排队就是防护。**上线公网前请评估是否需要在反向代理层再加限流。**

### 认证

| 方法 | 路径                    | 登录 | 请求体                          | 成功                   | 主要错误                                                                   |
| ---- | ----------------------- | ---- | ------------------------------- | ---------------------- | -------------------------------------------------------------------------- |
| POST | `/api/v1/auth/register` | 否   | `{email,password,displayName?}` | **201** `{user,token}` | 400 `VALIDATION_ERROR`、409 `EMAIL_TAKEN`                                  |
| POST | `/api/v1/auth/login`    | 否   | `{email,password}`              | 200 `{user,token}`     | 400 `VALIDATION_ERROR`、401 `INVALID_CREDENTIALS`、429 `TOO_MANY_REQUESTS` |
| POST | `/api/v1/auth/logout`   | 是   | —                               | **204**                | 401                                                                        |
| GET  | `/api/v1/auth/me`       | 是   | —                               | 200 `{user}`           | 401                                                                        |

- `user` 对外结构：`{id,email,displayName?,createdAt}`，永远不会返回密码哈希。
- 密码 8~200 字符；邮箱统一小写存储；同一 email 15 分钟内失败 5 次后登录返回 429。
- “密码错误”和“邮箱不存在”返回**完全相同**的 401 文案。

### 用户数据（全部需登录）

| 方法   | 路径                                | 请求体                                       | 成功                                                                        |
| ------ | ----------------------------------- | -------------------------------------------- | --------------------------------------------------------------------------- |
| GET    | `/api/v1/wordbook`                  | —                                            | 200，生词数组（按收藏时间倒序）                                             |
| POST   | `/api/v1/wordbook`                  | `{word,phonetic?,meaning?,sceneId?,source?}` | **201**，生词对象（同 `word` 不区分大小写 upsert）                          |
| DELETE | `/api/v1/wordbook/:word`            | —                                            | **204**（不存在也 204，幂等）                                               |
| GET    | `/api/v1/notes`                     | —                                            | 200，`[{sceneId,lineIndex,text,updatedAt}]`                                 |
| PUT    | `/api/v1/notes/:sceneId/:lineIndex` | `{text}`                                     | 200，笔记对象；`text` trim 后为空 → **204**（等价删除）                     |
| DELETE | `/api/v1/notes/:sceneId/:lineIndex` | —                                            | **204**                                                                     |
| GET    | `/api/v1/prefs`                     | —                                            | 200，`{lang?,ttsRate?,ttsVoice?,accent?,showTranslation?}`；无记录返回 `{}` |
| PUT    | `/api/v1/prefs`                     | 部分字段即可                                 | 200，更新后的完整偏好                                                       |
| POST   | `/api/v1/sync`                      | `{wordbook?,notes?,prefs?}`                  | 200，`{wordbook,notes,prefs,serverTime}`                                    |

- 参数不合法 → 400 `VALIDATION_ERROR`。
- 所有查询都带 `user_id`，A 用户无法读写 B 用户的数据。
- `POST /sync` 按时间戳做 last-write-wins 合并，返回合并后的完整状态。

### 复习（全部需登录）

| 方法 | 路径                            | 请求体                 | 成功                                                     | 主要错误                                |
| ---- | ------------------------------- | ---------------------- | -------------------------------------------------------- | --------------------------------------- |
| GET  | `/api/v1/review/queue?limit=20` | —                      | 200，到期复习数组；`limit` 夹取 1~100                    | 401                                     |
| POST | `/api/v1/review/:word/answer`   | `{rating}`（0~5 整数） | 200，`{word,rating,ease,intervalDays,reps,lapses,dueAt}` | 400 `VALIDATION_ERROR`、404 `NOT_FOUND` |
| GET  | `/api/v1/review/stats`          | —                      | 200，`{total,newWords,dueNow,learned,avgEase}`           | 401                                     |

- 队列只包含“生词本里仍存在、且已到期（或从未复习过）”的词；排序为**已到期的旧词按 due_at 升序在前，新词在后**。
- `rating < 3` 时按 SM-2 重置（`reps=0, intervalDays=1, lapses+1`），即 1 天后再到期。

### 学习进度（需登录）

| 方法 | 路径                              | 请求体                                                   | 成功          |
| ---- | --------------------------------- | -------------------------------------------------------- | ------------- |
| GET  | `/api/v1/progress`                | —                                                        | 200，进度数组 |
| POST | `/api/v1/progress/scene/:sceneId` | `{lastLineIndex?,linesPlayed?,secondsSpent?,completed?}` | 200，进度对象 |

- `lastLineIndex` / `linesPlayed` 只增不减；`secondsSpent` 累加；`completed` 一旦为 true 不再回退。

---

## 本地 Kokoro TTS（`/api/v1/tts`）

### 依赖与模型

- 运行时依赖（精确版本，已写入 `package.json` / `package-lock.json`）：
  `kokoro-js@1.2.1`、`@huggingface/transformers@3.8.1`（会带入 `onnxruntime-node`、`phonemizer` 等）。
- 模型目录默认 `server/models/kokoro-v1.0-en/`（**不入库**，`.gitignore` 忽略 `server/models/`），采用英文 **q8**：
  - 必需文件：`config.json`、`tokenizer.json`、`tokenizer_config.json`、`onnx/model_quantized.onnx`（约 92MB）；
  - `voices/*.bin` 是仓库完整留档；kokoro-js 运行时实际读取的是 npm 包 `kokoro-js/voices/` 下自带的声音文件，部署时不要漏装 npm 依赖；
  - 模型来源与校验详见试点报告 `server/models/_pilot/PILOT.md`（本地文件，不入库）。
- 可用 `KOKORO_MODEL_DIR` 覆盖模型目录、`TTS_CACHE_DIR` 覆盖缓存目录；相对路径相对 **`server/`** 解析，不依赖启动 cwd。

### 加载、离线与错误

- **懒加载**：启动、创建路由、`GET /api/v1/tts/voices` 都不加载模型；首次真正合成时才
  `KokoroTTS.from_pretrained(<模型目录名>, { dtype:'q8', device:'cpu' })`。
- **绝不联网**：加载前设置 `env.allowRemoteModels=false`、`env.allowLocalModels=true`、`env.localModelPath=<模型父目录>`、
  `env.useFSCache=false`、`env.useBrowserCache=false`；本地加载不需要 Hugging Face 缓存目录。
- 模型文件缺失：`/tts` 返回 503 `TTS_UNAVAILABLE`（即使磁盘上有旧缓存也不返回），服务本身照常运行；补齐文件后后续请求可重试。
- 模型加载失败：记录日志并返回 503 `TTS_UNAVAILABLE`，清空加载 Promise 允许下次重试；不会让进程崩溃。
- 合成失败：返回 500 `TTS_FAILED`，不写缓存；客户端只会看到安全文案，堆栈只进服务端日志。
- 错误码：`TTS_UNAVAILABLE`(503)、`TTS_BUSY`(503)、`TTS_FAILED`(500)、`VALIDATION_ERROR`(400)。

### 并发、队列与缓存

- CPU 推理很重：同一进程内 **单例引擎 + 串行队列**，同时只合成 1 条，另外最多排队 **16** 条；
  超出立即返回 503 `TTS_BUSY`（不积压）。相同 `voice+text` 的并发请求复用同一个 in-flight Promise，只合成一次。
- 队列只对「未命中缓存」的请求生效；命中缓存直接返回、不加载模型、不占队列。
- 磁盘缓存默认 `server/data/tts-cache/`（已 gitignore）：
  - key = `sha256(provider/model/dtype/voice/speed/format/text)`，文件为 `<key>.wav`；
  - 原子写入（同目录临时文件 + rename），跨重启复用；读取时校验 WAV 头，损坏/截断/格式不符按未命中重新生成并覆盖；
  - 缓存 key 不包含 `TTS_CACHE_DIR`，可整体迁移缓存目录；升级模型或改变 WAV 格式时请提高 `CACHE_KEY_VERSION`（`src/tts/cache.ts`）。
- 输出统一为 **16-bit PCM 单声道 WAV**（采样率沿用模型实际输出，Kokoro 为 24kHz），Chrome/Edge 均可直接 `<audio>` 播放；
  kokoro-js 原始的 32-bit float WAV 不直接对外。

### 预热

```bash
cd server
npm run tts:warm                              # 当前内容：47 条对话行 × 3 个声音 = 141 次请求
npm run tts:warm -- --voices=af_heart         # 只预热部分声音（逗号分隔）
```

- Windows PowerShell 5.1 下 `npm run ... -- --voices=...` 有时不会把 `--` 后的参数传给脚本
  （npm 会把它当配置），可改用 `npx tsx src/scripts/warm-tts.ts --voices=af_heart`，
  或先设置环境变量 `TTS_WARM_VOICES=af_heart` 再 `npm run tts:warm`。
- 预热复用内容加载器（只读 `content/`，不依赖、不修改数据库）与同一个 `TtsService`/缓存 key；缓存命中跳过。
- 本机 q8 实测一条 3 秒台词约 1.8–2.2 秒（长句会到 5–8 秒）；首次请求还含约 1 秒模型加载。
  47 条对话行 × 3 个声音全量预热实测 530.7 秒、生成 141 个 WAV（37.14 MiB）。预热后浏览器端几乎即时返回。
- 退出时打印每个声音的新合成/缓存命中/失败数与总耗时、缓存文件数与体积；有失败则退出码 1。

### 前端默认值（与后端约定）

- 对话默认角色声：未保存角色偏好且 Kokoro 可用时，右侧/我方（`guest`/`me`/`self`）= `kokoro:af_heart`，
  左侧/对方 = `kokoro:am_michael`；`am_puck` 作为左侧可选男声出现在下拉里。若 Kokoro 不可用，保持原有本地男女声逻辑。
- **默认全局语音 `rte_voice` 不会自动改为 Kokoro**：保持用户已有本地/在线/Edge 保存值（新用户仍是 `local`），Kokoro 只作为下拉可选项。
- 已保存的 `kokoro:...` 在服务不可用/未注册时回退到同性别本地声，不覆盖 localStorage；播放超时/HTTP 失败同样回退并提示（`fromId` 为 `kokoro:...`）。
- 单词、例句、句型、生词本仍按全局默认语音；对话行、连读、笔记台词按角色声音。

### 部署注意（路线仍待用户决定）

- 模型文件不在仓库里：部署时必须单独把 `kokoro-v1.0-en/` 放到 `server/models/`，或设置 `KOKORO_MODEL_DIR` 指向它（只需上述必需文件，约 92MB；`voices/` 可省略）。
- `npm install` 会安装 `onnxruntime-node` 等平台二进制，需在目标平台（Linux/Windows）执行，并保证 `server/node_modules` 可用。
- 运行时需要额外的内存与 CPU：q8 下本机实测 Node 常驻约数百 MB、合成时约用满多核；建议单实例部署，避免多个进程同时推理。
- 缓存目录可用 `TTS_CACHE_DIR` 指到持久盘以复用预热结果；不持久化只影响首次延迟，不影响正确性。
- 服务端不主动下载模型；如从外部获取模型，请自行校验文件完整性（试点报告里有 SHA256）。

---

## 错误码

| code                  | HTTP | 含义                                         |
| --------------------- | ---- | -------------------------------------------- |
| `VALIDATION_ERROR`    | 400  | 参数不合法（message 会指出哪个字段）         |
| `UNAUTHORIZED`        | 401  | 未登录 / 令牌无效 / 令牌过期                 |
| `INVALID_CREDENTIALS` | 401  | 邮箱或密码不正确（两种失败同一文案）         |
| `EMAIL_TAKEN`         | 409  | 邮箱已注册                                   |
| `NOT_FOUND`           | 404  | 资源不存在（场景 / 词条 / 生词）或路由不存在 |
| `TOO_MANY_REQUESTS`   | 429  | 登录失败次数过多                             |
| `INTERNAL`            | 500  | 服务器内部错误（不返回堆栈）                 |
| `TTS_UNAVAILABLE`     | 503  | 本地 TTS 模型缺失/加载失败（可稍后重试）     |
| `TTS_BUSY`            | 503  | 本地 TTS 排队已满，请稍后再试                |
| `TTS_FAILED`          | 500  | 本地 TTS 合成/编码失败（不返回堆栈）         |

---

## 用 curl 试接口

下面命令在 **Windows PowerShell** 下逐条实测通过。
PowerShell 会把 JSON 参数里的双引号剥掉（直接 `-d "{\"a\":1}"` 会变成非法 JSON → 接口返回 500），
所以示例统一用「把 JSON 写进文件，再用 `-d "@文件"`」的写法，最稳妥。

```powershell
# 0) 健康检查（注意：不在 /api/v1 下）
curl.exe -s http://localhost:3000/healthz
# {"ok":true}

# 1) 把请求体写进文件（邮箱、密码换成你自己的）
'{"email":"me@example.com","password":"my-password-1"}' | Set-Content -Path body.json -Encoding utf8

# 2) 注册（201，返回 user + token）
curl.exe -s -X POST http://localhost:3000/api/v1/auth/register -H "Content-Type: application/json" -d "@body.json"

# 3) 登录（200，返回新的 token）
curl.exe -s -X POST http://localhost:3000/api/v1/auth/login -H "Content-Type: application/json" -d "@body.json"

# 4) 查词典（200，含音标 / 中文释义 / 命中方式）
curl.exe -s http://localhost:3000/api/v1/dictionary/reservation

# 5) 收藏一个词（201；把 <你的 token> 换成上一步返回的 token）
'{"word":"reservation","meaning":"预订"}' | Set-Content -Path word.json -Encoding utf8
curl.exe -s -X POST http://localhost:3000/api/v1/wordbook -H "Content-Type: application/json" -H "Authorization: Bearer <你的 token>" -d "@word.json"

# 6) 查复习队列（200；新收藏的词 isNew=true）
curl.exe -s "http://localhost:3000/api/v1/review/queue?limit=5" -H "Authorization: Bearer <你的 token>"
```

- 上面 1~6 步都实测过（注册/登录/收藏/队列返回 200/201，词典返回 200）。
- 如果坚持不用文件，PowerShell 里也可以用反引号转义（可读性差，但可用）：
  ```powershell
  curl.exe -s -X POST http://localhost:3000/api/v1/auth/register -H "Content-Type: application/json" -d "{\`"email\`":\`"me@example.com\`",\`"password\`":\`"my-password-1\`"}"
  ```
- macOS / Linux 的 bash 下可用 `curl` 并把 JSON 用单引号包住；**本文档只在 Windows PowerShell 下实测**。

---

## 数据库在哪、怎么重置

- 默认位置：`server/data/app.db`（连同 `-wal` / `-shm` 文件），已被 `.gitignore` 忽略。
- 修改 `DB_PATH` 可以换路径（例如测试用临时库）。
- **重置**（会清空账号/生词/笔记/复习记录；重启后内容自动重建，词典需再导入一次）：

```powershell
# 先停掉服务
Remove-Item server\data\app.db, server\data\app.db-wal, server\data\app.db-shm -ErrorAction SilentlyContinue
cd server
npm run import:dict  # 会先自动建表（迁移 001~005）并导入词典
npm run dev          # 或 npm start：启动时自动导入 content/ 内容
```

> 用 `DB_PATH` 指向一个全新的空文件启动时，服务会自动建表并自动导入 `content/` 内容；
> 词典（`dict_entries` / `dict_forms`）不在启动同步范围内，仍要跑一次 `npm run import:dict` 才会有服务端词典。
> 启动日志会打印 `[content] 已导入内容（hash ...）`；内容无变化时后续启动打印 `[content] 内容未变化，跳过导入（hash ...）`。

---

## 安全说明

- **私有路径拦截**：静态托管只对外提供前端资源。`/server/**`、`/.git/**`、任何点文件、
  `*.db` 数据库文件、含反斜杠或 `..` 的路径一律返回 404 JSON（含 URL 编码与 Windows 反斜杠绕过）。
- **内容文件公开**：仓库根的 `content/`（JSON 源与 README）和 `index.html` / `js/` / `css/` 一样由静态托管公开；
  后端源码、`server/`、依赖与数据库仍被拦截。
- **密码**：scrypt（N=16384, r=8, p=1，16 字节随机盐，64 字节派生值），存储格式
  `scrypt$16384$8$1$<salt_base64>$<hash_base64>`；校验用 `timingSafeEqual`；库里没有明文。
- **会话**：32 字节随机令牌（base64url），数据库只存 `sha256(token)` 的 hex；30 天过期；
  校验时用定长比较；登出即删除会话（令牌立刻失效）。
- **越权防护**：所有用户数据查询都带 `user_id`；对不属于自己的词提交复习会 404。
- **限流**：同一 email 15 分钟内登录失败 5 次 → 429（进程内存实现）。
- **其它**：请求体上限 1mb；500 不返回堆栈；登录失败“密码错/邮箱不存在”文案一致，并做耗时对齐。

---

## 测试

```bash
cd server
npm test   # 72 条：内容 / 内容校验与启动同步 / 词典 / 安全路径 / 账号 / 用户数据 / SM-2 算法 / 复习接口 / TTS
```

测试全部使用内存数据库（`:memory:`）或临时库，不会动 `data/app.db`；TTS 测试用 fake 引擎 + 临时模型/缓存目录，
**不会加载真实模型**。

---

## 后端相关待办

- **CORS**：当前未开启。前端与后端同源时可正常工作；如果前端单独部署，需要加 CORS 白名单或反向代理。
- **Postgres**：目前是 SQLite；迁移需改 `src/repositories/`（以及迁移/导入脚本中的 SQL）。
- **内容后台**：尚未实现；目前新增 / 修改内容靠编辑 `content/*.json`（启动自动校验导入）。
- **学习进度 / 偏好的前端界面**：后端接口已就绪，前端尚未接入。
- **在线词典代理与缓存**：目前仍由浏览器直连第三方。
