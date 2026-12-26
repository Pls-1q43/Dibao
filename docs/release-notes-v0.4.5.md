不要碰坏任何东西，但让速度提升 100%

**邸报 Dibao v0.4.5** · 2026-12-26 · [简体中文](#简体中文) · [English](#english)

## 简体中文

过去半年，我没打算给邸报动什么大手术。6.3 Astra 上线后，我给它写了一句许愿似的提示词，大意就是开头这句。这个愿望花掉了一个 200 Pro 账号差不多一周的额度。[我在即刻上也聊了这次改动。](https://m.okjike.com/originalPosts/6b2c95852dab6db9654431ae)

邸报只在你订阅的 RSS 里挑文章。你读过、收藏过的文章，都会给之后的推荐提供线索。排序在自己的设备或自托管服务器上完成。如果选用外部嵌入模型，服务商会收到用来生成向量的文本。正式版默认向 Sentry 发送诊断数据，可以在首次设置时或之后在设置里关闭遥测。

所以这次有个前提：哪怕后台正在抓新稿，也得让你看到个性化推荐。把列表换成按时间排，当然省事，可那还要邸报干什么？

### 点开文章，要等多久才能读？

“100%”是愿望。实测里，**点开第一篇到能读首段，等待时间从 1,795 毫秒降到了 126 毫秒**。旧版最快的一次用了 1,141 毫秒，新版最慢的一次用了 476 毫秒。回到列表再点第二篇，两版原本就都很快，差距小得多。

### 阅读性能对照 Reading benchmarks

| 项目 / Metric (P50) | v0.4.2 正式版 / Release | 0.4.5 开发第四版 / Dev build 4 | 耗时降幅 / Time saved | 耗时比 / Old ÷ new |
| --- | ---: | ---: | ---: | ---: |
| 进入首页到首条推荐可点 / Home navigation to first clickable recommendation | 3,611 ms | 634 ms | 82.5% | 5.7× |
| 点开第一篇到首段可读 / First click to first paragraph | 1,795 ms | 126 ms | 93.0% | 14.2× |
| 返回列表后点第二篇到首段可读 / Second click to first paragraph after returning to the list | 141 ms | 77 ms | 45.7% | 1.8× |
| 浏览器收齐 50 条推荐 / Browser receives all 50 recommendations | 1,560 ms | 50 ms | 96.8% | 31.1× |
| 首页推荐列表（服务端） / Home recommendations (server) | 92 ms | 39 ms | 58.0% | 2.4× |
| 最新文章列表（服务端） / Latest articles (server) | 176 ms | 23 ms | 86.9% | 7.6× |
| 新建推荐会话（服务端） / Start a recommendation session (server) | 91 ms | 40 ms | 55.8% | 2.3× |

40 轮里，首页第一条推荐能在一秒内点开的次数从 **0 次变成了 36 次**。两版都用了个性化推荐，各自 80 次开文都准确记入数据库。31.1× 只指浏览器从发出列表请求到收完响应的耗时比，含排队和传输，不代表整站提速。最后三行只计服务端处理时间，不能与前四行相加。

再看耗时较长的那几轮。首条推荐可点的 P95 从 4.31 秒降到 1.04 秒，但服务端首页推荐的 P95 从 137 毫秒升到 154 毫秒，浏览器收齐列表到首条可点的 P95 也从 124.3 毫秒升到 171.6 毫秒。

测试于 12 月 24 日在同一台机器上进行。用相同依赖分别编译 v0.4.2 标签（`1f444864`）和 0.4.5 开发第四版（`94c07b6c`）的生产构建，未测最终安装包或真实 NAS。两版从同一份 107 个源、2 万篇合成文章的快照起步，各测两批，每批 20 轮，后台刷新相同的 80 篇新稿。服务端限 1 核、1 GiB，Chrome 的 CPU 降速 4 倍，禁用缓存。40 次耗时从小到大排，第 20 个是 P50，第 38 个是 P95。耗时比为旧版除以新版，降幅为 1 减去新版除以旧版，均在取整前计算。另一次约 9.2 万篇的测试里，旧版头两轮都等到 22 秒超时就停了，没拿超时算倍数。

### 还有哪些变化

- **首次打开和连续阅读。** 久置后再打开，先检查登录状态、加载第一屏。后台分批刷新，给打开文章、收藏和保存进度留出时间。即使新稿不断，推荐也能继续重排。修正搜索提交后范围错位的问题，开文记录或阅读进度保存失败时会提示。
- **桌面宽屏。** 默认保留三栏，可以收起侧栏，也可以进入居中的沉浸阅读。切换上一篇、下一篇后，按 Esc 回到列表，选中的文章和列表位置都还在。
- **订阅源换了文章编号。** 同一来源用新 GUID 再发同一规范网址时，沿用原文章和已读、收藏记录；如果编号和网址分别指向两篇已有文章，就跳过冲突项，继续处理同批其他文章。
- **PWA 登录过期。** 有离线副本时，仍可自行选择离线阅读。回到线上，用原账号重新登录即可继续同步尚未上传的阅读操作，不必清缓存或重装。

### 下载、升级与回退

[Windows x64 EXE](https://github.com/Pls-1q43/Dibao/releases/download/v0.4.5/Dibao-0.4.5-win-x64.exe) · [Mac Intel DMG](https://github.com/Pls-1q43/Dibao/releases/download/v0.4.5/Dibao-0.4.5-mac-x64.dmg) · [Mac Apple Silicon DMG](https://github.com/Pls-1q43/Dibao/releases/download/v0.4.5/Dibao-0.4.5-mac-arm64.dmg)

- **先同步，再备份。** 在各设备同步离线操作，完全退出桌面端或停掉容器，备份整个数据目录并确认能读回。不要只复制数据库主文件。升级时只启动一个实例。
- **桌面端。** Windows 安装包没有发布者签名。Mac 需退出后手动覆盖应用，保留用户数据目录。应用有完整性签名，但没有 Developer ID 签名或 Apple 公证，系统仍可能拦截。不要关闭系统安全校验。见[桌面安装与恢复](https://github.com/Pls-1q43/Dibao/blob/v0.4.5/docs/desktop-install.md#简体中文)。
- **Docker。** 保留原 `/data` 挂载，在 Compose 中指定 `ghcr.io/pls-1q43/dibao:v0.4.5`（`linux/amd64`、`linux/arm64`），拉取并重建容器。见[安装与升级](https://github.com/Pls-1q43/Dibao/blob/v0.4.5/README.md)。
- **首次启动。** 从 v0.4.2 升级仅新增 `028_reader_access.sql`，创建六个索引。大库请留足磁盘空间和时间。更早版本会补齐历史迁移，必要时等待推荐数据升级完成。升级不重算已有向量。
- **确认完成。** `/api/system/health` 应返回 `data.ok: true`、`data.version: "0.4.5"`。登录后检查 `/api/system/upgrade/status`，确认 `data.blocking: false`，且 `data.state` 为 `completed` 或无需升级时的 `not_required`。
- **回退。** 停掉新版，另存当前完整数据。升级前的备份不含后来新增的内容，请先确认如何保留这些改动。将旧备份恢复到干净的独立目录或新卷，核对后再切换。不要让旧版直接打开已迁移的库，也不要把备份盖到留有新版 WAL 的目录里。

## English

**Don’t break anything. Make it twice as fast.**

For six months I hadn’t planned any major changes to Dibao. Then 6.3 Astra came out, and I gave it a prompt that read more like a wish. By the end I’d used roughly a week’s allowance on a 200 Pro account. I wrote about it [on Jike](https://m.okjike.com/originalPosts/6b2c95852dab6db9654431ae).

Dibao picks articles only from the RSS feeds you subscribe to. What you read and save helps shape future recommendations. Ranking runs on your device or self-hosted server. If you choose an external embedding provider, it receives the text it processes. Release builds send diagnostic data to Sentry by default. You can turn telemetry off during setup or later in Settings.

That left one ground rule: keep recommendations personal even while new stories are coming in. Switching to a chronological list would have been easier, but what would you need Dibao for then?

### How long until you can read?

Twice as fast was the wish. In the [seven comparisons above](https://github.com/Pls-1q43/Dibao/blob/v0.4.5/docs/release-notes-v0.4.5.md#阅读性能对照-reading-benchmarks), **the wait from clicking the first headline to seeing the first paragraph fell from 1,795 ms to 126 ms**. The fastest run on the old version took 1,141 ms. The slowest on the new one took 476 ms. Opening a second story was already quick, so the difference was smaller.

The first recommendation was clickable within one second in **36 of 40 runs, up from zero**. Both builds served personalized results and correctly recorded all 80 article opens apiece. The 31.1× ratio covers one browser request for 50 recommendations, including queueing and transfer, not the whole site. The last three rows measure server work separately. Don’t add them to the browser timings.

At P95, time to the first clickable recommendation fell from 4.31 s to 1.04 s. Two waits got longer at P95: server time for home recommendations rose from 137 to 154 ms, and the gap between receiving the list and being able to click rose from 124.3 to 171.6 ms.

On December 24 we built the v0.4.2 tag (`1f444864`) and 0.4.5 development build 4 (`94c07b6c`) in production mode with the same dependencies. This was a local comparison, not a benchmark of the final installers or a physical NAS. Both started from the same snapshot of 20,000 synthetic articles across 107 feeds. Each build ran two batches of 20 rounds, refreshing the same 80 new articles in the background per batch. The server had one CPU core and 1 GiB of memory. Chrome ran with 4× CPU throttling and caching off. P50 and P95 are the 20th and 38th fastest of 40 observations. Ratios (old ÷ new) and reductions (1 − new ÷ old) use unrounded times. A separate test with about 92,000 articles stopped after the old build hit the 22-second timeout twice. We excluded it from the ratios.

### What else changed

- **Opening Dibao after a break.** Sign-in checks and the first list take priority. Feed refreshes yield to opening articles, saving favorites and recording progress. Recommendations keep updating even under a steady stream of new articles. Searches respect the scope you submitted. If Dibao can’t record that you opened an article or save your place, you’ll see a notice.
- **Wide screens.** Keep the default three columns, collapse the sidebar or switch to a centered reading view. Move between stories and press Esc to return to the list with your selection and scroll position intact.
- **Feed conflicts.** When a feed changes an article’s GUID but keeps its canonical URL, Dibao keeps the article and its read and favorite states. If the GUID and URL point to two different existing articles, Dibao skips that entry and continues with the rest of the batch.
- **Expired PWA sessions.** You can still choose to read saved copies offline. When you’re back online, sign in with the same account to resume syncing pending actions. No cache clearing or reinstall needed.

### Downloads, upgrades and rollback

[Windows x64 EXE](https://github.com/Pls-1q43/Dibao/releases/download/v0.4.5/Dibao-0.4.5-win-x64.exe) · [Intel Mac DMG](https://github.com/Pls-1q43/Dibao/releases/download/v0.4.5/Dibao-0.4.5-mac-x64.dmg) · [Apple Silicon Mac DMG](https://github.com/Pls-1q43/Dibao/releases/download/v0.4.5/Dibao-0.4.5-mac-arm64.dmg)

- **Sync and back up first.** Sync offline actions on every device. Quit the desktop app completely or stop the container. Back up the entire data directory, not just the main database file, and verify that you can read it back. Run only one instance during the upgrade.
- **Desktop.** The Windows installer has no publisher signature. On Mac, quit and replace the app manually, keeping the user data directory. The app has an integrity signature but no Developer ID signature or Apple notarization. The OS may block it. Keep security checks enabled. See [desktop installation and recovery](https://github.com/Pls-1q43/Dibao/blob/v0.4.5/docs/desktop-install.md#english).
- **Docker.** Keep the existing `/data` mount. Set the Compose image to `ghcr.io/pls-1q43/dibao:v0.4.5` (`linux/amd64` and `linux/arm64`), pull it and recreate the container. See the [upgrade guide](https://github.com/Pls-1q43/Dibao/blob/v0.4.5/README.en.md).
- **First start.** The only new migration since v0.4.2 is `028_reader_access.sql`. It creates six indexes. Allow extra time and disk space for large libraries. Earlier versions also apply pending migrations and may pause for a recommendation data upgrade. Existing embeddings are not recomputed.
- **Verify.** Check `/api/system/health` for `data.ok: true` and `data.version: "0.4.5"`. After signing in, check `/api/system/upgrade/status` for `data.blocking: false` and `data.state: "completed"` or `not_required` if no upgrade was needed.
- **Rollback.** Stop the new version and save a separate, complete copy of the current data. The old backup lacks later changes. Decide how to preserve them before restoring the pre-upgrade backup into a clean, separate directory or new volume. Verify it before switching back. Never open a migrated database with an older version or restore over newer WAL files.
