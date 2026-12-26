<p align="center">
  <img src="./apps/web/public/logo-192.png" width="96" height="96" alt="Dibao logo" />
</p>

<h1 align="center">邸报 Dibao</h1>

<p align="center">
  把算法推荐放回你的 RSS 信源里。一个 source-available、fair-code、自托管、个人可控的 RSS 推荐阅读器。
</p>

<p align="center">
  Dibao is source-available, fair-code, and self-hostable under BUSL-1.1.
</p>

<p align="center">
  <a href="./README.md">中文</a> ·
  <a href="./README.ja.md">日本語</a> ·
  <a href="./README.en.md">English</a>
</p>

<p align="center">
  <a href="https://github.com/Pls-1q43/Dibao"><img alt="GitHub repository" src="https://img.shields.io/badge/GitHub-Pls--1q43%2FDibao-111827?logo=github" /></a>
  <a href="./compose.yaml"><img alt="Docker Compose" src="https://img.shields.io/badge/Docker_Compose-ready-2563eb?logo=docker&logoColor=white" /></a>
  <a href="./docs/release-notes-v0.4.5.md"><img alt="Release notes" src="https://img.shields.io/badge/release_notes-v0.4.5-2f6f5e" /></a>
</p>

---

## 中文

邸报 Dibao 是一个面向个人的 **自托管 RSS 阅读器、RSS 推荐系统、AI RSS reader、OPML 阅读器、PWA 阅读应用**。它不想再造一个内容平台，也不替你决定该订阅什么；你管理 RSS / Atom 信源，邸报只在这些信源内部帮你排序、去重、搜索、解释推荐原因。

如果你每天打开 RSS 都看到几百篇未读，时间线越来越像一堵墙；如果你不想把阅读历史交给广告平台，却又希望有“更懂我”的推荐；如果你希望推荐可以被追问、被调整、被迁移，邸报就是为这种阅读方式准备的。

快速入口：

