# 部署到 GitHub Pages

> **先明确局限**：GitHub Pages 只能托管纯静态文件（没有 Node 后端）。在这种模式下：
> 内容/朗读/点词/生词本/笔记/句型公式可用，但**没有登录、没有跨设备同步、没有服务端词典**，
> 精学单词只有浏览器本地词池（166 个候选词）。
> 想用完整功能（账号、15000 词服务端词典、SM-2 复习），见文末 **[部署后端](#部署后端概念步骤)**。

下面两种方式二选一。**方式 A（网页操作，最简单）** 推荐第一次用。

---

## 方式 A：网页上传（不用命令行）

1. 打开 https://github.com/new ，仓库名填 `english-learning`，选择 **Public**，点 Create。
2. 在新仓库页面点 **uploading an existing file**，把 `english-learning` 文件夹里的**所有文件**拖进去，Commit。
3. 进入仓库 **Settings → Pages**：
   - Source 选 **Deploy from a branch**
   - Branch 选 **main** / 目录选 **/(root)**，点 Save。
4. 等 1–2 分钟，页面顶部会出现网址：
   `https://roshover.github.io/english-learning/`

---

## 方式 B：命令行推送

在这个项目文件夹里依次执行（先在 GitHub 上建好空仓库 `english-learning`）：

```bash
cd ~/english-learning
git add .
git commit -m "初始化：实战英语学习网站 + 酒店入住场景"
git branch -M main
git remote add origin https://github.com/Roshover/english-learning.git
git push -u origin main
```

然后同样到 **Settings → Pages** 里，Source 选 `main` 分支 `/(root)`，Save。

---

## 让它显示在你的 GitHub 个人主页

- 网站访问地址：`https://roshover.github.io/english-learning/`
- 如果想用根地址 `https://roshover.github.io/`，把仓库名改成 `roshover.github.io` 即可。
- 也可以在你的个人 profile README 里加一个链接指向这个网站。

## 更新网站

以后改了内容，重新执行（方式 B）：

```bash
cd ~/english-learning
git add .
git commit -m "更新内容"
git push
```

或（方式 A）在网页上重新上传改动的文件。GitHub Pages 会自动重新发布。

---

## 部署后端（概念步骤）

后端是 Node.js 22 + Express + SQLite，**仓库根目录的前端静态文件由后端一并托管**，
所以最省事的方式是「同源部署」：一个服务同时提供页面和 `/api/v1`。

> 下面只写概念步骤与环境变量；具体平台的按钮/配置项请以该平台官方文档为准。
> 本项目**没有在真实云平台上实测过部署**，请把这里的步骤当作 checklist。

### 1. 需要准备什么

- 一台能跑 **Node.js >= 22** 的运行环境（云主机、Render / Railway / Fly.io 等 PaaS 均可）。
- 一个**持久化磁盘**（SQLite 是单文件数据库），或者改用托管 Postgres（见第 5 节）。
- 部署时把**整个仓库**都带上（后端要托管根目录的 `index.html`、`css/`、`js/`、`data/`）。

### 2. 环境变量

| 变量 | 是否必需 | 说明 |
|---|---|---|
| `PORT` | 平台通常会注入 | 监听端口，默认 3000 |
| `DB_PATH` | 建议显式设置 | SQLite 文件路径，例如 `/var/data/app.db`；目录需持久化 |
| `JWT_SECRET` | **当前不使用** | 认证用不透明令牌 + 数据库会话，不签发 JWT；保留给将来扩展 |

### 3. 构建与首次启动

```bash
cd server
npm install          # 按 package-lock.json 安装依赖
npm run build        # tsc 编译 + 把 src/migrations/*.sql 复制到 dist/migrations
npm run import       # 首次：把 data/*.js 内容导入数据库
npm run import:dict  # 首次：把 seed/dict-core.js 词典导入数据库
npm start            # 生产启动：node dist/index.js
```

- 首次启动会自动建表（迁移 001~004）；**不跑两个 import，页面能打开但内容/词典是空的**。
- 服务启动后会打印监听端口与数据库路径；访问 `http://<主机>:<PORT>/` 即为前端页面。
- 健康检查：`GET /healthz` 返回 `{"ok":true}`（可做平台存活探针）。

### 4. SQLite 的注意点

- SQLite 数据在 `DB_PATH` 指向的单个文件里，**容器重建/无持久盘会丢数据**。
- 记得把 `DB_PATH` 指到持久卷；备份直接复制 `.db` 文件（以及同目录的 `-wal`/`-shm`）。
- 单实例即可；多实例共享 SQLite 文件不是推荐做法。

### 5. 从 SQLite 迁到托管 Postgres

- 所有常规业务 SQL 集中在 `server/src/repositories/`；`db.ts`（连接/迁移）与
  `src/scripts/import-*.ts`（导入脚本）里也有 SQL，需要一并改。
- 迁移文件是通用 SQL（`INTEGER/TEXT/REAL`），但 `node:sqlite` 的 API 与 `pg` 不同，
  需要新增数据库驱动依赖并替换连接层；时间字段目前是 ISO8601 字符串，可直接迁移。
- 当前项目**没有安装** `pg` 等驱动，这一步属于尚未实现的工作。

### 6. 前端如何指向线上后端（跨域部署时）

前端默认请求**同源**的 `/api/v1`。如果前端单独部署（例如 GitHub Pages）而后端在另一个域名：

1. 在 `js/api.js` **之前**定义全局变量（例如在 `index.html` 里 `api.js` 之前加一行内联脚本）：
   ```html
   <script>window.RTE_API_BASE = 'https://your-api.example.com';</script>
   <script src="js/api.js"></script>
   ```
2. **后端需要开启 CORS 白名单** —— ⚠️ **当前后端尚未实现 CORS**（没有 `Access-Control-Allow-Origin` 头）。
   在补上 CORS 或加一层反向代理之前，前后端跨域部署**不可用**；推荐直接同源部署。
3. 跨域方案需要同时处理 `Authorization` 头的预检请求（`OPTIONS`），这属于待办工作。

### 7. 更新流程

改了内容后：`cd server && npm run import`，然后重启服务。
改了代码后：`npm run build && npm start`（或平台自动构建）。数据库会被保留（只要 `DB_PATH` 在持久盘上）。

---

## 附：两种部署形态对比

| | GitHub Pages（纯静态） | 后端托管（全栈） |
|---|---|---|
| 登录 / 跨设备同步 | ❌（登录按钮会提示服务不可用） | ✅ |
| 服务端词典（15000 词） | ❌ | ✅ |
| 精学单词候选词 | 本地 166 词 | 服务端 15000 词 |
| SM-2 复习 | ❌ | ✅ |
| 内容来源 | `data/*.js` | SQLite（需 `npm run import`） |
| 成本 | 免费 | 需要 Node 运行环境 + 持久盘 |
