# 项目进度与交接记录

> 最后更新：2026-12-15（Kokoro 本地 TTS 正式接入：后端 `/api/v1/tts` + 前端 `kokoro:*` 声音；已通过 lead 独立验收）
> 分支：`backend`　基于 `81c17f4` 之后；内容源改造、语音阶段 1、Kokoro 接入均已通过 lead 独立验收（2026-12-15；提交见 git log）
> 最近 tag：`stage-docs`
> 这份文件是给「下一次继续做」用的：现状、怎么验证、待办、以及必须由用户拍板的决策。

---

## Kokoro 本地 TTS 试点（2026-12-15，阶段 2 选型依据；已正式接入，见下一节）

- 模型与试点运行时在 `E:\english_project\server\models\`（E 盘、已加入 `.gitignore` 的 `server/models/`，不入库）。
  C 盘无模型/HuggingFace/npm 缓存写入。
- **英文主路线**：`kokoro-js@1.2.1` + `@huggingface/transformers@3.8.1` + `Kokoro-82M-v1.0-ONNX`
  完全离线跑通（`allowRemoteModels=false`，`fetch` 被阻断时 0 次尝试）。
  注册 28 个英文声音：15 女 / 13 男；样例用 `af_heart`（女）、`am_michael` / `am_puck` / `bm_george`（男）。
- **本机性能**（i5-12600KF 10C/16T，ORT 默认线程，3 进程 × 3 次中位数）：
  - fp32：模型+声音 337.9 MiB，模型 ready 922 ms，首次合成 384 ms，
    3 秒台词约 0.52–0.66 s（RTF 中位 0.185），OS 峰值约 962 MB；单词约 0.32 s。
  - q8：模型+声音 115.5 MiB，模型 ready 797 ms，首次合成 1012 ms，
    同句约 1.8–2.2 s（RTF 中位 0.615），OS 峰值约 409 MB。
  - **同机 fp32 比 q8 快约 3.3 倍**（lead 独立复核：fp32 句 626/674 ms、q8 句 1869/2067 ms，均断网、0 次 fetch）。
- **中文可选路线**：`@uzen/kokoro-js@1.2.4` + `Kokoro-82M-v1.1-zh-ONNX` fp32，
  103 个声音（55 中文女 + 45 中文男 + 3 英文女，**无英文男声**），RTF 约 0.17，OS 峰值约 1.17 GB。
  与英文路线的 transformers 版本不兼容，需独立依赖目录；仅按需接入。
- 试用样例：
  - `server\models\_pilot\audition.html`（14 个 WAV 的本地试听页，可在浏览器打开）
  - `server\models\pilot-samples-fp32\`（英文 fp32，优先听）
  - `server\models\pilot-samples\`（英文 q8 + 中文样例）
  - 14 个 WAV 均为 24 kHz/单声道/32-bit float，已通过头/时长/峰值/RMS 校验；
    三个 ONNX SHA256 与远端一致。
- 详细报告：`server\models\_pilot\PILOT.md`（本地文件，不入库）。
- 试点当时尚未接入应用；正式接入见下一节。
- 用户试听后已选定：**q8 + af_heart（女）/ am_michael（男）/ am_puck（男）**；fp32 与中文不接入。

---

## 最新（2026-12-15）：Kokoro 本地 TTS 正式接入（已通过 lead 独立验收）

用户已确认选型：英文 **q8**（`kokoro-js@1.2.1` + `@huggingface/transformers@3.8.1` + `Kokoro-82M-v1.0-ONNX` 的 `onnx/model_quantized.onnx`），设备 CPU；声音 `af_heart`（女）、`am_michael`（男）、`am_puck`（男）。用户不要 fp32 / 中文路线接入；试点文件未改未删。

### 实现

- 依赖：`server/package.json` 新增精确版本 `kokoro-js: 1.2.1`、`@huggingface/transformers: 3.8.1`；`server/package-lock.json` 更新。`npm install` 在 `server/` 下执行，cache/TMP 指向 `server/models/_pilot/{npm-cache,tmp}`（E 盘）；C 盘（`AppData\Local\npm-cache` 等）无新增写入。
- 后端新增：`server/src/tts/{voices,model,engine,service,queue,cache,wav,errors}.ts`、`server/src/routes/tts.ts`、`server/src/scripts/warm-tts.ts`；`app.ts` 注入 `TtsService`（构造不加载模型）；`env.ts` 增加 `KOKORO_MODEL_DIR` / `TTS_CACHE_DIR`（默认相对 `server/` 解析，与启动 cwd 无关）；`package.json` 加 `tts:warm`，`test` 加 `src/tts.test.ts`；`eslint.config.mjs` / `.prettierignore` 忽略本地 `models/`；根 `.gitignore` 增加 `server/data/tts-cache/`。
- 接口（`/api/v1`，公开）：
  - `GET /tts/voices` → `{ok:true,data:{provider:'kokoro',available,model:'kokoro-v1.0-en',dtype:'q8',voices:[{id,name,gender,lang}×3]}}`；不加载模型，`available` 只看必需文件是否存在。
  - `GET /tts?voice=&text=` → 200 原始 `audio/wav`（16-bit PCM 单声道 24kHz；`Content-Length`、`Cache-Control: public, max-age=86400`、`X-TTS-Cache: hit|miss`），失败 JSON 信封：400 `VALIDATION_ERROR`（voice 非白名单 / 缺 text / 空 / 超 400 字符）、503 `TTS_UNAVAILABLE`（模型缺失或加载失败）、503 `TTS_BUSY`（排队上限）、500 `TTS_FAILED`（合成失败）。
- 关键设计：懒加载（首次合成才 `KokoroTTS.from_pretrained`）；离线（`allowRemoteModels=false`、`localModelPath`、`useFSCache=false`、`useBrowserCache=false`）；模型缺失/加载失败不崩、允许后续重试；单实例串行队列（进行中 1 + 排队上限 16，超出 503），相同 key 并发复用 in-flight Promise；缓存命中不进队列、不加载模型；磁盘缓存 sha256 key（provider/model/dtype/voice/speed/format/text）、原子写入、损坏按未命中重建；输出 16-bit PCM WAV（不直接暴露 32-bit float）。
- 预热：`npm run tts:warm`（内容加载器读取 `content/`，不碰 DB）；全量实跑 **141 请求（47 行 × 3 声）全部新合成、0 失败、530.7 秒；缓存 141 个 WAV / 37.14 MiB**。缓存命中复跑 141 请求全命中、0 合成、0.0 秒；单声过滤（`af_heart` / `am_puck`）各 47 请求全命中。Windows PowerShell 5.1 下 npm 偶尔不转发 `--` 后的参数，脚本支持 `TTS_WARM_VOICES` / `npm_config_voices` 兜底（文档已写明）。测试后当前缓存 150 个 WAV / 41.43 MiB（含 E2E 验证文本与浏览器单词测试新增）；均为被 gitignore 的本地缓存，不入库。
- 前端：`js/api.js` 新增 `getTtsVoices()`；`js/app.js` 加载内容时并行请求 voices（失败静默兜底为不可用，不阻塞内容、不重复请求），成功后先 `Speech.registerServerVoices` 再 `router()`；`js/speech.js` 支持 `kind:'server'`、`kokoro:<voice>`，默认角色声优先 right=`kokoro:af_heart` / left=`kokoro:am_michael`（可选 `am_puck`），**默认全局 `rte_voice` 不自动改**（新用户仍 `local`），已保存 kokoro 偏好不可用时回退同性别本地声且不覆盖，服务端播放超时 30s、失败 `emitFallback`（fromId=`kokoro:…`，toId=实际本地声）、stop 后不补播、>400 字符直接本地、沿用 `<audio>` 与 `RTE_API_BASE`；保留所有既有 localStorage 键与本地 / Edge / 在线 / 百度 Referer 逻辑。
- 文档：`server/README.md`、根 `README.md`、`DEPLOY.md`、`server/.env.example` 更新；`content/`、`server/models/_pilot`、`bill_edit/`、真实 `server/data/app.db` 未动；未 commit/push/tag。

### 自测与验收证据（本机，2026-12-15）

- 质量门：`cd server && npm test` → **72/72 通过（新增 9 条 TTS 测试，fake 引擎，不加载真实模型）**；`npm run typecheck`、`npm run lint`、`npm run format:check`、`npm run build` 全部通过。
- 真实模型服务 E2E（`E:\rte-verify\tts-builder-e2e.mjs`，临时 DB 副本、临时端口、`node --import tts-block-network.mjs dist/index.js` 阻断 fetch）：**45/45 通过**；三声均返回 200 `audio/wav`（16-bit PCM 单声道 24kHz、非静音），二次请求 `X-TTS-Cache: hit` 且字节一致；0 次 BLOCKED fetch；`KOKORO_MODEL_DIR` 指向空目录时服务正常启动、`voices.available=false`、`/tts` 返回 503 `TTS_UNAVAILABLE`（即使该文本已有缓存）；503 响应不泄漏路径/堆栈。日志：`E:\rte-verify\tts-builder-e2e.log`。
- 真实 Chrome（headful，临时 profile、临时 DB、临时端口、预热缓存）：**42/42 通过**；新 profile：3 个 `kokoro:` 声音、right/left 默认 `af_heart` / `am_michael`、默认语音 `local`；设置面板可选三者并持久化 `am_puck`；I18N 中英标签切换；guest/staff 真实播放 `/api/v1/tts`（`af_heart` / `am_puck`，`X-TTS-Cache: hit`，无回退、无 console error）；默认 `local` 时单词走本地、默认选 Kokoro 时单词走 `/api/v1/tts`；连读 25 句全部按角色声音，热缓存下相邻句间隔 max 38ms / avg 24ms（整段音频 150.6s，服务器缓存命中 25/25、浏览器缓存 2 句）；CDP 阻断 TTS 请求：guest/staff 分别回退同性别本地男女声并提示（实测 72ms），fromId/toId 正确，stop 后不补播；voices 接口被阻断时内容仍加载、角色回退本地、已保存偏好不被覆盖、只请求一次、无未处理 rejection；首页 2 卡/4 tab、hotel 25/15/5、patterns 36/10、API-only 与词库、Referer meta 及有道/百度请求不带 Referer 均正常。日志：`E:\rte-verify\tts-builder-browser.log`。
- 其他脚本（仓库外 `E:\rte-verify\`，不入库）：`tts-speech-harness.mjs`（Node 下 speech.js 逻辑）21/21、`tts-voices-fail-debug.mjs`；浏览器测试未注册账号、未写真实 DB，临时 DB/profile 已清理。

### Lead 独立验收（2026-12-15，全部通过）

- **质量门复跑**：`cd server && npm test` **72/72**；`typecheck` / `lint` / `format:check` / `build` 全部 exit 0。
- **后端真实模型 E2E**（`E:\rte-verify\lead-tts-e2e.mjs`）：**21/21**。临时 DB 副本 + 临时缓存 + `fetch` 阻断预加载：
  - `/api/v1/tts/voices` 返回 available=true、q8、三个声音元数据（心/男/男）；不加载模型。
  - af_heart / am_michael / am_puck 真实合成均返回 200 `audio/wav`，16-bit PCM 单声道 24kHz、非静音；
    首次 `X-TTS-Cache: miss`、同文本二次 `hit` 且字节一致。
  - 缺 voice/非法 voice/缺 text/空 text/超 400 字符/重复参数均返回 400 JSON 信封；
    `KOKORO_MODEL_DIR` 指向空目录时服务仍正常启动，voices.available=false、`/tts` 返回 503 `TTS_UNAVAILABLE`（即使已有缓存），内容接口仍 200、不泄漏路径/堆栈；全程 0 次 fetch。
- **浏览器真实链路**（`E:\rte-verify\lead-tts-web.mjs`，有界面 Chrome，临时 profile/DB/缓存副本）：**21/21**。
  - 新 profile：3 个 `kokoro:` 声音及性别正确；默认角色 right=`kokoro:af_heart`、left=`kokoro:am_michael`；
    默认全局语音仍 `local`；角色下拉与默认语音下拉都能看到 Kokoro 三声。
  - guest/staff 台词真实点击后分别请求 `voice=af_heart` / `am_michael` 并实际播放、无回退；
    设置面板切换 `am_puck` 后刷新仍生效，staff 随后请求 `voice=am_puck`。
  - CDP 阻断 TTS 请求后，guest 回退到同性别本地女声（Zira 系），回退事件 `fromId=kokoro:af_heart`、`toId` 为实际本地声；
    首页 2 卡/4 tab、hotel 25/15/5、patterns 36/10 基线不变，无 JS 异常 / console.error。
- **API-only 回归**（`E:\rte-verify\lead-web-api-only.mjs`）：**24/24**。
- **预热缓存覆盖**（`E:\rte-verify\lead-check-tts-cache.mjs`）：47 条去重对话文本 × 3 声音 = **141 个缓存 key 全部存在**；
  当前缓存 150 个 WAV（含额外验证文本），全部为合法 16-bit PCM 单声道 24kHz，0 损坏。
- **真实库与磁盘**：`server/data/app.db` 仍为 `user_version=5`、`users=0`、内容未变（本阶段所有验证只用临时库副本）；
  C 盘无新增模型/HuggingFace/npm 缓存；模型/试点/缓存均在 `server/models/` 与 `server/data/tts-cache/`（均 gitignore）。
- 用户明确不需要中文；运行时只注册英文 q8 的 3 个声音，中文 v1.1-zh 与 fp32 仅作为本地试点文件保留，未被应用引用。

### 风险 / 未做

- q8 CPU 推理慢：一条 3 秒台词约 1.8–2.2 秒，长句 5–8 秒；首次还含约 1 秒模型加载。后端单实例串行队列，公网多人同时点读会排队（上限 16，超出 503；前端回退本地声并提示）。建议部署时单实例并预热。
- 模型文件（q8 约 92MB + 必需 config/tokenizer）不入库，部署需单独提供；`voices/*.bin` 可省略，但 `kokoro-js` npm 包必须完整安装；Linux 部署需在目标平台 `npm install` 以取得 `onnxruntime-node` 二进制。
- 只开放 3 个英文声音；中文路线暂不接入（用户已明确）。单次文本上限 400 字符；更长文本前端直接走本地，不做服务端切句。
- 缓存 key 版本需在模型 / 音频格式变化时手动递增（`src/tts/cache.ts` 的 `CACHE_KEY_VERSION`）。
- `/api/v1/tts` 无鉴权、无限流（仅白名单 + 长度 + 队列防护）；上线公网前建议在反向代理加限流；部署路线仍待用户决定。
- 默认全局语音没有自动改成 Kokoro（按用户要求）；若以后想改需另行确认。
- lead 已独立验收（见上）；本次提交见 git log（未建 tag）。之后可考虑模型分发 / 部署清单与多实例限流。

---

## 〇、2026-12-15 语音阶段 1：对话按角色配音 + 百度 Referer 修复

用户报告两个问题：① 对话需要一男一女两种声音，但全局只有单一 `state.voiceId`；② 经常提示「在线 · 百度（整句）」连不上，已临时改用「本地系统语音（自动）」。

### 根因

- **角色配音**：之前语音只有全局 `rte_voice`；对话行按钮、气泡、逐句、连读、笔记列表都调 `Speech.speak(text)`，没有 `roleKey` / 左右侧概念。
- **百度**：`<audio>` 从本站（如 `http://localhost:3000`）请求 `https://fanyi.baidu.com/gettts` 时会带 `Referer: http://localhost:3000/`，百度防盗链返回 **HTTP 200 但 `Content-Type: text/html`、长度 0**；不带 Referer（或带百度自家 Referer）时正常返回 `audio/mpeg`（lead 实测 8/8 次不带 Referer 成功）。`<audio>` 元素的 `referrerPolicy` 属性无效，必须用页面级策略。

### 改法

- `index.html`：`<head>` 增加 `<meta name="referrer" content="same-origin" />`（同源请求照常带 Referer，跨域音频不带；未改音频 URL、未加后端代理）；设置面板新增「对话 · 我方（右侧）」「对话 · 对方（左侧）」两个下拉 + 说明，沿用 `ctrl-select` / `settings-hint`；仅在 `css/style.css` 给 `.settings-card` 加了 `max-height` + `overflow-y: auto` 让新增内容在小屏可滚动，其它无新增 CSS。
- `js/speech.js`
  - 保留 5 个选项 id 与原有 `available` 规则；`getVoiceOptions()` 新增 `gender` / `kind`，并把本机具体的本地英文声音列成 `local:<voice.name>`（如 Microsoft David / Mark 男、Microsoft Zira 女）。
  - 性别按常见语音名启发式判断，判不出为 `unknown`，不乱猜；Edge 女 / 男声固定为已知性别。`local` 自动的 gender 跟随当前自动选中的本地声。
  - 新增 `roleSide(roleKey)`、`getDialogueVoice(side)`（运行时生效值）、`getDialogueVoicePreference(side)`（localStorage 保存值）、`setDialogueVoice(side, id)`、`getRoleVoiceOptions()`、`getVoiceLabel(id)`。
  - `speak(text, onEnd, options)`：options 可传 `{ roleKey }` / `{ side }` / `{ voiceId }`；兼容 `speak(text, options)`。`speakSequence` 支持对象项 `{ text, roleKey | side | voiceId }`，旧字符串数组按默认语音。
  - 无角色配置时动态解析：右侧跟随默认语音对应的本地声（默认语音为 `local` 自动时取本机自动挑的声），左侧取相反性别本地声；不同性别可得时保证两路不同声，取不到时回退另一条 / 同一条本地声；**不写 localStorage**。
  - 已保存但不可用的声音：运行时回退到同性别本地声（性别判断不了则回退该侧默认本地声），**不覆盖 localStorage**；`local:<name>` 在 voices 尚未加载 / 当前不存在时也保留，旧值（Web Speech 名称）仍映射为 `local`。
  - 云端失败回退改为同性别本地声；`startUtterance` 增加 `requestedId`，回退提示的 `fromId` 取本次实际请求的声音（角色路径不再看全局 `state.voiceId`）。保留既有不变量：本地语音不武装看门狗、云端冷启动 6s / 预热后 2.5s、`stop()` 后不补播、显式重新选择清会话内失败记录。
  - `getRoleVoiceOptions()` 只列 `available && gender ∈ {male,female} && kind ∈ {local,edge}`，排除 `local` 自动与在线项。
- `js/app.js`：场景页句子 🔊、点击气泡、playLine / playCurrent、playAll → `speakSequence`、复习中心笔记列表台词按钮全部按 `roleKey` 传 options；单词 / 词汇 / 例句 / 句型 / 生词本保持默认语音。`renderSettings()` 重写：默认语音下拉保留已保存但当前不可用的项（不再静默改回 `local`）并加说明；渲染两个角色下拉、禁用态与“已保存不可用 → 当前实际生效值”提示；补齐 change 监听、`onVoicesReady` / I18N 重渲染。
- `js/i18n.js`：补中英文文案（角色标签、按角色切换说明、不可用 / 加载 / 回退提示）。
- `README.md`：更新功能与已知限制。

### 自测结果（2026-12-15）

- `cd server && npm test`：**63/63** 通过；`npm run typecheck` / `npm run lint` / `npm run format:check` 全部 exit 0（后端未改、未新增依赖）。
- 有界面浏览器真实验证（临时库副本 + 临时 profile + 临时端口；跑完清理，未写真实库）：
  - Chrome（`E:\rte-verify\builder-stage1-chrome.mjs`）：**55/55**。覆盖真实 voices 的 David / Mark / Zira 性别、默认双声、设置持久化、I18N、按角色选声（捕获 `SpeechSynthesisUtterance.voice.name`）、默认语音不受影响、已保存不可用回退、移动端 390×620 设置面板可滚动、无控制台异常。
  - Chrome 真实 `<audio>`：百度整句请求 **无 Referer**（CDP 中 `Referer: ""`）、响应 200 `audio/mpeg`、真实播放到 `ended`、无回退提示；有道单词同样无 Referer、`audio/mpeg`、播放 `ended`。
  - Edge（`E:\rte-verify\builder-stage1-edge.mjs`）：**17/17**。edge-female 角色声静默 → 约 6s 看门狗后回退同性别本地女声并 start/end；全局默认故意设为 `edge-male` 时提示 `fromId` 仍是 `edge-female`（设置面板提示同样显示女声）；`stop()` 后不补播；显式重选清失败记录；edge-male 立即 error 时回退本地男声且 `fromId=edge-male`。
  - Chrome 验收要点：首次无配置默认右侧 David（男）/ 左侧 Zira（女）且不写 localStorage；默认语音切到 baidu / youdao / Zira / edge-female 后默认仍可解析；设置面板两个角色下拉 + 说明，改选后 localStorage 持久化、刷新仍生效、切中英文不丢选项；hotel-check-in 的 guest 行（Mark）与 staff 行（Zira）在句子按钮 / 气泡 / playLine / 连读全部（25 句逐句按 roleKey）/ 笔记列表台词均按角色选声；词汇 🔊 与句型例句仍用默认语音 David；hotel 25 行 / 15 词 / 5 分节、patterns 36 / 10、首页 2 卡 4 tab 基线通过。
- 真实库 `server/data/app.db` 本次未被写入；临时库 / profile / 端口进程已清理。
- 备注：自测时读取真实库已是 `user_version = 5`（且存在 `-wal`），与交接写的 4 不一致；本阶段没跑迁移、没写真实库。

### Lead 独立验收（2026-12-15，全部通过）

- **质量门复跑**：`cd server && npm test` **63/63**；`typecheck` / `lint` / `format:check` 全部 exit 0。
- **Chrome 有界面真实语音**（`E:\rte-verify\lead-stage1-chrome.mjs`）：**33/33**。
  - 真实 voices 列出 Microsoft David / Mark（男）、Microsoft Zira（女）；首次无配置时右侧/左侧默认解析为两个不同性别的本地具体声，且不写 localStorage。
  - 设置面板有默认语音 + 我方/对方两个下拉；通过 UI 改选后 localStorage 持久化，重载仍生效。
  - guest 行 / staff 行在 `Speech.speak(..., { roleKey })`、场景页句子 🔊、点击气泡、连读全部（25 句）中分别使用我方/对方声音；默认 `speak`（单词/例句）仍用全局默认声。
  - 百度整句：页面带 `same-origin` 后，请求 **无 Referer**、响应 `audio/mpeg`、真实播放到 `ended`、无本地回退；有道单词同样正常。
  - 基线：首页 2 卡 / 4 tab、hotel 25 行 / 15 词 / 5 分节、patterns 36 / 10；无 JS 异常 / console.error。
- **Edge 有界面真实云端语音回退**（`E:\rte-verify\lead-stage1-edge.mjs`）：**10/10**。
  - 云端角色声 `edge-female` 失败 → 回退同性别本地女声；全局默认故意设为 `edge-male` 时，回退提示的 `fromId` 仍是 `edge-female`。
  - 会话内失败后该侧走本地回退且不覆盖保存值；显式重新选择会清除失败记录；`stop()` 后等 6.5 秒无看门狗补播 / 回退提示。
- **API-only 回归**（`E:\rte-verify\lead-web-api-only.mjs`）：**24/24**（无 `/data/` 请求、内容接口 200、错误/重试、file:// 提示、词库与页面基线）。
- **真实库状态确认**：`server/data/app.db` 已是 `user_version = 5`，`content_meta` 记录 hash `6869aa22…`、`imported_at = 2026-12-15T13:38:26Z`（本地 21:38），`users = 0`、场景 2、词典 15000。这是用户本地启动服务时触发的正常迁移/导入，不是本阶段测试污染；本阶段所有验证都只使用库副本。

### 遗留 / 风险 / 阶段 2

- **阶段 2 已完成**：Kokoro 试点与正式接入（见文首）；本阶段（语音阶段 1）当时未引入模型。
- 角色声音依赖本机语音清单与名称启发式；Windows Chrome / Edge 已实测，其他平台 / 浏览器可能只有一种性别或语音名不在启发式表内（会回退或不进入角色下拉）。
- 角色下拉按设计不提供 `local` 自动、有道、百度（性别未知或非 Web Speech）；只可选具体本地男 / 女声或 Edge 云端男 / 女声。
- 云端角色失败后本次会话内该侧直接走本地回退（沿用原 failedVoices 语义）；要再次尝试云端需在设置里重新选择该声音，已保存值不会被覆盖。
- 百度 / 有道仍是非官方免费接口；本次只解决 Referer 防盗链，没有后端代理 / SLA。

---

## 〇·一、2026-12-15 上一轮改动：JSON 单一内容源 + 启动自动导入 + API-only

用户已拍板并确认的目标（**取代之前所有“静态回退 / 内容真相源 A/B/C 待定”的说法**）：

- **课程内容唯一来源 = `content/*.json`**：`data/*.js` 已整体删除；不再维护任何前端静态数据兼容文件。
- **放弃离线回退**：没有 `file://` 模式、没有 GitHub Pages 纯静态模式；前端**只通过后端 API** 取内容。
  仍由 Node 后端同源托管前端，**本次不加 CORS**。
- **服务启动自动校验导入**：`openDb()` 之后、`createApp()` / `listen` 之前执行 `ensureContentFresh(db)`：
  加载并完整校验 `content/` → 计算内容 hash → 与 `content_meta` 比较；相同跳过、不同 / 首次才在事务里重新导入。
  校验失败打印全部错误（文件 + 字段路径 + 中文原因）、退出码 1、不监听、数据库内容与用户数据不变。
- **内容 hash**：对真正参与加载的文件（manifest、scenes-index、清单引用的场景、patterns、glossary、common-words）
  按相对路径排序后对「路径 + 原始字节」做 sha256；README / `_TEMPLATE.json` / 未登记文件不计入。
- **对话行稳定 ID 本次不做**：已发布场景不要重排 / 插入对话行（笔记 / 进度按 `line_index` 存储），文档已写明。
- **词典维持原样**：`server/seed/dict-core.js` + `npm run import:dict` 不在本次范围。

### 关键文件（本次）

| 文件 | 变化 |
| --- | --- |
| `content/**`（新建，替代 `data/`） | manifest / scenes-index / 2 个场景 / 模板 / patterns / glossary / common-words / README，全部 UTF-8 2 空格 JSON |
| `server/src/content/loader.ts`（新） | 读取 + 全量校验 + stats + hash；抛 `ContentValidationError` |
| `server/src/migrations/005_content_meta.sql`（新） | `content_meta(key, hash, imported_at)` |
| `server/src/scripts/import-content.ts` | 改用 loader；保留 `importContent(db, repoRoot?)` / `ImportStats`；新增 `ensureContentFresh` |
| `server/src/scripts/check-content.ts`（新） | `npm run check:content`，只校验不碰 DB |
| `tools/check-content.mjs` | 改为调用服务端同一套校验的薄包装（用 `node --import tsx`，Windows 可用） |
| `server/src/index.ts` | 启动时自动同步内容；校验失败退出码 1 |
| `server/src/repositories/contentRepo.ts` + `routes/content.ts` | 新增 `GET /api/v1/lexicon`、`getContentMeta/setContentMeta` |
| `js/app.js` / `js/api.js` / `js/dict.js` / `index.html` / `js/i18n.js` / `css/style.css` | API-only 加载、错误界面 + 重试、移除静态回退 / 本地随机词池 / `lastRandomSource` |
| `README.md` / `SKILL.md` / `server/README.md` / `DEPLOY.md` / `content/README.md` | 按新事实重写 / 更新 |
| 测试 | `content.test.ts` 改用 JSON 源并补 lexicon / 迁移 / 用户表；新增 `content-loader.test.ts`；安全测试公开路径改 `content/` |

### 内容计数与保真

转换后与 lead 提供的 `E:\rte-verify\content-baseline\baseline.json` 逐项深比对通过：

```
categories 3 / scenes 2 / scene_vocabulary 31
scene_dialogue 57（其中带英文台词的对话行 47，分节标题 10）
pattern_categories 10 / patterns 36 / pattern_examples 72
glossary 24 / glossary_collocations 65 / common_words 279
```

> 注：需求文字里写的「dialogue 行数 57（divider 不计）」与源数据实际不符 —— 实际 **57 是 dialogue 数组总长度（含 10 个 divider）**，
> 不含 divider 的英文对话行是 **47**（旧导入器 `ImportStats.dialogueLines` 也一直是 47，`scene_dialogue` 表 57 行）。
> 本次未修改内容来凑数字，验收时请按这个事实核对。

### 自测结果（2026-12-15）

- `cd server && npm test`：**63 条全部通过**（原 52 条 + 新增 11 条；测试全部用内存 / 临时库，未动 `server/data/app.db`）
- `npm run typecheck` / `npm run lint` / `npm run format:check` / `npm run build`：全部通过
- `cd server && npm run check:content`、仓库根 `node tools/check-content.mjs`：通过，列出 stats 与 hash（`6869aa22…`）
- 构建产物 E2E（仓库外临时 DB + 端口 3101）：
  - 首次启动：`[content] 已导入内容（hash 6869aa22e85a，3 个分类 / 2 个场景）`
  - 第二次启动：`[content] 内容未变化，跳过导入（hash 6869aa22e85a）`
  - `/healthz`、`/api/v1/categories`（3）、`/api/v1/scenes`（2）、`/api/v1/patterns`（10 类）、
    `/api/v1/lexicon`（glossary 24 / common 279）、`/api/v1/glossary/reservation` 全部 200 且 data 正确
- 真实 `server/data/app.db` 本次未被服务启动 / 测试写入（只做过只读检查），仍为 `user_version = 4`、内容未变；
  下次启动会按预期自动迁移到 005 并校验 / 导入内容（无需手动 `npm run import`）。

### Lead 独立验收（2026-12-15，全部通过）

- **内容保真**（`E:\rte-verify\verify-content-json.mjs`）：**12/12**。新 `content/*.json` 与转换前快照
  `E:\rte-verify\content-baseline\baseline.json` 逐项 `deepStrictEqual`；计数与基线一致
  （分类 3 / 场景 2 / 词汇 31 / 带台词对话行 47 / scene_dialogue 57 / 句型 36 / 例句 72 /
  glossary 24 / collocations 65 / common 279）；`data/` 已不存在。
- **质量门**（lead 独立重跑）：`npm test` **63/63**；`npm run typecheck` / `lint` / `format:check` /
  `build` 全部 exit 0；`node tools/check-content.mjs` 与 `npm run check:content` 通过。
- **后端 E2E**（`E:\rte-verify\lead-e2e-content.mjs`）：**26/26**。空库启动自动导入；二次启动 hash 相同跳过；
  修改临时 content 后重启重新导入且用户/生词本保留；非法内容退出码 1、不监听、数据库内容/meta 不变；
  恢复非法内容后 hash 相同再次跳过；真实库副本 v4 → v5 自动迁移并导入。API 的 categories / patterns /
  两个场景 / lexicon（glossary + common）与基线逐字段一致。
- **浏览器 API-only**（`E:\rte-verify\lead-web-api-only.mjs`，Chrome headless CDP）：**24/24**。
  首页 `RTE_MODE=api`、2 卡片 / 4 tab、无 `/data/` 请求、4 类内容接口全部 200、无 JS 异常；
  glossary/common 内存查词命中、服务端词典 `resilient` 命中、`randomWords(4)` 只走 API；
  场景页 hotel 25/15/5、it-dialpad 22/16/5，句型 36/10，精学单词 4 卡；
  CDP 阻断 `/api/v1/*` 后显示明确错误且 0 卡片，解除阻断点重试恢复；`file://` 显示错误并提示
  `http://localhost:3000`。
- **开发监听**（`E:\rte-verify\lead-dev-watch.mjs`）：临时仓库中 `tsx watch --include ../content`
  在 JSON 改动后日志出现 `Restarting...` 并重新导入，通过。
- 验收后真实 `server/data/app.db` 仍为 `user_version = 4`、无 `content_meta`、`users = 0`、内容未变。

### 本次之后仍需注意 / 未做

- 内容后台仍未做，但**新增内容不再需要手动 import**：编辑 `content/*.json` 后重启（dev 自动重启）即可。
- 对话行稳定 ID / 笔记按新索引迁移未做（已发布场景不要重排 / 插入对话行）。
- 部署路线仍待用户决定；上云时整个仓库（含 `content/`）都要带上，且仍需 `npm run import:dict` 导入词典。
- lead 已完成独立验收（见上）；真实库仍保持 v4，下次启动时按预期自动迁移 005 + 导入内容。

---

## 一、一句话现状

前端（零构建静态 SPA）+ 后端（Node 22 + Express + SQLite）已经跑通全栈闭环：
内容接口、15000 词服务端词典、注册登录、跨设备同步、SM-2 复习、学习进度接口全部可用，**63 条自动化测试全绿**。
内容源已改为 `content/*.json` + 启动自动校验导入 + 前端 API-only（2026-12-15，详见第〇节）。
**剩下的两个阶段：内容后台、部署（部署要用户先开云账号 / 选路线）。**

---

## 二、已完成阶段（每个 tag 都是一次验收通过）

| tag | 内容 |
|---|---|
| `stage-0` | 后端骨架：TypeScript strict / Express / SQLite / 迁移机制 / 统一响应信封 / 测试脚手架 |
| `stage-1` | 内容接口 + 静态托管前端 + **私有路径拦截**（含反斜杠穿越加固） |
| `stage-2` | 服务端词典（15000 词条 / 17098 变形）+ 词形还原 + 随机词 |
| `stage-3` | 前端接入后端内容/词典，**连不上就静默回退 `data/*.js`**（纯静态模式保留） |
| `stage-4a` | 账号后端：scrypt 密码、不透明令牌会话、限流、生词本/笔记/偏好/同步接口 |
| `stage-4b` | 前端接账号与同步（本地优先 + 乐观更新 + 失败精确回滚） |
| `stage-5a` | SM-2 复习调度 + 复习日志 + 学习进度后端（迁移 004） |
| `stage-5b` | 复习界面状态机 + 登录态恢复时拉取服务端数据 |
| `stage-docs` | README 重写、新建 `server/README.md`、SKILL.md 补「改完必须 import」、DEPLOY.md 补后端与 CORS 缺口 |
| 本次（2026-12-15，lead 验收通过） | `content/*.json` 单一内容源（删 `data/`）+ 启动自动校验导入（迁移 005）+ 前端 API-only + `/api/v1/lexicon` + 校验器/文档/测试更新 |

> 上面 `stage-3`「连不上就静默回退 `data/*.js`」与 `stage-1` 的 `data/` 目录是历史事实，已于 2026-12-15 被第〇节的方案取代。

与 `main` 的总体差异（`stage-docs` 时点）：**60 个文件，+11350 / −196**。未 push。

文档阶段一共 3 个 commit：

```
05615aa  stage-docs: 重写项目文档并补充后端说明
8442864  stage-docs: 修正 count 夹取与 Postgres 迁移的表述
3262ab6  stage-docs: 修正 ON CONFLICT 的归属说法
```

---

## 三、当前环境状态（可直接接着跑）

### 数据库 `server/data/app.db`（git 忽略）

截至 2026-12-15 lead 验收时：`user_version = 5`（用户本地启动服务时已自动迁移 005 并导入内容，
`content_meta` 记录 hash `6869aa22…`、`imported_at = 2026-12-15T13:38:26Z`），内容与词典均已导入，
**用户数据全为 0**。启动时会按内容 hash 校验，内容不变则跳过导入：

```
categories 3 / scenes 2 / scene_vocabulary 31 / scene_dialogue 57
pattern_categories 10 / patterns 36 / pattern_examples 72
glossary 24 / glossary_collocations 65 / common_words 279
dict_entries 15000 / dict_forms 17098
users 0 / sessions 0 / 生词本 / 笔记 / 偏好 / 复习 / 进度 全 0
```

### 启动

```bash
cd server
npm run dev        # 开发模式，http://localhost:3000；启动自动校验/导入 content/
# 或 npm run build && npm start
```

### 质量门（全部 exit 0，改动后必须重跑）

```bash
cd server
npm test               # 63 条
npm run check:content  # 只校验 content/，不碰数据库
npm run typecheck
npm run lint
npm run format:check
cd .. && node tools/check-content.mjs
```

### 前端渲染基线（改了前端必须重合，否则是回归）

> 本次（2026-12-15）内容 JSON 与旧数据逐项一致，所以下面的内容基线不变；但加载路径已改为纯 API，不再有 `data/*.js`。

- 首页：`.scene-card` = 2、`.tab` = 4，标题含「酒店入住 & 前台沟通」「产品评审：拨号盘搜索功能」
- `#/scene/hotel-check-in`：词汇 15 / 对话行 25 / 分节 5
- `#/scene/it-dialpad-search`：词汇 16 / 对话行 22 / 分节 5
- `#/patterns`：`.pat-card` 36、`.pat-section` 10
- **场景 id 是 `hotel-check-in`，不是 `hotel-checkin`**（我在这上面踩过一次，白跑了一轮验收）

### 本机环境注意事项

- Node 22.14.0，路径 `D:\Android\nodejs\`。**不要装全局依赖，不要装到 C 盘。**
- npm 默认缓存目录在 workspace 外 → 沙箱下会 EPERM。需要装包时加 `--cache .npm-cache`。
- 没有 C++ 工具链（无 `cl`/`gcc`/`msbuild`）→ 不能引入 `bcrypt`、`better-sqlite3` 这类原生模块，所以用了内置 `crypto.scryptSync` 和 `node:sqlite`。
- 没有用 JWT（`JWT_SECRET` 目前是死变量，文档已注明），认证是「不透明随机令牌 + 数据库会话」。
- 无头 Edge：`C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe`，`--dump-dom` 可验渲染。

### 可复用的验收脚本（在 `E:\rte-verify\`，不在仓库里）

| 脚本 | 用途 |
|---|---|
| `verify-docs.mjs` | 照 `server/README.md` 逐条打 58 项接口/错误码/边界，自带临时库、跑完自删 |
| `verify-count.mjs` | `count` / `limit` 夹取行为 13 组边界 |
| `count-pool.mjs` | 复算离线「精学单词」候选词池总数（**历史**：本地词池已在 2026-12-15 移除） |
| `check-paths.mjs` | 把文档里提到的项目路径逐个 `existsSync` |
| `accept-slow-local.mjs` | Chrome：慢启动（1300ms 打桩）本地语音不许被看门狗误杀；连读/stop/语音清单 14 项 |
| `accept-cloud-fallback.mjs` | Edge（有 46 条真实云端语音）：云端语音静默 → 1.2s 回退本地并出声；黑名单；stop 不补播 13 项 |
| `probe-ui-selects.mjs` | 查语音下拉状态（默认项/选中项/标注）与真实点击是否命中 |
| `probe-sentence-click.mjs` | 点句子（非单词区）是否朗读、点单词是否只弹释义 |
| `clean-db.mjs` | 删掉真实库里残留的测试账号（`@example.com` / `@test.dsh`） |
| `verify-content-json.mjs` | 新 `content/*.json` 与转换前 `baseline.json` 逐项深比对 12 项 |
| `lead-e2e-content.mjs` | 后端 E2E：自动导入/跳过/重导/非法内容/旧库升级 26 项 |
| `lead-web-api-only.mjs` | Chrome headless API-only：渲染基线、词库、阻断重试、`file://` 24 项 |
| `lead-dev-watch.mjs` | 验证 `tsx watch --include ../content` 改 JSON 自动重启并重新导入 |

---

## 四、已知缺口（按优先级）

1. **CORS 未实现** —— 前端与后端必须同源。跨域部署（GitHub Pages + 远端后端）在补 CORS 或反向代理前**不可用**。这是部署阶段必须先解决的。
   （另外前端已 API-only，**纯静态 GitHub Pages 不再可用**，即使补 CORS 也仍需后端提供 API。）
2. **内容后台没有** —— 加内容仍靠手改 `content/*.json`；但**不再需要手动 import**：服务启动自动校验并按 hash 导入（dev 模式改 JSON 自动重启）。
3. **学习进度 / 偏好的前端界面未接** —— 后端 `GET/POST /api/v1/progress`、`GET/PUT /api/v1/prefs` 已就绪，前端没接。
4. **找回密码 / 邮箱验证 / 刷新令牌** 未做。
5. **Postgres 迁移**未做：迁移里 11 处 `INTEGER PRIMARY KEY` 迁到 Postgres 要改成 `GENERATED BY DEFAULT AS IDENTITY`（其中 `user_progress.user_id` 是外键兼主键、始终显式给值，不用改；005 的 `content_meta.key TEXT PRIMARY KEY` 也不涉及）；`db.ts` 与 `import-*.ts` 里也有 SQL 要改。
6. 限流是**进程内存**实现，多实例会各算各的。
7. **对话行稳定 ID / 笔记迁移**未做：笔记与进度按 `line_index`（`dialogue` 数组下标，含 divider）存储；已发布场景暂不要重排 / 插入对话行。

---

## 五、决策记录与下次开工前要问的事

### 5.1 已决策（2026-12-15）：内容真相源

用户已确认并落地的方案：**`content/*.json` 单一内容源 + 服务端启动自动校验导入 + 前端 API-only**；
放弃离线回退（不再维护 `data/*.js` / 前端兼容数据 / `file://` 模式）；不按发布版本拆 v1/v2 文件，
版本 = `manifest.schemaVersion` + 内容 hash，历史交给 git；对话行稳定 ID 本次不做。
词典 `server/seed/dict-core.js` 与 `npm run import:dict` 保持原样。

> 以下是 2026-11-15 暂停时的旧选项，**已作废，仅作历史记录**（其中 A/B 都基于“`data/*.js` 是静态内容 + DB 是真相”的旧前提）：
>
> | 选项 | 含义 | 代价 |
> |---|---|---|
> | **A（当时推荐）** | DB 是唯一真相；新增 `npm run export` 把 DB 内容重新生成 `data/*.js`；给 `npm run import` 加防覆盖保护 | 要写导出脚本 + import 守卫 |
> | B | 后台直接改写 `data/*.js` 源文件再自动 import | 等于程序改自己的源码，是反模式 |
> | C | 先不做后台，先做部署（**需要用户的云账号**，我无法自动推进） | 上线最快，但要用户提供 Render/Railway 等账号 |

### 5.2 如果以后做内容后台（建议拆两阶段）

- **7a（后端）**：新增迁移 **006** 给 users 加 `role`（注意 005 已被 `content_meta` 占用）；`requireAdmin` 中间件；
  `/api/v1/admin/scenes` 的增删改查（整场景事务性替换：删旧 vocab/dialogue 再重插）；
  校验复用 `server/src/content/loader.ts`（不要另写一套规则）；若后台直接写 `content/*.json`，需同时更新内容 hash / `content_meta` 触发前端刷新。
- **7b（前端）**：`#/admin` 路由，仅 admin 可见；场景列表 → 元信息表单 → 词汇行表 → 对话行表 → 保存/校验提示。

### 5.3 仍需要用户拍板

- **部署路线**（自管服务器 / PaaS / 其它）—— 见第九节；在用户选定前不要擅自部署。
- 是否要做对话行稳定 ID（目前明确不做；若要做需同时迁移用户笔记 / 进度）。

---

## 六、踩过的坑（别重复）

- **PowerShell 改文件编码会毁中文**：`Get-Content -Raw | Set-Content` 在中文源码上会把 UTF-8 弄坏（曾把验收脚本写得编译不过）。**本机是 Windows PowerShell 5.1，不是 pwsh 7**：`-Encoding utf8NoBOM` 不支持，`Set-Content` 默认写 ANSI。要改文件用编辑器工具；实在要用 shell，用 `[IO.File]::WriteAllText($abs, $s, (New-Object System.Text.UTF8Encoding($false)))`，且**必须是绝对路径**（`[IO.File]` 不走 PowerShell 的 `cd`）。`Set-Content` 在绑定参数失败前就可能已经建出 0 字节文件，记得回头 `git status` 看一眼。
- **`html { scroll-behavior: smooth }` 会让 CDP 的 `scrollIntoView()` 不同步**：刚调用完立刻读 `getBoundingClientRect()` 拿到的还是旧坐标，导致 `Input.dispatchMouseEvent` 点到屏幕外、元素没被点到。用 `scrollIntoView({ block: 'center', behavior: 'instant' })`。
- **CDP 测「真实点击」必须先用真鼠标点一下页面拿用户激活**：没有激活时 Chrome 的 `speechSynthesis` 会直接 `error:not-allowed`，看着像"没声音"的 bug。`Runtime.evaluate` 传 `userGesture: true` 也行。
- **`Page.navigate` 到 `#/hash` 是同文档导航**，不会重新执行 `restore()`；要测登录态恢复必须硬刷新（加 `?t=<时间戳>`）。
- **`node:http` 拒绝带空格/反斜杠的路径**（`ERR_UNESCAPED_CHARACTERS`），测路径穿越要用裸 socket。
- **`offsetParent` 对 `position:fixed` 元素是 null**（判断可见性别用它）。
- （**历史，已过时**）离线词池 166 词：曾按 `js/dict.js` 的 `isLessonWord` 过滤 glossary/common 得到。2026-12-15 起前端放弃离线回退、`randomWords` 只走 `/api/v1/dictionary/random`，本地词池（`buildLocalWordPool/pickLocalWords/isLessonWord`）已删除，这条不再适用。
- `ON CONFLICT ... DO UPDATE` **不是** SQLite 专有语法（源自 Postgres 9.5，SQLite 3.24 才跟进）；仓库里它只在 `repositories/`（`reviewRepo.ts` 2 处、`userDataRepo.ts` 3 处），迁移文件里一处都没有。

---

## 七、朗读静音 bug（2026-11-30 已修，3 个 commit）

> 历史记录。2026-12-15 起前端已不再支持 `file://` / 双击打开；朗读相关修复仍有效，但请通过 `http://localhost:3000` 访问。

用户报「双击 index.html 点朗读没声音」。**与后端无关**：朗读 100% 在浏览器里由 `speechSynthesis` 合成，`js/speech.js` 没有任何网络请求。

### 根因

1. 这台机器**连不上 Google**（`translate.googleapis.com` 实测 12 秒超时）。
2. Chrome 会**时有时无**地把一批 `Google ...` **云端**语音塞进 `getVoices()`（`localService=false`）。
3. 旧 `getEnglishVoices()` 硬性「有 Google 就只留 Google」，于是默认选中云端 Google 语音。
4. 云端语音要把文字发给 Google 合成 → 连不上 → **永远等不到音频，`speak()` 既不 `start` 也不 `error`**，`speaking` 卡在 `true`。实测 2.5 秒 0 个事件。

对照组：指定本地 `Microsoft Mark` → `start@115ms` → 6 次 `boundary` → `end@2473ms`，正常出声。

结论：**可靠性必须优先于"更自然的音色"**。

### 修改（3 个 commit）

| commit | 内容 |
|---|---|
| `5da1eb4` | 本地语音一律排在云端之前（保留云端可选）；`pickVoice()` 顺序=口音匹配本地→任意本地→口音匹配云端→任意；云端语音 1.2s 没 `start` → `cancel` → 拉黑（内存 Set，不写 localStorage）→ 换本地重播一次；`app.js` 不再自动把 `list[0]` 写进 `rte_voice` |
| `dd5ea12` | 看门狗**只在云端语音上武装**（`isCloudVoice`）。否则本地语音在蓝牙耳机唤醒/机器卡顿时慢过 1.2s 会被自己 cancel 掉 —— 那是新造一个静音 bug |
| `1f09dc4` | 语音下拉常驻「默认语音（自动）」选项（`value=''`）。去掉自动选中后 `value=''` 对不上任何 option → `selectedIndex=-1` → **下拉显示空白**，且用户没法回到"自动" |

### 验收（`E:\rte-verify\`）

- `accept-slow-local.mjs`（Chrome）14/14：慢启动 1300ms 的本地语音不被 cancel；连读 3 句 `onSentenceStart` 依次 `[0,1,2]`；stop 后无迟到 speak。
- `accept-cloud-fallback.mjs`（Edge，真实云端语音）13/13：真实云端 `Microsoft William Multilingual Online` 静默 → 1.2s 后换本地 Mark 并 `start`；黑名单只 1 次；云端挂起时 stop 不补播。
- 真实点击：点 🔊 → 1 次 speak、本地语音、`start`；点句子（`.bubble` 区域）→ 同理；点单词只弹释义、不朗读（设计如此）。

### 遗留的选择（下次可讨论）

云端语音默认被压到本地语音之后，Edge 那些很好听的 `Online (Natural)` 语音需要用户**手动在下拉里选**才会用。要不要"试用一次云端语音，成功就记住"（用看门狗的成功信号做判断）？属于产品取舍，不是 bug。

---

## 八、语音方案 v2（2026-11-30，2 个 commit）

用户反馈两点：① 在 Edge 里选了「云端」语音**没生效**，永远是同一个声音；② 想要国内免费可用的云端语音，并把语音选择放到全局（读单词也要用）。

### 8.1 修 bug：选了云端却被自己掐掉（`9c0624e`）

根因是**我上一轮设的看门狗阈值**：1200ms < Edge 云端语音冷启动 **2167ms**，所以每次选云端都在 1.2 秒被 cancel 并拉黑。复现输出：

```
第 1 次：云端 → error:interrupted@1205   ← 看门狗掐的
        本地 David → start@60            ← 用户实际听到的
第 2 次：只剩本地 David                  ← 云端已进黑名单
```

修法：云端宽限 **6000ms**、成功预热过一条后收紧到 **2500ms**；本地语音永不武装；只有真超时才 cancel + 回退 + 发一次 `onFallback`；`setVoiceName()` 会清掉该语音的失效记录（否则"选了没生效"永远存在）；`stop()` 只在真的在播时才 cancel（空闲 cancel 会打回冷启动）。

### 8.2 语音清单（`2a8b760`）

下拉固定 5 项（不可用的不渲染，按机器动态）：

| id | 显示 | 实现 | 实测 |
|---|---|---|---|
| `youdao` | 在线 · 有道（单词/短语） | `<audio>` ← `dict.youdao.com/dictvoice`，`type` 跟随口音（US=2 / UK=1） | 40~185ms；**只吃 ≤20 字符且单句**，否则 500 `returned null audio` |
| `baidu` | 在线 · 百度（整句） | `<audio>` ← `fanyi.baidu.com/gettts` | 短句 ~430ms；300 字符仍 OK；`cache-control: max-age=3600` |
| `edge-female` | Edge 云端 · 女声 | Web Speech，偏好链 Ava Multilingual → Ava → Aria | 冷 ~1.5-2.2s，热 13~250ms |
| `edge-male` | Edge 云端 · 男声 | 同上，William Multilingual → William → Guy | 同上 |
| `local` | 本地系统语音（自动） | Web Speech 本地语音 | 20~70ms，零网络请求 |

- Chrome 只有 3 项可用（`edge-*` 的 `available:false`，UI 不渲染）。
- **默认仍是 `local`**（用户明确不想依赖网络）。
- 有道选中但文本是整句 → **主动**改走百度（不等 500）。
- 两个接口都**没有 CORS 头**，所以只能用 `<audio>`，不能 `fetch`。
- 语音列表本身会随会话变化（实测某次 Edge 会话里 Ava/William 根本不在列表），所以偏好链 + 缓存 voice 对象是必须的，不能写死一条。

### 8.3 全局设置

头部新增 ⚙️ `#settingsBtn`（`.header-actions` 里），任意页面可开 `#settingsPanel`，含语音 / 语速 / 口音 + 回退提示。场景页原来那排 inline 的语音、语速控件已移除（避免两处状态不同步）。

### 8.4 验收（`E:\rte-verify\`）

- `accept-v2-chrome.mjs` 24 项：有道 URL 的 `type` 跟随口音、整句自动转百度、百度语速映射 `spd`、stop 后 `paused=true`、双域名拦截后回退本地且只提示 1 次、`#/words` 改语音全局生效、单个 `<audio>` 复用、连读 seq `[0,1,2]`、基线不变。其中 1 项是我选择器误判（场景页那个 select 其实是隐藏设置面板里的），已用 `probe-scene-select.mjs` 证明场景页 `visible:false`、选项数 0。
- `accept-v2-edge.mjs` 6 项：5 项可用、云端女/男声各自生效且不是同一条、无回退、热态 <300ms。
- `accept-autoplay.mjs` 5 项（**不加** `--autoplay-policy=no-user-gesture-required`）：无手势时 `play()` 抛 `NotAllowedError` 但代码优雅收尾不卡死；真实点击后正常；连读第 2/3 句无新手势**也没被拦**（sticky activation）。

> 教训：验收带 `--autoplay-policy=no-user-gesture-required` 会把真实限制整个屏蔽掉，等于没验。音频相关的验收必须用默认策略。

### 8.5 已知取舍

- 有道/百度是**非官方内部接口**（无 SLA、可能限流/改路径），个人/小规模没问题，正式服务多人应换成正规云 TTS（要 key + 实名 + 后端代理）。
- 朗读文本会发给第三方。
- 走"自己调微软神经语音端点"（`speech.platform.bing.com` 的 readaloud 通道）已**不可行**：实测返回非 101（微软加了 DRM token 校验），且违反 ToS，不要尝试。

---

## 九、部署（未开始，路线仍待用户决定；以下含 2026-11-30 的评估记录）

### 9.1 本地全栈已冒烟通过（10/10）

> 以下为 **2026-11-30 的历史验收记录**。2026-12-15 起内容源改为 `content/*.json` + 启动自动导入、前端 API-only、
> `js/dict.js` 的 `lastRandomSource` 已移除；记录里除内容来源外的功能结论仍可参考。

用 `E:\rte-verify\smoke-fullstack.mjs`（数据库副本，不污染真实库）跑完：

`/healthz` ✅ / 分类 3 个 ✅ / 服务端词典 `reservation` 命中 ✅ / 后端托管首页 ✅ / 首页 2 卡 4 tab ✅ / 精学单词 `lastRandomSource = api` ✅ / 注册 201·me 200·收藏 201·登出 204·登出后 401 ✅ / 后端托管下朗读正常 ✅ / 样式表 ✅ / `/server/package.json` → 404 ✅

**结论：本地服务没问题，不需要你再手动验。**

### 9.2 关键结论：这个项目不需要 CORS

`WEB_ROOT = path.resolve(import.meta.dirname, '../..')`
- dev（`tsx src/index.ts`，`server/src`）→ 仓库根 ✅
- prod（`node dist/index.js`，`server/dist`）→ 仓库根 ✅

所以**把整个仓库部署到服务器、由后端一起托管前端**，就是同源，**零代码改动、不需要 CORS**。
只有"前端放 GitHub Pages + 后端放别处"才需要补 CORS + `RTE_API_BASE`，那是额外一轮开发，**不建议作为第一步**。

内容加载器的 `REPO_ROOT = ../../..`（`server/src/content/loader.ts`，dev/prod 同深度）在两种布局下都指向仓库根 ——
部署时必须把整个仓库（含 `content/`）都带上；服务启动会自动校验并按 hash 导入内容，`npm run import` 只用于强制重导。

### 9.3 各平台可达性实测（本机，2026-11-30）

| 平台 | TCP 443 | 判定 |
|---|---|---|
| console.aliyun.com | **24ms** | ✅ |
| cloud.tencent.com | **37ms** | ✅ |
| console.huaweicloud.com | 72ms | ✅ |
| github.com / api.github.com | ~1.1s | ✅ |
| railway.app | 1185ms | ⚠️ 慢 |
| fly.io | 1295ms | ⚠️ 慢 |
| vercel.com / supabase.com | ~3.1s | ⚠️ 慢 |
| **render.com** | **21317ms 超时** | ❌ **控制台打不开，不可用** |
| **netlify.com** | **21167ms** | ❌ 极慢，别用 |

网上教程最常推荐的 Render 在这条网络上**不可用**，别再试。

### 9.4 三个选项（等你选）

| | 成本 | 国内访问 | 备案 | 数据持久化 | 上手 |
|---|---|---|---|---|---|
| A 国内轻量服务器 | 一年百元上下 | 同城极快 | **绑域名 80/443 要备案（1–3 周）**；`IP:3000` 不用 | ✅ 本地盘 | 中 |
| **B 香港轻量服务器（我推荐）** | 略贵 | 30–80ms | **不用** | ✅ | 中 |
| C Railway / Fly.io | 免费/低价 | 慢、有波动 | 不用 | 免费层通常**无持久盘**，数据会丢 | 低 |

推荐 B 的理由：能真练到部署全套（Node 22、进程守护、nginx、持久盘、备份），同时避开备案。

### 9.5 第一步（不用等部署决策，随时可做）

远程仓库**已经配好**，只是 `backend` 分支没推：

```
origin  https://github.com/Roshover/english-learning.git
本地 backend（未推）/ main（已推）
仓库 762 KiB，71 文件，最大文件 server/seed/dict-core.js 1.48MB
```

```powershell
cd E:\english_project
git push -u origin backend
```

必须**你本人**跑（会弹 GitHub 授权窗口；我用 `GIT_TERMINAL_PROMPT=0` 只读探测也挂住 20 秒，基本确定是凭据管理器的 GUI 在等授权）。
推上去后 `main` 保持纯静态版不变，部署时选 `backend` 分支。

### 9.6 部署前还需要补的（按平台）

- **A/B 自管服务器**：需要一份逐条命令清单（装 Node 22 → 构建 → `DB_PATH` 指持久盘 → systemd/pm2 守护 → nginx 反代 → 每日备份 → 健康检查）。**尚未编写**。
- **C PaaS**：需要构建/启动命令 + 环境变量 + "数据会丢"的规避方案。**尚未编写**。
- 无论哪条：`content/` 内容会在服务启动时自动校验导入（**不需要先跑 `npm run import`**）；
  `npm run import:dict` 仍需在部署流程里跑一次，否则服务端词典为空（见 DEPLOY.md 第 3 节）。

---

## 十、验收流程（这次一直用的，建议继续）

1. 主 agent 只做规划与验收，**不改代码**；实现交给子 agent，按阶段推进，一阶段一 commit。
2. 主 agent **独立复验**，不信子 agent 的自测报告：自己写脚本、自己打接口、自己数 DOM。
3. 发现问题带**具体证据**打回（期望值 / 实测值 / 复现命令），不要只说「不对」。
4. 同一问题 3 轮修不好就停下来问用户。
5. 通过后才打 tag，commit 身份用 `-c user.name='Roshover' -c user.email='44761080+Roshover@users.noreply.github.com'` 逐次传入，不写进 git config。
6. **验收时不要往真实库 `data/app.db` 写测试账号**；要写就用 `DB_PATH` 指向临时库，跑完删掉（这次子 agent 在最后一轮往真实库漏了 1 个测试账号，已用 `clean-db.mjs` 清掉）。