- [它解决什么问题](#它解决什么问题)
- [你会得到什么](#你会得到什么)
- [支持项目](#支持项目)
- [快速安装](#快速安装)
- [Windows / macOS 桌面版](./docs/desktop-install.md)
- [推荐 Provider](#推荐-provider)
- [备份与升级](#备份与升级)
- [许可证](#许可证)
- [常见问题](#常见问题)
- [发布说明](./docs/release-notes-v0.4.5.md#简体中文)
- [Roadmap](https://github.com/users/Pls-1q43/projects/1)

### 它解决什么问题

传统 RSS 把所有文章按时间堆在一起。平台推荐会替你扩大信息来源，也会把阅读数据留在平台里。邸报选择中间路线：

- **信源归你**：只整理你订阅的 RSS / Atom，不引入陌生信息流。
- **排序帮你**：从“最新”里筛出更值得先看的文章，让未读列表更像一张可复核的日报。
- **解释给你**：每篇推荐都能看到原因，例如主题相近、来源稳定、时间新鲜、与你最近的阅读反馈有关。
- **数据留给你**：数据库在你的本地持久化目录、NAS、家用服务器或 VPS 上。
- **失败可恢复**：订阅源抓取失败、provider 不可用、索引需要重建时，界面会给出状态和恢复入口。

### 你会得到什么

| 场景 | 邸报怎么帮你 |
| --- | --- |
| 每天未读太多 | 首页按推荐理由排序，也保留传统 latest 时间线。 |
| 不想错过重要来源 | 订阅源健康诊断会显示失败、停用、长时间未成功的 feed。 |
| 想整理旧订阅 | OPML 导入导出、分组、手动添加 RSS / Atom 地址。 |
| 想稍后再看 | 收藏、稍后读、已读、未读筛选和清账。 |
| 想知道为什么推荐 | 每篇推荐文章都有解释入口，不只是一个黑盒分数。 |
| 想用免费或低成本模型 | 可接入硅基流动、Gemini、Ollama 或其他 OpenAI-compatible embedding provider。 |
| 想在手机上用 | 支持 PWA 安装到主屏幕；开启离线阅读并准备缓存后，可离线阅读已保存的正文。 |

离线阅读默认关闭，开关与数量目标只保存在当前浏览器或 PWA。推荐文章默认目标为 200 篇，可调至 50–1,000 篇；稍后读另保留最多 200 篇离线副本，不限制服务器列表。断网时由你确认切换，进入后有离线横幅，可点击状态灯查看同步情况并退出离线模式。手机后台运行和存储空间受系统限制，出门前请检查实际缓存数量。详见 [v0.4.1 发布说明](./docs/release-notes-v0.4.1.md#简体中文)。

当前不做：多用户团队协作、官方托管、社交关注、评论转发、平台外内容推荐、跨设备云同步、全库无限量离线镜像。

### 支持项目

如果邸报对你有帮助，欢迎使用微信扫码赞赏，支持项目继续维护。

<p align="center">
  <img src="./docs/assets/wechat-donation.jpg" alt="微信赞赏码" width="320" />
</p>

### 快速安装

推荐用 Docker Compose 运行。把下面内容保存为 `compose.yaml`：

```yaml
name: dibao

services:
  dibao:
    image: ghcr.io/pls-1q43/dibao:v0.4.5
    restart: unless-stopped
    ports:
      - "8080:8080"
    environment:
      DIBAO_HOST: 0.0.0.0
      DIBAO_PORT: "8080"
      DIBAO_DATABASE_PATH: /data/dibao.sqlite
      DIBAO_COOKIE_SECURE: "auto"
    volumes:
      - ./data:/data
```

启动：

```bash
docker compose up -d
```

打开 `http://localhost:8080`，创建用户名和密码，然后导入 OPML 或添加第一个 RSS / Atom 地址。

如果你从源码构建当前仓库：

```bash
git clone https://github.com/Pls-1q43/Dibao.git
cd dibao
docker compose up --build -d
```

### 推荐 Provider

邸报没有强制绑定任何 AI 服务。你可以先跳过 provider，只用基础排序；也可以接入本地模型、免费额度或免费层的 embedding provider，让推荐更像“按你的兴趣整理过的 RSS”。

怎么选，先看邸报部署在哪里：

| 你的部署方式 | 推荐选择 | 原因与参数 |
| --- | --- | --- |
| 本地 MacBook、Mac mini、Windows 台式机 / 笔记本 | **Ollama 本地模型** | 本地电脑通常比小 VPS 更适合跑 embedding：不花 API 钱，阅读数据不出本机，首次索引慢一点也可以接受。推荐模型：`bge-m3`；Dimension：`1024`。 |
| 家用 NAS 或低功耗小主机 | **优先外部 provider** | 如果 CPU 较弱、内存紧张，embedding 会拖慢设备。建议直接用[硅基流动](https://cloud.siliconflow.cn/i/4wjbYmMH)或 Gemini；如果设备接近桌面级 CPU 且内存充足，再考虑 Ollama。 |
| VPS >= `4 vCPU / 8GB RAM` | **可以用 Ollama CPU** | 可接受后台慢慢生成 embedding 的话，用 `bge-m3`；如果文章很多或机器还跑别的服务，仍建议外部 provider。 |
| VPS < `4 vCPU / 8GB RAM` | **[硅基流动](https://cloud.siliconflow.cn/i/4wjbYmMH)或 Gemini** | 1-2 vCPU、1-4GB RAM 的 VPS 更适合把 embedding 交给 API，避免首次 backfill 和后续刷新挤占服务器资源。 |

本地 Ollama 推荐配置：

```bash
ollama pull bge-m3
```

| 字段 | 填写 |
| --- | --- |
| 类型 | `Ollama` |
| Base URL | Docker Desktop 上通常填 `http://host.docker.internal:11434`；非 Docker 同机运行可填 `http://127.0.0.1:11434` |
| Model | `bge-m3` |
| Dimension | `1024` |

`bge-m3` 是目前更适合邸报默认推荐的本地模型：模型不算大，Ollama 上约 567M 参数，兼顾中文、日文、英文等多语言 RSS；没有必要一开始就上更大的 embedding 模型。只想更轻、更快时，可以把模型换成 `nomic-embed-text`，Dimension 填 `768`。

外部免费 / 低成本 provider 推荐：

| Provider | 适合谁 | 邸报里怎么填 |
| --- | --- | --- |
| [硅基流动 SiliconFlow](https://cloud.siliconflow.cn/i/4wjbYmMH) | 国内访问更方便，支持 OpenAI-compatible API。优先推荐 `BAAI/bge-m3`：免费，没有日额度上限，按 RPM / TPM 限速；当前 L0 级别为 2,000 RPM、500,000 TPM。 | 类型：`OpenAI-compatible`<br>Base URL：`https://api.siliconflow.cn/v1`<br>Model：`BAAI/bge-m3`<br>Dimension：`1024`<br>API Key：硅基流动控制台创建 |
| Gemini | 有 Google AI Studio / Gemini API key，想用 Google 免费层。Gemini embedding 也是免费的，免费层适合日常个人 RSS；按每天约 1,000 次请求规划更稳妥。 | 类型：`OpenAI-compatible`<br>Base URL：`https://generativelanguage.googleapis.com/v1beta/openai/`<br>Model：`gemini-embedding-001`<br>Dimension：`768`<br>API Key：Google AI Studio 创建 |

配置入口：`设置` -> `推荐 provider` -> 选择 `OpenAI-compatible` -> 填入 Base URL、Model、Dimension、API Key -> `测试连接`。

注意：

- 免费额度、免费层、模型价格、限速和可用地区会变化，请以 [Ollama bge-m3](https://ollama.com/library/bge-m3)、[硅基流动模型与文档](https://docs.siliconflow.cn/cn/api-reference/embeddings/create-embeddings) 和 [Gemini API pricing](https://ai.google.dev/gemini-api/docs/pricing) 当前页面为准。
- 更换模型或维度后，需要重新生成 embedding。邸报会保留旧阅读数据，但不同模型的向量不能直接混用。
- Provider 不可用时，邸报仍可阅读 RSS，只是推荐会退回基础排序。

### 日常使用

1. 导入 OPML 或添加 RSS / Atom 地址。
2. 在 `推荐` 看今天优先阅读的文章，在 `最新` 保留传统时间线。
3. 用收藏、稍后读、已读、不感兴趣来调整后续排序。
4. 对未读债务执行清账：全部、24 小时前、7 天前或 30 天前。
5. 在订阅源管理里查看失败源、重试刷新、调整分组或导出 OPML。

清账是阅读命令，不会被当成喜欢或推荐正反馈；收藏和稍后读也不会被清掉。

### PWA 安装

- Android Chrome / Edge：浏览器菜单 -> 安装应用 / 添加到主屏幕。
- iOS Safari：分享 -> 添加到主屏幕。
- Desktop Chrome / Edge：地址栏安装按钮，或浏览器菜单 -> 安装。

`localhost` / `127.0.0.1` 通常可直接安装；其他地址上的可靠 PWA 离线启动需要 HTTPS 安全上下文，HTTP 局域网 IP 不能替代。`DIBAO_COOKIE_SECURE=auto` 会根据直连协议或反向代理的 `X-Forwarded-Proto` 自动选择 Cookie 安全属性。首次使用需先联网准备缓存；手机可能暂停后台下载或回收存储，图片和外链不保证全部离线可用。

### 备份与升级

邸报默认把数据放在 `compose.yaml` 同目录下的持久化文件夹：

```text
./data:/data
./data/dibao.sqlite
```

升级前先同步各客户端的离线操作，再停止服务并备份整个数据目录（以下按 `./data:/data`）：

```bash
docker compose stop
tar czf "dibao-data-backup-$(date +%Y%m%d-%H%M%S).tgz" -C data .
```

确认备份可读、可恢复后，保留原 `/data` 挂载，将 `compose.yaml` 中的镜像改为 `ghcr.io/pls-1q43/dibao:v0.4.5`。只启动一个实例：

```bash
docker compose pull
docker compose up -d
docker compose ps
```

从 v0.4.2 升到 v0.4.5，首次启动会运行 `028_reader_access.sql`，为阅读相关查询建立六个索引。文章多时请留足磁盘空间和时间。更旧版本会自动补齐历史迁移，必要时暂停普通功能，等推荐数据升级完成。升级会复用已有向量，不重新计算 Embeddings。

升级后检查 `/api/system/health` 的 `data.ok: true`、`data.version: "0.4.5"`，还须在登录后检查 `/api/system/upgrade/status`：现有数据的派生升级应为 `data.id: "recommendation-contract"`、`data.state: "completed"`、`data.blocking: false`。全新空库可为 `not_required` 且不阻塞。HTTP 200 或容器 healthy 不代表升级完成。

回退前停止新容器，另存当前完整数据。旧备份不含升级后的新增内容，请先确认如何保留这些改动。将升级前的完整 `/data` 备份恢复到干净的独立目录或新卷，核对后再切回旧镜像。不要让旧版直接读取已迁移的数据库，也不要覆盖留有新版 WAL 文件的目录。详见 [v0.4.5 发布说明](./docs/release-notes-v0.4.5.md#简体中文)。

### 许可证

Dibao 采用 [Business Source License 1.1](./LICENSE.md)（`BUSL-1.1`）实现 source-available / fair-code / delayed open source 模式。BUSL-1.1 不是 OSI 意义上的开源许可证；每个公开发布版本会在首次公开发布 4 年后的 Change Date 自动变更为 [Apache License 2.0](./LICENSE-APACHE-2.0.md)（`Apache-2.0`）。

个人、家庭、非商业、研究、评估、学习用途，以及公司 / 机构 / 组织内部自托管使用，均可免费使用、修改、自托管和生产使用 Dibao。有偿部署、咨询、培训、迁移和运维支持也被允许，但客户获得的必须是部署在客户自有环境、客户自有账号或客户控制基础设施中的 Dibao 实例。

未经项目维护者单独商业授权，不得提供收费托管、SaaS、Managed Service、Cloud Service、白标、转售、竞争性商业产品，或任何以 Dibao / 修改版 Dibao 为核心能力的商业 RSS 阅读服务、信息流推荐服务、AI 阅读 / 摘要服务、内容聚合平台或知识流产品。商业授权联系：[https://dibao.app](https://dibao.app)。具体 Release Date 和 Change Date 以对应 release tag 中冻结的 `LICENSE.md` 为准；`main` 分支只代表当前开发版。中文说明见 [许可证 FAQ](./docs/license-faq.md)。

### 常见问题

**没有 Provider 可以用吗？**

可以。邸报仍然是一个自托管 RSS 阅读器，可以导入 OPML、刷新 feed、阅读、收藏、搜索和清账。Provider 只是让推荐更聪明。

**Provider 测试失败怎么办？**

检查 Base URL、模型名、维度、API Key 是否匹配。硅基流动建议先用免费的 `BAAI/bge-m3` 和 `1024` 维；Gemini 建议先用 `gemini-embedding-001` 和 `768` 维。

**局域网 HTTP 登录后没有保持会话？**

保持 `DIBAO_COOKIE_SECURE=auto`，并确认反向代理传递正确的 `X-Forwarded-Proto`。只使用 HTTP 且代理无法传递该头时，可显式设为 `false`。

**Feed 刷新失败怎么办？**

进入订阅源管理查看错误原因。常见原因包括 feed 地址失效、目标站点拒绝访问、XML 格式异常、网络超时。

**邸报会推荐我没订阅的内容吗？**

不会。邸报只在你明确添加的 RSS / Atom 信源中排序和推荐。

<details>
<summary>维护者与开发者信息</summary>

常用环境变量：

| 变量 | 默认值 | 说明 |
| --- | --- | --- |
| `DIBAO_HOST` | `0.0.0.0` | Server 监听地址。 |
| `DIBAO_PORT` | `8080` | Server 监听端口。 |
| `DIBAO_DATABASE_PATH` | `/data/dibao.sqlite` | SQLite 数据库路径。 |
| `DIBAO_COOKIE_SECURE` | `auto` | 根据直连协议或 `X-Forwarded-Proto` 自动设置；也可显式设为 `true` 或 `false`。 |
| `DIBAO_ALLOWED_ORIGINS` | 空 | 额外允许发起写请求的可信浏览器 Origin，多个值以逗号分隔。仅在反向代理无法保留 Host 时配置。 |
| `DIBAO_BACKGROUND_JOBS` | `true` | Docker 默认启动独立 worker 进程执行后台任务；设为 `false` 可关闭 worker。直接运行 server 进程时，只有设为 `true` 才会在该进程内执行后台任务。 |
| `DIBAO_JOB_RUNNER_MAX_JOBS_PER_DRAIN` | `5` | worker 每轮最多处理的 due jobs 数量，避免后台任务被单轮无限 drain，也避免吞吐退化到一次只跑一个 job。 |
| `DIBAO_FOREGROUND_QUIET_WINDOW_MS` | `30000` | worker 检测到前台使用后的低优先级任务暂停窗口。 |
| `DIBAO_FOREGROUND_ACTIVITY_WRITE_THROTTLE_MS` | `2000` | HTTP 进程写入前台活动时间的节流间隔。 |
| `DIBAO_RANKING_TARGET_CHUNK_MS` | `2000` | 排序重算 chunk 的目标耗时，worker 会据此调整后续 chunk 大小。 |
| `DIBAO_WORKER_CORE_MIGRATION_WAIT_MS` | `900000` | worker 等待 HTTP 进程完成 core schema migration 的最长时间；超时后容器失败并输出可提交 Issue 的诊断信息。 |
| `DIBAO_FETCH_TIMEOUT_MS` | `15000` | RSS、发现、全文抓取的单次请求超时。 |
| `DIBAO_FETCH_FEED_MAX_BYTES` | `5242880` | RSS/发现响应最大读取字节数。 |
| `DIBAO_FETCH_FULL_CONTENT_MAX_BYTES` | `3145728` | 全文抓取响应最大读取字节数。 |
| `DIBAO_AUTH_MAX_FAILED_ATTEMPTS` | `5` | 同一用户名/IP 组合允许的连续登录失败次数；设为 `0` 可关闭限速。 |
| `DIBAO_AUTH_LOCKOUT_MS` | `900000` | 登录失败达到阈值后的冷却时间；设为 `0` 可关闭限速。 |
| `DIBAO_SENTRY_CONFIG` | 未设置 | 可选，指向私有 Sentry 构建配置 JSON。默认读取被忽略的 `config/sentry.json`；示例见 [config/sentry.example.json](./config/sentry.example.json)。 |
| `DIBAO_SENTRY_DSN` | 未设置 | 可选，覆盖私有 Sentry 配置中的 DSN。未设置 DSN 时，遥测开关仍显示，但 Sentry SDK 不会初始化。 |
| `SENTRY_AUTH_TOKEN` | 未设置 | 可选，仅用于前端生产构建上传 source maps。默认不会上传；必须同时设置 `DIBAO_SENTRY_UPLOAD_SOURCEMAPS=1`。 |
| `DIBAO_SENTRY_UPLOAD_SOURCEMAPS` | `0` | 设为 `1` 时，且存在 Sentry org/project/auth token，生产构建才会生成并上传 source maps。 |

开发命令：

```bash
npm install
npm run typecheck
npm test
npm run build
npm run spike:sqlite-vec
npm run dev:server
npm run dev:web
```

E2E smoke：

```bash
npm run e2e:install
npm run e2e
```

推荐链和 Docker 验证：

```bash
npm run perf:recommendation
docker build -t dibao:local .
docker compose config
npm run smoke:docker-recommendation
```

参考文档：

- [公开文档索引](./docs/README.md)
- [工程蓝图](./docs/engineering-blueprint.md)
- [数据库 Schema](./docs/database-schema.md)
- [API Contract](./docs/api-contract.md)
- [Profile Algorithm v0 参数表](./docs/profile-algorithm-v0.md)

</details>
