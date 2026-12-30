# 补丁台账

> **基线**：`v2.3.7` ｜ **相对上游**：47 个 commit / 568 个文件（含 Channel 恢复 483 个）/ +76548 −311
> **最后核对**：2026-12-10（`git log --oneline HEAD --not v2.3.7` ｜ `git diff --stat v2.3.7 HEAD` ｜ `lobehub-ops status`）

本文件是 fork 补丁的**唯一事实源**。飞书《LobeHub Fork 维护指南》已滞后于代码，不再作为操作依据；部署与回滚统一走 `lobehub-ops`（见 `03-deploy-topology.md`）。

## v2.3.12 兼容分支（2026-12-29，未部署）

`fix/hono-fork-compat` 合并上游 `326ed0c86e` 和自维护 `813509f3e6`。本文开头的统计保留作历史记录。原工作区未提交的 P-28 续聊改动单独验证，发布前需核对是否已纳入候选版本。

- Hono 从 `apps/server/src/router-hono/standalone.ts` 调用 `bootstrapServer`。自托管并配置数据库时独立启动恢复定时器，保留上游的任务迁移恢复。旧 `src/instrumentation.ts`、`next.config.ts` 和 `vercel.json` 不再参与运行。定时清理依赖自托管 worker，外部定时请求仍受 `CRON_SECRET` 保护。
- 上游 `8a989aef6f` 移出共享助手服务。频道所需的模型、授权、设备和工具过滤实现取自该提交的父版本，通过 `packages/business-server/src/agent-share/{gate,runtime}.ts` 接回。恢复时复查助手、所有者、工作区和访客授权。按维护决定不恢复独立分享页面和管理接口，保留上游空实现及频道依赖的授权、撤权和访客隔离。
- 设备命令采用上游 `signDeviceRunToken`，保留工作区和访客限制。禁止把旧的用户级 JWT 回填到共享设备。
- 频道 CLI 的 `channel.postAsAgent` 只接受用户身份，发帖助手必须归本人所有，写入时复核频道成员和工作区。`channel.postMessage` 从活跃运行令牌绑定身份。`channel:message` 用于频道内发帖和进度，`channel:post` 仅供本人话题的助手发帖，`channel:owner` 仅允许访客向助手主人传话，重查分享和频道授权。三类令牌不互相回退。请求键用于去重，已归档的线程拒绝新帖。
- `--progress` 距请求或上次进度至少三分钟，`--needs-action` 在频道中提及请求人，不触发新助手任务。当前开源 `channel-mention/notifyActivity` 是空实现，外部推送不可作为验收依据。路由测试见 `channelHistory.test.ts` 和 `channel.openDirect.test.ts`，PGlite 集成测试见 `ChannelPostService*.db.test.ts` 和 `agentPost.test.ts`。
- 已执行的 `9000–9003` 迁移保留原 SQL 和时间戳。Drizzle 比较 `created_at`，上游 `0250–0261` 的原时间全部早于 `9003`，直接拼接会跳过 12 条。兼容分支按顺序将这 12 条安排到 `1798234282045–1798234282056`。`0250` 与 `9003` SQL 相同，可重放。后续更新不得用纯上游 journal 覆盖。`0261_snapshot.json` 用 Drizzle Kit 从合并后 schema 生成，旧 `900x` 快照从候选版本移除，仅保留 SQL 与 journal。后续引入上游快照时需按合并后的 schema 重生成最新快照，核对私有表和索引。
- 升级回归见 `packages/database/tests/forkUpgrade.test.ts`，覆盖从 9003 升级和再次启动。发布前需在独立构建机或 CI 完成类型检查、镜像构建，再用非生产 PostgreSQL 副本及隔离实例验收频道、设备、审批、续聊和后台恢复。NAS 本机不可构建或运行全仓检查。

## 一览

| 编号 | 补丁                                                                | 文件数 | 状态              |
| ---- | ------------------------------------------------------------------- | ------ | ----------------- |
| P-01 | 工具结果截断上限可配（`TOOL_RESULT_MAX_LENGTH`）                    | 2      | 已部署            |
| P-02 | 网页抓取大页面（`MAX_HTML_SIZE`）+ title 回退                       | 2      | 已部署            |
| P-03 | 频道路由 /mini 模型默认值改指本部署可用的 `newapi/deepseek-flash`   | 1      | 已部署            |
| P-04 | `runCommand` 默认超时 600s                                          | 1      | 已部署            |
| P-05 | Agent Signal 开关 + 内置 agent 覆盖                                 | 6      | 已部署            |
| P-06 | 定时任务原子锁（防并发 QStash 投递）                                | 1      | 已部署            |
| P-07 | 记忆抽取改为同步执行                                                | 1      | 已部署            |
| P-08 | downstash 不支持 QStash schedule API → 跳过                         | 1      | 已部署            |
| P-09 | Gotify 通知桩充填（5 个事件）                                       | 6      | 已部署            |
| P-10 | 站内通知 inbox 投递                                                 | 2      | 已部署            |
| P-11 | mirror persist（成员事件写入 supervisor stream）                    | 2      | 已部署            |
| P-12 | 自定义构建 CI（GHA → GHCR + Windows Desktop）                       | 1      | 已部署            |
| P-13 | MCP 连接器描述透传                                                  | 2      | 已部署 / 已验证   |
| P-14 | 定时任务成功推送独立开关（`GOTIFY_NOTIFY_SCHEDULED_TASK_OK`）       | 1      | 已部署            |
| P-15 | 恢复开源版「频道（Channel）」                                       | 483    | 已部署            |
| P-16 | AIHubMix 补 Nano Banana 2.1 图片模型卡                              | 1      | 已被 P-19 取代    |
| P-17 | 搜索 provider 网络级失败重试（含回归测试）                          | 2      | 已部署 / 已验证   |
| P-18 | Channel 多 Agent 圆桌（Thread 持久编排）                            | 23     | 已部署 / 部分验收 |
| P-19 | 图片模型卡改由 `LOBE_EXTRA_IMAGE_MODELS` 声明（取代 P-16 硬编码卡） | 6      | 代码已改 / 待部署 |

---

## P-01 工具结果截断上限可配

- **commit**：`8f85c529a0`
- **文件**：`packages/env/src/tools.ts`、`packages/prompts/src/toolResult/index.ts`

**动机**：上游默认 `TOOL_RESULT_MAX_LENGTH = 25_000` 字符，对读大文件、DB 查询、网页抓取偏小，结果被腰斩后模型容易答错。改为可用 env 覆盖，实际部署取 `100000`（4 倍）。

**验证**：容器内 `env | grep TOOL_RESULT`；触发一次大结果工具调用（如读 >25K 的文件），确认未被截断。

**rebase 风险**：中。v2.2.19 时上游把这个工具从 `apps/server/src/utils/truncateToolResult.ts` 重构到 `packages/prompts/src/toolResult/index.ts`，靠 git rename 检测自动跟随。若上游再次搬迁，需手工重贴。

---

## P-02 网页抓取大页面 + title 回退

- **commit**：`42d432d89f`
- **文件**：`packages/web-crawler/src/crawImpl/browserless.ts`、`packages/web-crawler/src/utils/htmlToMarkdown.ts`

**动机**：两件事 ——① SPA 大页面被默认 HTML 体积上限截断，抽出空内容；改为 `MAX_HTML_SIZE` 可配。② Readability 解析失败时回退取 `<title>`，至少让模型知道页面是什么，而不是返回空。

**验证**：抓一个已知的大 SPA 页面，确认返回非空且含标题。

**rebase 风险**：低（文件独立）。

---

## P-03 llm.ts 里的本部署可用模型默认值

- **commit**：`7fe9990e4b`（初版）→ `2d6a5265be`（mini 改为 deepseek 系列）→ `06d99ab7d4`（定型为当前值）
- **文件**：`packages/business/const/src/llm.ts`

**动机**：上游把两个「后台小任务」的默认模型指向本部署跑不通的 provider，改成本部署实际启用的
`newapi/deepseek-flash`。当前值与上游默认的差异：

| 常量                                          | 上游默认（v2.3.7 /v2.3.9）                          | 本 fork                     | 不改会怎样                                                                                                                                               |
| --------------------------------------------- | --------------------------------------------------- | --------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `DEFAULT_CHANNEL_ROUTING_MODEL` / `_PROVIDER` | `jev-1.14.0` / `typesafe`（v2.3.9 仍未变）          | `deepseek-flash` / `newapi` | 云版专用决策模型，自部署无此 provider → 频道消息 `400 matched user group has no available model instance`，`routing_status=unassigned`                   |
| `DEFAULT_MINI_MODEL` / `_PROVIDER`            | `gpt-5.6-luna` / `openai`（v2.3.9 改为 `lobebase`） | `deepseek-flash` / `newapi` | 本部署 `ai_providers` 里 `openai` 是 `enabled=false`；`newapi` 的频道开场白工具调用会返回 `StructuredOutputError`，开场器随后用同一模型读取普通文本 JSON |

⚠️ `DEFAULT_MODEL` / `DEFAULT_PROVIDER`（`deepseek-v4-flash` / `deepseek`）**不是本 fork 的补丁**，是 v2.3.7 上游原值；
v2.3.9 上游把它改成了 `deepseek-flash` / `lobebase`（LobeBase 是官方网关，需要 lobebase.com 的 key）。

**验证**：`rg -n "DEFAULT_(CHANNEL_ROUTING|MINI)_" packages/business/const/src/llm.ts`；行为验证 = 建一次频道圆桌，确认不出现 `routing_status=unassigned`。

**rebase 风险**：**中**。v2.3.9 改过该文件（`+4/-6`），会与 P-03 冲突一次，必须手工合并并按上表定稿。
⚠️ 另注意：`3f8ddfb838` 的 commit message 也写着「将 mini 模型切换到 deepseek-v4-flash」，**但它实际只改了 `scheduleTick.ts`**（见 P-06）。按 message 找文件会找错，务必按文件核对。

---

## P-04 `runCommand` 默认超时 600s

- **commit**：`b4617466fc`
- **文件**：`packages/builtin-tool-local-system/src/manifest.ts`

**动机**：上游默认超时对长任务（构建、批量脚本）太短，任务被拦腰杀掉。默认提到 600s，并保留 `timeout` 参数供单次覆盖。

**验证**：让 agent 跑一个 >5 分钟的 `runCommand`，确认不被提前终止。

**rebase 风险**：中低。v2.2.19 曾与上游文案改动冲突，需合并描述而非整段替换。

---

## P-05 Agent Signal 开关 + 内置 agent 覆盖

- **commit**：`26a500eb56`
- **文件**：`apps/server/src/services/agentSignal/services/selfIteration/{feedback,reflection,review}/server.ts`、`packages/builtin-agents/src/agents/{nightly-review,self-feedback-intent,self-reflection}/index.ts`

**动机**：让 Agent Signal 的三条自迭代链路可用环境变量开关，并允许覆盖内置 agent 的提示词 / 模型，便于自部署按需关闭或调整。

**验证**：改 env 后观察对应 selfIteration 任务是否按开关跳过。

**rebase 风险**：中。`agentSignal` 目录在活跃开发，路径可能变化。

---

## P-06 定时任务原子锁

- **commits**：`9d0850e5d8`（主）、`3f8ddfb838`（标题写模型，实际改这里）
- **文件**：`apps/server/src/services/taskRunner/scheduleTick.ts`

**动机**：`runScheduleTick` 在多实例 / 重复投递下会并发执行，导致同一任务被触发多次。加原子锁保证单次执行。

**验证**：并发触发两次 tick，确认只有一个真正执行（看日志 / 任务执行记录不重复）。

**rebase 风险**：中低。

---

## P-07 记忆抽取改为同步执行

- **commit**：`df648306a4`
- **文件**：`apps/server/src/routers/lambda/userMemory.ts`

**动机**：上游用 Workflow 编排记忆抽取，在自部署（无 cloud 工作流后端）下不可靠或直接不生效。改为直接调用 `MemoryExtractionExecutor` 同步执行。

**验证**：发起一次会话后检查记忆是否被写入；`user_memories` 有新增行。

**rebase 风险**：**高**。该文件同时被上游活跃修改（差异里 +135/−…），升级时最可能冲突，优先预检。

---

## P-08 downstash 跳过 QStash schedule

- **commit**：`9f6a701b2c`
- **文件**：`scripts/serverLauncher/startServer.js`

**动机**：自部署用 downstash 替代 QStash，但 downstash 不支持 QStash 的 schedule API，启动时创建 schedule 会报错。改为检测到 downstash 就跳过创建。

**验证**：启动日志中无 QStash schedule 相关报错，定时任务仍由本地调度器运行。

**rebase 风险**：低。

---

## P-09 Gotify 通知桩充填

- **commits**：`a339d26c2a`、`fce22859ea`
- **文件**：`packages/business-server/src/notification/gotify.ts`（新增 141 行）、`agent-run/notifyAgentRunCompleted.ts`、`agent-run/notifyAgentIntervention.ts`、`image-generation/notifyImageCompleted.ts`、`task/notifyScheduledTaskResult.ts`、`video-generation/notifyVideoCompleted.ts`

**动机**：OSS 的 `notifyXxx` 全是空桩，手机端收不到任何完成通知。填 5 个事件到 Gotify。

**验证**：触发一次 agent run 完成，手机收到 Gotify 推送；正文含 `⏱ Xm Ys` 耗时。

**rebase 风险**：中。空桩文件在上游会持续被改动，需逐文件预检。

**相关环境变量**：`GOTIFY_URL` / `GOTIFY_APP_TOKEN` / `GOTIFY_MIN_DURATION_MS`（最短运行时长门槛，默认 10 分钟）。**回滚 = 删 env，不必回退镜像。**

---

## P-10 站内通知 inbox 投递

- **commit**：`1a7a7b176b`
- **文件**：`apps/server/src/services/notification/deliverInbox.ts`（新增 138 行）、`agentRuntime/CompletionLifecycle/recall.ts`

**动机**：只填 Gotify 后手机能弹，但站内通知中心永远是空的 ——`notifications` / `notification_deliveries` 两张表 0 行，缺的是 cloud 侧的 `NotificationService`（写侧）。补一个 OSS 版本：写 `notifications`（按 `dedupeKey` 幂等）→ 调 PushChannel → 写 deliveries，全程不抛错。

**核心取舍**：**写表无条件，推送有门槛**（`duration >= GOTIFY_MIN_DURATION_MS`）。

**验证**：任一次 agent run 完成后 `notifications` 出现 `agent_run_completed` 行；APP 通知中心「Agent」分类可见，点击带 `?topic=` 直达。

**rebase 风险**：中低（新增文件为主，`recall.ts` 是接线点）。

**已知边界**：手机**系统级**推送仍受 FCM SenderId 归属限制（官方 APP 的 token 归 LobeHub 官方 EAS 项目，实测 `403 SENDER_ID_MISMATCH`）。站内通 ≠ 系统推送通。

---

## P-11 mirror persist

- **commit**：`8a002d0b7b`
- **文件**：`apps/server/src/modules/AgentRuntime/GatewayStreamNotifier.ts`、`__tests__/GatewayStreamNotifier.test.ts`

**动机**：成员 runtime 事件只写自身 stream，Gateway 重启 / WebSocket 断开后事件丢失，需要切一次话题才重新出现。改为同时追加到 mirror target（supervisor）stream。

**验证**：`npx vitest run apps/server/src/modules/AgentRuntime/__tests__/GatewayStreamNotifier.test.ts`（69 用例）。运行时：断开再重连后，成员历史事件仍在。

**rebase 风险**：中。

---

## P-12 自定义构建 CI

- **commits**：`5dbe156546`、`7550b043c6`、`7cc71bf327`、`0114741602`、`af80209dc7`
- **文件**：`.github/workflows/build-custom.yml`

**动机**：不依赖上游 release 流程，push 到 `release/v2.3.*` 即构建并推 `ghcr.io/kingdoum/lobehub:sha-<短sha7>`，同时构建当前 fork 的 Windows Desktop，两个 job 独立运行并分别上传 artifact。

**Windows Desktop**：使用 `windows-2025` runner 和仓库现有的 `desktop-build-setup`；不提供 Cloud token，因此按 OSS/fork 源码构建。当前只发布未签名 EXE artifact，不接自动更新服务器。

**专项文档**：[`08-windows-desktop.md`](08-windows-desktop.md)

**Windows 产物记录（2026-12-07）**：GHA run `47766320236`，commit `f46d1d6dd1`，Windows job `11m53s` success；artifact `lobehub-desktop-windows-2.3.7-48`，安装包 `LobeHub Fork-2.3.7-setup.exe`，SHA256 `6b9d517995f2cf47d0c1dc71f681a11fc5ce8a5af4d71937de2361a71e7d9384`。

**踩坑**：`docker save` 必须用 image **ID** 而不是 tag（tag 里的 `/` 会破坏文件名）；artifact 必须 `load: true` 才是真镜像。Windows Desktop 必须在 Windows runner 上构建；产物位于 `apps/desktop/release/`，缺少 EXE 时 workflow 会直接失败。

**rebase 风险**：低（上游不会创建同名 workflow）。

---

## P-13 MCP 连接器描述透传

- **commit**：`24ff4ce8c7`
- **文件**：`packages/mecha/src/toolSet/manifestPool.ts`、`src/libs/mcp/buildConnectorManifests.ts`

**动机**：agent 侧 `buildConnectorManifest` 只用 `connector.name` 拼 `"${name} connector with N tools"` 作为描述，用户在连接器里写的描述到不了模型；而 UI 侧 `buildStreamableMcpManifest` 早已读 `metadata.description`。补上透传。

**改动**：

- `ConnectorFacts` 增加 `metadata?: Record<string, unknown> | null`
- `meta.description` 优先取 `metadata.description`，否则回退原文案
- `buildConnectorManifests` 调用处补 `metadata: connector.metadata`

**验证**：已通过（2026-11-23）。部署 `release-v2.3.4-mcpdesc` 后，新话题内 agent 原样输出 `<tool identifier="movie-mcp" name="电影信息查询工具集，覆盖影片检索、详情、评分与上映信息">`，与库内写入一致；未写描述的连接器仍回退 `"N tools"` 文案。详见 `05-mcp-connector.md` §7。

**rebase 风险**：低（新增可选字段 + 一处回退）。

---

## P-14 定时任务成功推送独立开关

- **commit**：`7927798013`
- **文件**：`packages/business-server/src/task/notifyScheduledTaskResult.ts`

**动机**：P-09 里定时任务的完成推送与失败推送共用 `GOTIFY_NOTIFY_SCHEDULED_TASK` 一个总开关，想静音每天固定的 `📅 定时任务完成：…` 就只能连失败告警一起关掉。失败告警极稀有（历史累计仅 3 条）且价值高，不能陪绑。

**改动**：新增 `isScheduledTaskCompletedNotifyEnabled()`，成功分支读 `GOTIFY_NOTIFY_SCHEDULED_TASK_OK`（默认开，`=0` 静音）；失败分支继续读总开关。

**验证**：镜像内 `grep -r GOTIFY_NOTIFY_SCHEDULED_TASK_OK` 命中；部署后下一个 schedule tick 不再产生 `📅` 推送，失败路径不变。

**rebase 风险**：低（P-09 文件内新增一个函数 + 替换一处调用）。

**环境变量**：`GOTIFY_NOTIFY_SCHEDULED_TASK_OK=0`（部署侧 `.env`）。**回滚 = 删该行并重启容器，不必回退镜像。**

---

## P-15 恢复开源版「频道（Channel）」

- **commit**：`370ff2d9a7`
- **文件**：483 个（恢复 463 个被删文件 + 填充 19 个 business slot + 1 个类型补齐）
- **上游删除**：`313dad1432`（#24256，426 文件 / −40889 行）、`e415f32329`（#24320，153 文件 / −30210 行）

**动机**：v2.3.7 起上游把协作频道整块搬到 Cloud，开源版只剩空槽位。自部署需要用频道的列表 / 消息 / 话题 / 分享访客能力，且 DB 里已有真实数据（3 频道 / 148 消息 / 10 成员 / 4 线程）。

**改动**：

1. 按 "删除前最后版本" 恢复被删源码：前端 `src/features/Channels`、`src/store/channel`、`src/services/channel.ts`、路由页、`packages/builtin-tool-channel`、`packages/database/src/repositories/channel`、`apps/server/src/services/channel` 等
2. 填槽（不是改调用点）：
   - 前端 `src/business/client/channel/`：`capability=true`、`ChannelList`、`useChannelList`、`routes`、`storeHooks`、`actions`、`shareVisitors`
   - 服务端 `packages/business-server/src/channel/`：11 个 hook 改为 re-export `@/server/services/channel/*`；`deliveryChannels` / `onAgentRenamed` 取 `e415f32329^` 版本
   - `lambda-routers/channel.ts` → `export { channelRouter } from '@/server/routers/lambda/channel'`
3. 上游改写过的 46 个调用点**一行未改**（它们已经走槽位）

**验证**：import 解析 480 文件 0 断裂；19 个槽位导出符号与全部调用点一致；DB schema 与 `@lobechat/types` 频道类型上游保留，无需迁移。

**部署必做**：`FEATURE_FLAGS=+channel`。注意 `parseFeatureFlag` 只认 `+key` / `-key` 逗号分隔的命令行式写法，**不是 JSON**；写成 `{"channel":true}` 会被静默忽略（实测踩过）。白名单 / 多开关：`FEATURE_FLAGS=+channel,+some_flag`。

**rebase 风险**：高。上游持续把开源功能搬云，`v2.3.6..v2.3.7` 之间还有 54 个 channel 提交被一并删除，每次 rebase 需重放本补丁（配方见知识库《LobeHub Fork 升级历史记录》§14.2）。

### 运行时补救（编译通过 ≠ 能用）

首次部署后频道消息「回复失败」，连查四个坑，全部是编译期无感、运行期才炸：

| #   | 症状                                                                                       | 根因                                                                                                                                                    | 修复                                         |
| --- | ------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------- |
| 1   | `build:docker` 报 module not found                                                         | 根 `package.json` 的 `@lobechat/builtin-tool-channel` 依赖也随源文件一起被删                                                                            | 补回 workspace 依赖                          |
| 2   | 构建报 `Export xxx was not found in module`                                                | 聚合文件导出行未恢复（`prompts/src/chains/index.ts`、`serverRuntimes/index.ts`、`builtin-tools/src/index.ts`）                                          | 逐条补回 export / 注册项                     |
| 3   | `[channel:dispatch] TypeError: Cannot read properties of undefined (reading 'length')`     | `types.ts` 与 `manifest.ts` 取自不同快照，`ChannelApiName` 缺 `addReaction`/`postMessage`/`removeReaction` → `api.name` 为 undefined                    | 补齐常量表，校验「引用集 ⊆ 定义集」          |
| 4   | `400 matched user group has no available model instance`，消息 `routing_status=unassigned` | `business/const/src/llm.ts` 的 `DEFAULT_CHANNEL_ROUTING_MODEL/PROVIDER` 指向云版 `typesafe`/`jev-1.14.0`；`DEFAULT_MINI_MODEL` 指向 `deepseek-v4-flash` | 两处改本部署可服务的 `newapi/deepseek-flash` |

**下次恢复同类整包，固定加做三项检查**：

1. `grep -c <pkg> package.json` 与包目录存在性一致
2. `git diff v2.3.6 HEAD | grep "^-" | grep -i <feature> | grep -E "export \|import "` 逐条确认
3. 所有 `XxxApiName` / `XxxIdentifier` 常量表做引用⊆定义校验；`packages/business/const/src/llm.ts` 里相关默认模型逐个核对可用性

---

## P-16 AIHubMix 补 Nano Banana 2.1 图片模型卡

> **状态（2026-12-10）**：硬编码卡已移除，改由 P-19 的 `LOBE_EXTRA_IMAGE_MODELS` 提供；`aihubmix/image.ts` 回到上游两张卡（Nano Banana 2 Lite / GPT Image 2）。保留本节作为根因判据。

- **commit**：`68c543c7eb`
- **文件**：`packages/model-bank/src/aiModels/aihubmix/image.ts`（+30 / −1）
- **上游状态**：未吸收。上游 canary（2026-12-05 抓取）的 `aihubmix/image.ts` 只有 Lite / GPT Image 2 两张卡，`IMAGE_GENERATION_MODEL_WHITELIST` 也不含 `gemini-nano-banana-2.1`。

**动机**：AIHubMix 官方接口 `GET /api/v1/models` 已上架 `gemini-nano-banana-2.1`（`types: "image_generation,llm"`），但 LobeHub 侧把它判成 chat 模型，「即刻创作 → 图片」的模型下拉里只有 3 个（Nano Banana 2 Lite / GPT Image 2 / Nano Banana 2），2.1 选不到。

**根因**（三层，缺一不可）：

1. `providers/aihubmix/index.ts` 的 `TYPE_MAP[m.types]` 只做单值精确匹配，`"image_generation,llm"` 整串查不到 → type 回落成 chat；
2. 图片模型只有两个入口 ——provider 静态卡（`aihubmixImageModels`）与 `IMAGE_GENERATION_MODEL_WHITELIST` 自动生成 `:image` 变体 ——2.1 两条都不占；
3. `ai_models` 表里该模型 `enabled=false`（远程新模型无内置卡时默认不启用），所以连聊天里默认也看不到。

**改动**：在 `aihubmix/image.ts` 追加 `gemini-nano-banana-2.1:image` 卡（置首）：`type: 'image'`、`enabled: true`、参数复用 `nanoBanana2Parameters` 并把 `resolution` 收窄为 `1K/2K/4K`（2.1 无 512）、定价按 AIHubMix 接口实值（input $1.5 /output $7.5 per M）+ Google 官方单图 $0.0336。

**为什么不用方案 B（把 id 加进 `IMAGE_GENERATION_MODEL_WHITELIST`）**：白名单是全局的，会让**所有** provider 的 `gemini-nano-banana-2.1` 都多出一个 `:image` 变体，外溢到 openai 兼容 /newapi/openrouter；静态卡只影响 AIHubMix。另外**不要只改 `TYPE_MAP` 支持逗号多值**：那会让 2.1 直接判成 image，而 `processModelCard` 对「image 但无 parameters 且 knownModel 无 parameters」的模型返回 `undefined`，模型会从列表里彻底消失（连 chat 都不能用）。

**验证**：

- 类型层面：`packages/model-bank && ./node_modules/.bin/tsc -p tsconfig.json --noEmit` 除环境缺 `vitest/globals` 类型库外无报错（该错误与本次改动无关，仓库侧未完整安装依赖）。
- 出图链路：`providers/google/createImage.ts:389` 对 `:image` 后缀做剥离；`createImage.test.ts:408` 已有 `gemini-nano-banana-2.1:image` 用例，AIHubMix 经 RouterRuntime 路由到 google 协议后走同一链路。
- 部署后需实测：图片创作下拉出现「Nano Banana 2.1」→ 生成一张图成功 → 服务端日志 model id 为 `gemini-nano-banana-2.1:image` 且上游无 404。

**rebase 风险**：低（单文件追加）。上游将来如果自带同名卡会被 git 判冲突，取舍是「保留上游卡、删本补丁」，届时删掉本段并在状态上标「已被上游吸收」。

**部署记录（2026-12-05）**：

- 推送 `release/v2.3.7`（HEAD `6adac56d1f`，含代码 commit `68c543c7eb`）→ GHA run [47505975891](https://github.com/KingDoum/lobehub/actions/runs/47505975891) success，18 分钟（09:46:40Z → 10:04:48Z）。
- 产物：`ghcr.io/kingdoum/lobehub:sha-6adac56`（digest `sha256:a983d180…`），label `revision=6adac56d1f0243ccd8b4e3eb7a3c46918bb03fa6` 与 HEAD 一致。
- 本地 tag `lobe-custom:release-v2.3.7-nb21`，`lobe-chat-db/docker-compose.yml` 的 `lobe.image` 已切换，容器 `lobe-database` 启动于 2026-12-05T10:07:42Z。
- **回退点**：`lobe-custom:release-v2.3.7-channel2`（revision `06d99ab7d4`）+ `docker-compose.yml.bak.nb21-1796464301`。
- 迁移水位 `max(drizzle.__drizzle_migrations.id) = 235`（本次只改 model-bank 数据，无迁移）。

**产物级验证**（`docker exec lobe-database grep`）：

```
/app/.next/server/chunks/packages_model-bank_src_0asp01z._.js
  Nano Banana 2.1",enabled:!0,id:"gemini-nano-banana-2.1:image",
  parameters:{...u.nanoBanana2Parameters,resolution:{default:"1K",enum:["1K",...
```

**状态**：已部署并生效。admin 于 2026-12-05 刷新「即刻创作 → 图片」下拉后目视确认「Nano Banana 2.1」已出现（与 Nano Banana 2 / GPT Image 2 并列）。端到端出图未单独验证；链路依据见上一条（`createImage.ts:389` 剥离 `:image` + 已有单测）。

**附注**：切换后容器日志出现 `No procedure found on path "subscription.getAccountCreatedAt"` / `config.getSupportAgentStatus`，源码全库 grep 无这两个 procedure，判断是浏览器缓存的旧前端 chunk 请求幽灵接口，刷新页面即可，与本补丁无关。

---

## 维护约定

1. 新增补丁 → 先在本文件登记编号、动机、验证方法，再动代码。
2. 升级 rebase → 逐条预检 `git diff v旧..v新 -- <文件>`，结果记进 `02-build-release.md`。
3. 补丁被上游吸收 → 状态改「已被上游吸收」，**不要删行**（保留历史，避免下次重复实现）。
4. **fork 自有数据库迁移使用保留高位编号 `9000+`**（当前 `9000_channel_job_recovery.sql`），不占用上游 `0xxx` 顺序号，避免每次上游新增迁移都撞文件名、快照和 journal 编号。上游迁移在 `_journal.json` 中始终排在 `9000` 条目之前；同步上游后如上游新增了迁移，需把 `9000_snapshot.json` 的 `prevId` 改指向最新上游快照的 `id`，保持快照链唯一。仅当现有数据库最后一条 `created_at` 晚于上游新迁移的 `when` 时（如本次 v2.3.10 之前的旧 0242 记录 `1797415530576`），才把这些上游条目的 `when` 调整到旧水位之后；否则保持上游原值。

---

## P-17 搜索 provider 网络级失败重试

- **commit**：（本次提交）
- **文件**：`apps/server/src/services/search/index.ts`、`apps/server/src/services/search/index.test.ts`

**动机**：自部署环境容器出网经 mihomo 代理（`HTTP(S)_PROXY` + `NODE_USE_ENV_PROXY=1`），代理出口节点短时故障时 TLS 握手立即被 RST，`fetch` 抛 `ECONNRESET ... before secure TLS connection was established`。上游 `queryWithImpl` **零重试**，一次握手失败就返回 `Web search failed because all configured providers returned errors`，前端只能看到一个笼统失败。实测 2026-12-06 20:04:57 CST 一次失败 `costTime=0`，同窗口 `aihubmix.com` 也 ECONNRESET；事后容器内 30/30 请求 200，属瞬时可恢复故障。近 7 天 38 次搜索调用失败 5 次（13%）。

**做法**：

- `SEARCH_IMPL_MAX_ATTEMPTS = 3`（原始 + 2 次重试），退避 `400ms / 800ms`。
- 只对**网络级**错误重试：错误码（`ECONNRESET` / `ETIMEDOUT` / `EAI_AGAIN` / `EPIPE` / `UND_ERR_*` 等）沿 `error.cause` 链最多查 5 层，另匹配 `fetch failed` / `socket hang up` / `Client network socket disconnected` 等文本，以及 HTTP `429` / `5xx`。
- 业务错误（401/403 等）**不重试**，避免浪费额度；`console.error` 仍只打 `provider`，不泄露上游响应体（沿用原测试约束）。

**验证**：

- 单测新增 3 例：`ECONNRESET` 一次后成功（调用 2 次）、`401` 不重试（调用 1 次）、重试预算耗尽返回最后错误（调用 3 次）。
- 线上验证：部署后用 `DEBUG=lobe-oom:web-browsing:search-service` 观察 `query retry` 日志；正常网络下不应出现，抖动时出现且随后成功。

**rebase 风险**：低（搜索服务文件独立，上游改动集中在 impls 目录）。

**部署记录（2026-12-07）**：

- 代码 commit `b9c6181c0b` → 推送 `release/v2.3.7` → GHA 构建 19.5 分钟成功，产物 `ghcr.io/kingdoum/lobehub:sha-b9c6181`，label `revision=b9c6181c0bf93e7f90b27fee077f3ea3793a1825` 与本地 HEAD 一致。
- 本地 tag `lobe-custom:release-v2.3.7-p17`；`lobe-chat-db/docker-compose.yml` 的 `lobe.image` 已切换，容器 `lobe-database` 重建（Up 12h+，48 容器全部正常）。
- **同批带上抓正文配置**（非代码补丁）：`CRAWLER_IMPLS=browserless,tavily,naive`。原因见下节「抓正文顺序」。
- **回退点**：`lobe-custom:release-v2.3.7-nb21` + `docker-compose.yml.bak.pre-p17-*`。
- 迁移水位：本次无迁移（只改 search 服务 + 环境变量）。

**产物级验证**：

```
docker exec lobe-database grep -l 'query retry provider' /app/.next/server/chunks/*.js  → 3 个 chunk 命中
docker exec lobe-database sh -c 'echo $CRAWLER_IMPLS'  → browserless,tavily,naive
```

**线上验证**：切镜像后 3 次真实搜索（LobeHub release notes / Tavily 定价 / 独立 query）全部首次成功，`costTime` 正常，日志无 `query retry`（说明正常网络不触发重试，符合设计）。jina 请求在 20 小时日志中计数为 **0**（此前每次抓取必发一次并 401）。

**未验证**：3 个单测未在本地执行（仓库依赖不完整，`vitest` 缺失），仅由 GHA 构建通过；重试路径的线上触发需等真实网络抖动，暂未复现。

## 抓正文顺序（配套配置，P-17 同批上线）

- **改动**：`docker-compose.yml` 增加 `CRAWLER_IMPLS=browserless,tavily,naive`（不改代码）。原默认链路首项是 `jina`，长期 401 且日志刷错误。
- **为什么不是 `naive` 第一**：naive 是直连 `fetch`，对 JS 渲染站只拿到壳。实测 `sspai.com/post/78961` 在 `naive,browserless,tavily` 顺序下只返回 76 字符并被判成功（阈值 100），不触发回退 ——**静默残缺比失败更糟**。
- **为什么不是 `tavily` 第一**：extract 已有额度成本，且对 CF 站点同样空结果。
- **实测结论**：`browserless` 对 JS 站内容完整（GitHub release 页 9815 字符、wiki 25864 字符），偶发 500 由 `crawlWithRetry` 兜住。`npmjs.com` / `sspai.com` 抓不到是站点反爬（Cloudflare `Just a moment...` / 前端壳），链路顺序无法解决，属上游限制，不视为缺陷。

---

## P-18 Channel 多 Agent 圆桌

- **专项文档**：[`07-channel-roundtable.md`](07-channel-roundtable.md)
- **目标**：让一个 Channel 中的多个 Agent 在命名 Thread 内自动进行有轮次上限的讨论，并由一名参与者作为主持人输出共识、分歧、未解决问题和建议。
- **状态存储**：不新增表；`channel_threads.metadata.roundtable` 保存参与者、主持人、模式、轮次、截止时间、成本上限、累计成本和结论消息 ID。
- **服务端编排**：`ChannelRoundtableService` 负责创建 Thread、发布每轮请求和主持人总结请求；`ChannelCoordinator.complete()` 在参与者或主持人结束后调用推进器。只有当前轮全部 job settled 后才进入下一轮。
- **证据优先**：圆桌首轮强制要求现场使用项目工具或网页来源，并要求在回复开头列出 `Evidence checked`；知识库只作为线索。圆桌 turn 额外注入 `lobe-local-system`，普通 Channel 不受影响。
- **硬限制**：最多 6 轮、最长 120 分钟；可选美元成本上限。超时或超预算进入终态，不再排队。停止时先写 `stopped`，再取消 Thread 内开放 job，晚到回调不能复活讨论；只有发起人或频道管理员可以停止。
- **幂等**：每轮和总结使用确定性的 `requestKey`；重复 completion callback 不会重复创建 job。
- **UI**：频道主输入框 “更多操作” 提供 “开始圆桌”；创建后打开 Thread。Thread 顶部显示状态、轮次、主持人、成本和排队 / 运行中 / 已回复 / 失败 / 已停止计数，并向发起人或管理员提供停止操作。总结回复带 “圆桌结论” 标记。
- **验证**：
  - `apps/server/src/services/channel/ChannelRoundtableService.test.ts`
  - `src/features/Channels/Roundtable/form.test.ts`
  - 既有 `ChannelCoordinator.test.ts`、`ChannelMessage.test.tsx`、channel repository `view.test.ts`
  - 定向测试 `5 files / 50 tests passed`；Lobe Design lint `0 FAIL / 0 WARN`。
  - 真实产品验收 4 pass / 1 blocked / 0 fail：入口、Thread 持久化、进度与停止、请求标记通过；主持人 synthesis 因本地 `InvalidProviderAPIKey` 阻塞。
  - 验收：<https://lobe.113096.xyz:4443/acceptance/803f0ec2-479c-455b-8b20-d10460dfd379>
  - 全仓 `type-check` 仅剩仓库原有 3 个无关错误（`userMemory` 两处、connector GitHub 一处）。
- **部署记录（2026-12-07）**：
  - GHA run `47766320236`，commit `f46d1d6dd1a60e2b7192a8cd0b01ca1bc28d6cb4`，Docker job 18m16s success。
  - 生产镜像 `lobe-custom:release-v2.3.7-roundtable-f46d1d6`，label `org.opencontainers.image.revision=f46d1d6dd1a60e2b7192a8cd0b01ca1bc28d6cb4`。
  - Docker 从旧提交 `b9c6181c0b` 切换后，未认证调用 `channel.startRoundtable` 返回 `401 UNAUTHORIZED`，不再返回 `No procedure found`。
  - 迁移水位保持 `235`；备份为 `backups/lobe_pre_roundtable.20261207_160430.dump`。回退镜像保留 `lobe-custom:release-v2.3.7-p17`。
  - 证据优先版本：GHA run `47785394194`，commit `59161c92fe9b80926efcb62f371acbd277dddd20`，镜像 `lobe-custom:release-v2.3.7-evidence-59161c9` 已部署；备份 `backups/lobe_pre_evidence.20261207_171600.dump`。
- **rebase 风险**：中。核心落在恢复后的 Channel 模块和 `ChannelCoordinator`，升级时需重跑上述测试。

---

## P-19 图片模型卡改由环境变量声明（取代 P-16 的硬编码卡）

- **文件**：
  - 新增 `apps/server/src/globalConfig/extraImageModels.ts`
  - 修改 `apps/server/src/globalConfig/genServerAiProviderConfig.ts`
  - 修改 `packages/model-bank/src/index.ts`（根导出图片参数 preset）
  - 修改 `packages/model-bank/src/aiModels/aihubmix/image.ts`（删掉 2.1 与 3 的硬编码卡，回到上游两张）
  - 新增测试 `apps/server/src/globalConfig/__tests__/extraImageModels.test.ts`、`extraImageModels.integration.test.ts`
- **状态**：代码已改，待构建部署

**动机**：上游每出一张新出图模型，旧做法都要改 `aihubmix/image.ts` + 重建镜像（P-16 一趟约 18 分钟）。改成一个环境变量后，新增模型只需改 env + 重启容器。

**为什么现成机制不够**（三条，均已核对源码）：

1. `AIHUBMIX_MODEL_LIST` 只控制启用 / 禁用，`src/utils/server/parseModels.ts` 的语法支持 `id=显示名` 与 `id<上下文:reasoning:vision:fc:file:video:search:imageOutput>`，**不能指定 `type`，也不能带 `parameters`**；
2. `IMAGE_GENERATION_MODEL_WHITELIST` 是硬编码 `as const`，且派生卡只带 `CHAT_MODEL_IMAGE_GENERATION_PARAMS`（prompt + imageUrls），没有分辨率 / 画幅；
3. 图片页数据源是 `enabledAiModels`（`src/store/aiInfra/slices/aiProvider/action.ts` 的 `getImageModelList`），它按 `type==='image'` 过滤，而该列表由 `packages/database/src/repositories/aiInfra/index.ts` 的 `fetchBuiltinModels` 从 `providerConfigs[provider].serverModelLists` 合并得出 —— 所以注入点是 `genServerAiProviderConfig`，不是 runtime 的 `postProcessModelList`。

**机制**：

```bash
LOBE_EXTRA_IMAGE_MODELS='[{"provider":"aihubmix","id":"gemini-nano-banana-3","displayName":"Nano Banana 3","preset":"nanoBanana2","resolution":["1K","2K","4K"],"releasedAt":"2026-12-08","pricePerImage":0.0336}]'
```

- `id` 写**上游模型 id**（不带 `:image`）；卡注册为 `<id>:image`，出图运行时再剥离后缀。
- `preset` 可选 `nanoBanana` / `nanoBanana2` / `nanoBanana2Lite` / `nanoBananaPro` / `gptImage2`，默认 `nanoBanana2`；`aspectRatio` / `resolution` 可覆盖。
- `pricePerImage` 简写生成 `{ approximatePricePerImage, units: [] }`；需要细项时直接给 `pricing`。
- 解析结果按 raw 值缓存，JSON 非法时 `console.error` 并降级为空列表，**不会阻断启动**。

**两处必须守住的边界**：

1. `enabledModels === undefined` 表示 "没有允许清单、全部启用"。此时**不能**追加，否则会把 provider 变成 "只启用这一张图"。代码只在 `enabledModels` 已存在时追加。
2. 参数 preset 表必须**惰性求值**：`genServerAiProviderConfig.test.ts` 里 `vi.mock('model-bank')` 是完整 mock，模块顶层展开 `gptImage2Schema` 会在 import 阶段直接抛 `No "gptImage2Schema" export`，把无关测试全部带挂。

**验证**：

- `vitest run apps/server/src/globalConfig/__tests__/extraImageModels.test.ts`：7 passed（解析、后缀去重、非法项跳过、非法 JSON 降级、缓存）。
- `vitest run apps/server/src/globalConfig/__tests__/extraImageModels.integration.test.ts`：5 passed（并入 `serverModelLists`、`enabledModels` 为 undefined 时不动、已有清单追加、`serverModelLists` 为 undefined 时仍生效、内置卡同 id 不重复）。
- `vitest run apps/server/src/globalConfig/genServerAiProviderConfig.test.ts`：12 passed（未破坏既有行为）。
- 类型：全量 `tsc -p apps/server/tsconfig.json` 在当前设备 OOM（4GB heap，机器剩余约 8GB），改用最小依赖图 `files` 定向检查 → 零错误；`packages/model-bank` 的 `tsc` 对本改动文件零错误。**本地未跑全量 type-check，以 CI 构建为准。**
- `oxlint` 在当前设备报 `Illegal instruction`（CPU 指令集不兼容），本地未跑 lint，以 CI 为准。

**rebase 风险**：低。主体是新增文件；`genServerAiProviderConfig.ts` 只加一段合并逻辑；`aihubmix/image.ts` 删到与上游一致，反而减少冲突面。

**回退**：删掉 `.env` 里的 `LOBE_EXTRA_IMAGE_MODELS` 并重启容器即可回到 "无 env 卡" 状态；代码回退只需 revert 本补丁 commit。

## P-20 移动端频道列表页与「Agent 之间」只读

**动机**：上游恢复 Channel 功能后，移动端只有 `/channels/:channelId` 单页（P-15 之后补的），没有列表入口 —— 手机上要看频道只能记 URL 或从别处绕；而 `list()` 用 `isNull(agentPairKey)` 把「Agent 之间」的对话整个排除，这些内容在两端都看不到归属。频道与线程的真实层级在 `channel_threads`（`channels` 表没有 parent 字段），列表不展示线程就表达不出归属关系。

**改动**：

- `packages/database/src/repositories/channel/index.ts`：`list()` 增加可选 `options.includeAgentPairs`，默认 `false`。where 写成 `...(options.includeAgentPairs ? [] : [isNull(channels.agentPairKey)])` 展开，默认路径与改前逐字同参。
- `packages/types/src/channel.ts` / `apps/server/src/routers/lambda/channel.ts` / `src/services/channel.ts`：可选字段与可选入参透传，桌面调用点不改。
- `src/features/Channels/ChannelListPage.tsx`（新）：按「频道 / 同事 / 单个 Agent / Agent 之间 / 已归档」分组；过滤用户主动隐藏的频道；行内可展开线程，标题走 `threadTitle`（`metadata.title` 缺失时回退根消息）。
- `src/routes/(mobile)/channels/index.tsx`（新）与 `src/spa/router/mobileWorkspaceRoutes.tsx`：`/channels` 从 redirect 改为列表页；项目内频道复用同一页面，裸 `/project/:id/channels` 仍回项目首页。
- `src/features/Channels/ChannelConversation.tsx`：`agentPairKey` 频道只读。服务端对这类频道 `targets = []`，@ 不会唤醒任何 Agent，留着输入框只会让人以为已经发出去了。
- `src/routes/(mobile)/_layout/NavBar.tsx` / `src/hooks/useMobileNavigation.ts`：底部「频道」标签，受 `enableChannels` 控制。

**验证**：

- `vitest run src/spa/router/mobileRouter.test.tsx src/spa/router/mobileRouter.parity.test.ts`：38 + 447 全过，含项目内频道落到 `:channelId` 且不再是 redirect。
- `vitest run src/store/channel src/spa/router/channelDataLoader.wiring.test.ts` 等 19 个测试文件全过。
- 类型：`tsrs -p tsconfig.type-check.json`，本补丁文件零错误；全仓库 46 个错误为既有依赖冲突（csstype 3.2.3/3.2.4、katex 缺失、mermaid 类型），与本补丁无关。
- `oxlint` 在当前设备报 `Illegal instruction`，本地未跑 lint，以 CI 为准。
- **未做**：构建与真机验证。五个分组、只读提示、底部标签高亮均只在代码层验证过。

**rebase 风险**：低 - 中。`mobileWorkspaceRoutes.tsx` 是本仓库自己新增的文件；`ChannelRepository.list()` 的签名变化是加可选参数，上游改这个方法时需手动合并 where 条件。

**回退**：revert 本补丁 commit。`list()` 的默认值保证桌面不受影响，所以回退只影响移动端列表与只读。

## P-21 频道协作策略统一层与结构化交接（二期 P0/P1）

- **文件**：`packages/database/src/repositories/channel/policy.ts`（新）、`policy.test.ts`（新）、`discussion.ts`、`replyMentions.ts`、`execution.ts`、`invite.ts`、`resumeDiscussion.ts`、`channel/index.ts`、`packages/prompts/src/chains/channel.ts`（+test）、`apps/server/src/services/channel/ChannelCoordinator.ts`、`__tests__/replyMentions.test.ts`、`__tests__/invite.test.ts`

**动机**：协作策略散落在 `discussion.ts` 与 `replyMentions.ts`，各自读 `channels.metadata`，没有单一解析入口；协调者只能逐频道写死 `inviterAgentId`；提示词没有交接语义；某 Agent 的回复答了别人的提问却没 @ 时，提问者拿不到答案，也没有任何确定性补偿。`proactiveCollaboration`、`autoWrapUp`、`handoffDetection` 三个字段在基线源码中零命中 —— 本期是从零新增，不是补默认值。

**改动**：

1. `policy.ts`：唯一策略解析入口，优先级 **频道 metadata → 服务端环境变量 → 代码默认值**。布尔项显式 `false` 覆盖全局 `true`；无效 / 越界值回退默认（hop 1–50 夹取，时长 ≤240、任务数 ≤200，沿用原 `positive()` 语义）；`discussionEnabled` 沿用原排除判据（`agentPairKey` / 单 Agent / `peerUserId` / `projectId` 不启用）。环境变量 `CHANNEL_MAIN_FIRST`、`CHANNEL_MAX_MENTION_HOPS`、`CHANNEL_MAX_DISCUSSION_TASKS`、`CHANNEL_MAX_DISCUSSION_MINUTES`、`CHANNEL_STOP_REPEATED_QUESTIONS`、`CHANNEL_DEFAULT_COORDINATOR_AGENT_ID`、`CHANNEL_HANDOFF_DETECTION` 直接读 `process.env`（`packages/database` 不能依赖 `@lobechat/env`；测试可注入第二参数）。
2. 默认协调者：`advance`、`settleDiscussion`、`inviteExpert` 统一走 policy；环境变量的默认协调者**只在已是活跃成员时生效**，频道 metadata 显式 `null`/`''` 关闭；不授予成员资格，权限、人数上限、工作区校验原样保留。
3. 提示词：`collaborationHint` 写入交接语义（有效 @ 才唤醒、完成后 @ 原发起人、新证据可再 @、同任务不重复催促、自然结束、收口期不重开、不凭问号 / 第二人称推断责任人）；新增 `channel_handoff` 块注入 `requesterType/requesterName/coordinatorName/currentHop/maxHops/remainingHops/discussionMode`，全部取自真实消息与成员记录。
4. `handoffDetection`（默认关闭）：窄口径补唤醒 —— 仅当回复 `replyToId` 指向的消息由 Agent 发出、该消息 @ 了本人、本人回复未解析出任何有效 @、仍在同一讨论预算内时补一次唤醒，审计 `handoff_detected`；`deliver` 冲突即忽略，重试幂等；私聊、项目、线程与收口消息都不触发。
5. `resumeDiscussion` 回溯议题根的深度改用频道 hop 预算（原固定 3），旧版 "审计第 4 跳" 标记保持不变。

**验证**：

- `vitest run src/repositories/channel/policy.test.ts`：10 passed
- `vitest run src/repositories/channel/__tests__/replyMentions.test.ts`：22 passed（新增 2 条 handoff 用例）
- `vitest run src/repositories/channel/__tests__/invite.test.ts`：5 passed（新增 1 条全局默认协调者用例）
- `vitest run src/chains/channel.test.ts`：33 passed（新增 2 条）
- 频道仓储全量 `vitest run src/repositories/channel`：83 files / 705 tests，698 passed；5 failed 里 3 条是并行超时（串行重跑通过），2 条（`displayTitle`、`viewLock`）在 stash 后的 HEAD 基线上同样失败 → 既有问题。
- `tsrs --noEmit -p tsconfig.type-check.json`：全仓 46 个错误全部是前端 csstype 版本漂移等既有问题，本补丁文件零错误。
- `oxlint` 在本机报 `Illegal instruction`；本机无 `bun`，`bun run check` 无法执行，改为直接跑 vitest /tsrs，以 CI 为准。
- **未验证**：AC07–AC11 等模型行为 —— 提示词已写入，但未用真实对话验收。

**rebase 风险**：中。`policy.ts` 为新增；`discussion.ts` / `replyMentions.ts` / `execution.ts` 是上游活跃文件，冲突集中在 `budgets()`、`channelMentionHopLimit()`、`recordMentions()`；`ChannelCoordinator.dispatch()` 参数由位置参数改为 options 对象，rebase 时需手工合并调用点。

**回退**：不设任何 `CHANNEL_*` 环境变量、频道 metadata 不写新字段时，policy 解析结果等于原代码常量，行为与上游一致；`handoffDetection` 默认关闭；删除 metadata 字段即回默认。无需数据库迁移。

## P-22 频道协作二期返工（Codex 审计 BUG-01～BUG-10）

- **文件**：`packages/database/src/repositories/channel/{policy,execution,discussion}.ts`、`policy.test.ts`、`__tests__/replyMentions.test.ts`、`packages/prompts/src/chains/channel.ts`(+test)、`apps/server/src/services/channel/ChannelCoordinator.ts`、`docs-fork/09-channel-collaboration-phase2.md`

**动机**：Codex 对 P-21 的审计发现 7 条实质缺陷，其中 3 条严重：补唤醒与收口顺序颠倒、补唤醒丢失 hop 计数、补唤醒绕过时间 / 任务 / 重复预算。

**改动**：

1. 顺序：补唤醒判定移入 `recordMentions`，在 `settleDiscussion` 之前完成；补唤醒成功后不再收口，避免 CEO 先总结、专家又被唤醒。
2. 计数：`mentionHops` 写入条件加入 `handoff`，补唤醒后的下一跳仍按预算停止。
3. 预算：补唤醒复用 `discussionStop(root, 1)`，与显式 @ 同一条时间 / 任务 / 重复检查。
4. 判据收紧：父消息必须只 @ 当前回复者一人；广播、致谢类多地址消息不再补唤醒（仍无法区分致谢，故默认关闭）。
5. 隔离：排除频道（Agent 之间 / 单 Agent / 私聊 / 项目）不再读取环境层，`handoffDetection` 强制 false。
6. 注入：`channel_handoff` 只在 `discussionEnabled` 且主时间线、非 share、非圆桌时注入；Thread 不再出现与真实预算不符的跳数。
7. 收口：`discussion.ts` 与 `channel_discussion_wrapup` 都改为六项输出，并禁止造共识、要求标注证据不足。
8. 预算校验：环境层严格区间（30–240 / 40–200 / 1–50），越界回退默认；频道 metadata 保留历史小预算。
9. 投递证据：补唤醒改为插入后回查 `channel_jobs` 行，`deliver` 的返回值不再当作成功证据。

**验证**：`policy.test.ts` 12 passed、`replyMentions.test.ts` 27 passed、`invite.test.ts` 5 passed、`channel.test.ts` 33 passed；`tsrs` 本补丁文件零错误。

**仍未验证**：AC07–AC11 的模型行为、AC12 的五分支同时结束场景。

**rebase 风险**：中。`recordMentions` 与 `detectMissedHandoff` 是上游 `execution.ts` 的活跃区域，冲突时以「先补唤醒、后收口」的顺序约束为准。

**回退**：`handoffDetection` 默认关闭；不配置 `CHANNEL_*` 时策略解析等于原常量。

## P-23 Codex 按需读取 LobeHub 技能库

服务端分发 Codex 对话时，`apps/server/src/services/aiAgent/pipeline/heteroDispatch/prepare.ts` 通过 `codexSkills.ts` 将当前助手启用和本轮点选的库技能列入上下文。显式禁用优先，共享访客跳过。按本轮点选优先列出至多 40 条，每条描述至多 400 个字符，正文和附件通过 `lh skill` 按需读取。技能库查询失败时聊天继续。

升级后运行 `prepare.parallelReads.test.ts`。在已连接设备的本人对话中启用 skill-creator，要求把周报流程做成技能，检查调用记录是否按库内 ID 读取正文，再确认禁用后新对话不再列出该技能。检查设备派发、沙箱和恢复分支是否仍携带 `agentSystemContext`。仅覆盖服务端分发路径。

## P-24 原生 Agent 会话内切换设备

原生 Agent 在 `auto` 模式下可以保持一个会话，通过现有 `activateDevice` 在设备间切换。显式设备、topic 固定设备、工作区固定策略、分享访客和外部 Bot 不获得该能力。

**文件**：`packages/types/src/agent/{agencyConfig,executionTargetRules}.ts`、`src/helpers/executionTarget.ts`、`apps/server/src/services/aiAgent/pipeline/toolDiscovery/devicePlan.ts`、`apps/server/src/services/aiAgent/pipeline/approvalResume.ts`、`apps/server/src/services/agentRuntime/HumanInterventionHandler.ts`、`apps/server/src/services/agentRuntime/AgentRuntimeService/{resolveActivatedDeviceContext.ts,executeStep/prepare.ts}`、`apps/server/src/modules/AgentRuntime/adapters/{ServerToolTransport.ts,refreshDeviceTools.ts}`、`apps/server/src/services/toolExecution/{builtin.ts,serverRuntimes/remoteDevice.ts}`、`packages/agent-runtime/src/executors/{batchLanes,humanApprove,tool,toolPersistence}.ts`、`packages/agent-runtime/src/transport/tool.ts`、`packages/builtin-tool-remote-device/src/{ExecutionRuntime/index.ts,manifest.ts,systemRole.ts}` 及对应测试。

**改动**：

1. `ExecutionPlan` 增加 `deviceSwitching: 'allowed'`。只有第一方原生 Agent 的未固定 `auto` 计划会得到该标记；已路由设备因此可以保留后续选择能力，其余既有锁定规则不变。
2. `activateDevice` 仍作为唯一切换入口。成功结果同时保存目标设备的平台、实时系统信息和默认目录；下一模型步骤据此替换 `binding.device` 与设备池范围，不再把首台设备的目录或系统信息带到另一台设备。
3. 设备选择在模型步骤边界生效。同一批工具调用里，选择设备之后的调用不再并发落到旧设备或新设备，而是返回明确结果，要求模型下一步重新发起。失败的选择同样形成边界，禁止静默回落到旧设备。
4. 需要审批的调用保存批准时的设备、设备池范围和目录。恢复时按该快照派发；设备离线或权限不再允许时由网关拒绝，不会改投当前设备。普通调用仍读取本步骤绑定。
5. 设备工具规则只在计划允许时保留选择器；内置执行器在锁定计划上再次拒绝 `activateDevice`，避免模型绕过工具发现权限。

**验证**：

- 计划与权限：`executionTargetRules.test.ts` 5 passed、`executionTarget.test.ts` 113 passed、`devicePlan.test.ts` 12 passed、`index.branches.test.ts` 40 passed、`execAgent.deviceToolPipeline.test.ts` 26 passed；覆盖可切换、显式请求、固定策略、分享访客、外部 Bot 与 topic 固定设备。
- 运行时：`tool.batch.test.ts` 29 passed、`executeStep.test.ts` 与 `HumanInterventionHandler.test.ts` 所在回归组 46 passed、远端设备执行测试 11 passed；覆盖同批调用隔离、已路由计划换设备后刷新目录、审批调用保存目标，以及切换结果携带实时系统信息。
- 类型：`pnpm exec tsrs --noEmit -p tsconfig.type-check.json --checkers 4` 通过。
- Lint：本机 `oxlint` 以 `Illegal instruction`（退出码 132）退出，未得到有效 lint 结果；当前环境也没有 `bun`，因此未运行 `bun run check`。
- 未验证：当前工作区没有两台已连接设备，尚未完成真实 `nas → work → nas` 产品实测与验收证据；以上结果证明协议和状态边界，不替代双设备验收。

**首轮返工（独立审计退回项）**：

1. 设备激活记录同时带有本轮 `operationId`，步骤准备只采用本轮的最近一次激活，上一轮记录不能覆盖本轮初始路由。
2. 激活上下文重新查询设备在线状态、权限池和实时系统信息，并按主题、设备及 Agent 配置解析默认目录。切回 NAS 时恢复配置目录，不采用守护进程当前的临时目录。
3. 在线设备无法返回系统信息时，激活和步骤恢复均按不可用处理。步骤准备清除旧设备绑定，工具刷新移除该设备的执行工具，只保留可在下一步重新选择设备的选择器。
4. 设备工具按本步骤已核验设备的实时能力重建。支持的工具在切换后保留或加入，不支持的工具在模型调用前移除；本地工具不因目标类型是 `auto` 被误删。
5. 进入审批时为每个待批调用保存设备、权限池和目录。批准、批量恢复和运行时继续执行都按该调用的快照选择目标；设备后来离线或失去权限时保留原目标交给网关拒绝，不改投当前设备。
6. 同批设备选择后的调用统一携带框架级 “派发前阻止” 标记。运行时不调用工具、不计重试和费用，但仍生成明确结果，要求模型在下一步重新调用。

返工回归分别位于 `resolveActivatedDeviceContext.test.ts`、`executeStep.test.ts`、`refreshDeviceTools.test.ts`、`humanApprove.test.ts`、`HumanInterventionHandler.test.ts`、`execAgent.resumeApproval.test.ts`、`resolveRunActiveDeviceId.test.ts` 与 `tool.batch.test.ts`。刷新测试先复现了本地工具被误删，再修正规则并提供 “切换保留” 和 “目标不可用时保留选择器” 两个用例。

**返工复测**：服务端六个相关测试文件 70 passed；`packages/agent-runtime` 的审批与批次测试 40 passed；`packages/builtin-tool-remote-device` 12 passed；仓库级 `tsrs` 类型检查通过。`oxlint` 仍以 `Illegal instruction`（退出码 132）退出，当前环境缺少 `bun`，未得到 lint 结果。真实双设备与部署后验收仍未执行。

**第二轮返工（独立复审三项 P1）**：

1. 审批恢复只采用数据库里该工具消息保存的原始快照。快照读取异常、设备运行缺少可信绑定、或快照的 `toolCallId` 与待批准调用不一致时均保持待审批状态，不写批准结果，也不派发；不再回退到 `pendingToolsCalling` 或当前设备。连续审批仍逐条读取各自快照，原设备离线时保留原目标交给网关拒绝。
2. 未记录 `boundDeviceId` 的话题不再凭同平台绝对路径沿用旧目录。回到 NAS 时，话题残留的 `/srv/work` 不会覆盖目标设备配置的 `/vol1/1000/docker`。
3. 初始设备系统信息快照保留实时上报的 `supportedTools`，首个模型步骤不会误删原设备支持的 AUV。设备能力刷新继续遵守 `forceFinish`、步骤工具名白名单、禁用插件和 `deviceLocked`，不会在过滤后重新加回受限工具。

修复前将上述三个实现临时恢复到 `HEAD` 验证，三个新增反例分别以 `'/srv/work' !== '/vol1/1000/docker'`、快照异常仍返回 `human_approved_tool`、初始快照缺少 `supportedTools` 失败；恢复修复后三例通过。完整回归为服务端 7 个文件 105 passed，`packages/agent-runtime` 的审批与批次测试 2 个文件 40 passed，`git diff --check` 通过。仓库级 `tsrs` 本次因环境中两份 Drizzle 类型实例产生无关报错（退出码 2），涉及本轮改动的路径没有诊断；`oxlint` 仍以 `Illegal instruction`（退出码 132）退出。真实双设备与部署后验收仍未执行。

**最终裁决修正**：

1. 单次与批量审批恢复都在落库前校验设备工具的可信快照；`deviceBinding.deviceId` 缺失时直接拒绝，不进入批准写库或执行上下文。原地审批、恢复上下文和最终工具载荷共用同一解析入口。
2. 共享目录解析恢复原行为，继续服务异构 Agent 的历史未绑定设备话题；只有原生 Agent 的中途切换上下文显式要求 `topicDeviceId` 精确匹配。
3. `disableLocalSystem` 随操作创建写入 `principal.policy` 冻结快照，并从 `execAgent` 透传到运行时；动态设备工具刷新同时遵守该权限与本步骤白名单，禁用后切换设备不会重新加入 local-system 或 AUV。

补齐了单次 / 批量缺失绑定、异构历史目录兼容和禁用本地工具后切换设备的反例。修复前对应 5 项断言全部失败；修复后同一组通过，服务端 8 个相关文件 112 passed，`packages/agent-runtime` 的审批与批次测试 40 passed，Prettier 与 `git diff --check` 通过。仓库级 `tsrs` 仍受环境中的重复 Drizzle 类型实例影响退出 2，本次涉及路径没有诊断；`oxlint` 仍以 `Illegal instruction`（退出码 132）退出。真实双设备与部署后验收仍未执行。

**rebase 风险**：中。`ExecutionPlan`、工具调用载荷与运行时批次执行属于共享契约；冲突时须保留 “设备选择只在步骤边界生效、审批调用固定原目标” 两条约束。

**回退**：删除 `deviceSwitching` 的生成即恢复全部运行锁定到单台设备；已有显式设备、访客和 Bot 路径不依赖新行为。

## P-25 频道运行主动创建普通线程

`lh channel create-thread` 在 `adb0bf41f8` 已有客户端与业务实现，但缺少对应的操作令牌路由，自动开场成功也无法证明此入口可用。

- `apps/server/src/routers/lambda/channelHistory.ts` 注册 `channel.startThread`，要求活动运行的 `channel:message` 权限。频道和发起人来自运行上下文，调用 `ChannelThreadService.createThread`，按运行与请求键去重。先校验补入成员名后的消息长度，再发静默根消息。两次发送仍可能因中途失败而部分完成，重试保留原参数及请求键。
- `apps/cli/src/api/channel.ts` 区分缺失特定路由和整个频道接口不可用。设备侧先用运行附带的 CLI 查看 `man channel create-thread`。缺命令时可在可信仓库根目录使用 `bun apps/cli/src/index.ts man channel create-thread` 核对源码版。不要替换运行中设备的全局程序。
- 验证覆盖 `channelHistory.test.ts`、`ChannelThreadService.test.ts`、CLI 的 `api/channel.test.ts` 与 `commands/channel.test.ts`；客户端缺路由模拟断言只执行一次 `channel.startThread` 和一次能力探针，不自动重发写操作。在独立验收环境以用户请求启动频道运行，核对首次创建只唤醒目标成员、同运行同键重试返回同一线程、转派请求不能继续开线程。另按 [项目线程说明](10-channel-project-threads.md) 验证三角色交接。普通线程不会自动获得项目阶段。
- 升级时检查 `packages/business-server/src/lambda-routers/channel.ts` 仍导出真实路由，并核对上游是否已提供同名过程。保留用户手动建空线程的 `channel.createThread`。无迁移。

## P-26 定制 CLI 自动分流、独立打包与用户级安装

NAS 上 Agent 继续调用 `lh`，只在具备会话标识的 zsh 中把明确列出的频道写命令和帮助切到用户目录的 `lh-custom`；其他命令继续走官方全局 `lh`。该补丁不修改全局程序、登录态、PATH 或服务启动配置。

- `scripts/lh-custom/agent.zsh` 在加载和每次调用时检查 `LOBEHUB_AGENT_ID`、`LOBEHUB_OPERATION_ID`，用隔离的数组匹配固定命令清单。清单缺失、损坏或校验器无输出时阻止频道操作；命中入口缺失、不可执行或为目录时返回非零。写命令只启动一次并原样透传参数、标准流和退出码。
- `channel-commands` 是唯一命令清单，`validate-command-list.sh` 校验摘要。`pack.sh` 只从干净提交打包已构建产物，固定 Node 下限和 pnpm 完整性版本，检查归档白名单、运行时版本、依赖和手册，生成 tgz 与 `SHA256SUMS`。无原生二进制的 JavaScript 依赖（`shell-quote`、`ws`）强制打入 CLI 单文件；手动工作流在无 `node_modules` 的临时目录验证嵌入式入口，再于源码外生成并冻结本次构建锁，记录锁摘要、完整提交号、包版本和七组帮助 / 手册检查。
- `install.sh` 用 GitHub API 完整分页并核对 `total_count`，校验手动成功运行、可信工作流、目标提交、唯一 artifact 名及 GitHub 计算的 zip 摘要；验证包内容、Node 版本和安装后的运行时、七组帮助 / 手册后才原子替换 `~/.local/bin/lh-custom`。`rollback.sh` 可在当前版本损坏时恢复保存的链接或文件，受管归属按原始链接与安装记录独立判断，即使整个旧 release 目录缺失也不降级为可变来源；受管目标先验路径和有效 SHA 再执行，记录或 SHA 不可核实时不接受同路径新文件。普通源码启动器的版本漂移会明确警告；首次安装无旧入口时要求先关闭分流再显式移除。
- 文件：`scripts/lh-custom/{agent.zsh,agent.test.zsh,channel-commands,validate-command-list.sh,pack.sh,pack.test.sh,verify-artifact.mjs,install.sh,install.test.sh,rollback.sh}`、`.github/workflows/build-custom-cli.yml`、`apps/cli/src/api/channel.test.ts`、[开发与兼容说明](12-custom-cli-agent-routing.md)。
- 本地验证：M1 分流、M2 打包和 M3 安装回退测试均使用临时 HOME、临时 Git 仓库和合成 artifact。2026-12-26 已在 `release/v2.3.11` 的提交 `263faa7a5d42` 上完成真实 Actions 构建，运行 `51887835857` 产出并安装 `lh-custom-263faa7a5d42`，NAS 入口和频道手册验收通过。后续上游升级仍需重复核对 artifact 提交号与分流清单。
- 回退：先在 zsh 撤销 `lh` 函数并停止加载 `agent.zsh`，再运行 `rollback.sh`；无旧入口的首次安装必须传 `--routing-disabled`。历史 release 目录保留用于再次回退，官方 `lh` 不需恢复。2026-12-26 的当前入口指向提交 `263faa7a5d42`，上一版本仍保留在用户 release 目录中。
- Rebases 风险：中。同步上游时重点核对频道子命令、二进制入口、构建产物资源、Node 要求、手册生成、`.github/workflows/build-custom-cli.yml` 的 artifact 布局及 P-25 路由；更新清单摘要、产物白名单和安装器元数据校验时须同步模拟测试。

## P-27 自治 2.0

基于 `release/v2.3.10` 的 `1872e0a496`，开发分支 `feat/autonomy-v2`，默认关闭，未部署。增加执行监督、独立验收与返工、经验检索、频道归并、首页和桌宠整合。迁移 `9002_autonomy.sql` 为增量表和索引。升级时重点复核运行时创建与完成钩子、频道权限和后台扫描入口。详见 [架构与回滚](./14-autonomy.md) 和 [逐项验收](./14-autonomy-acceptance.md)。

## P-28 撤销 Codex 个人记忆专属续聊协议（2026-12-26，源码未部署）

- 仅撤销 `263faa7a5d` 的私有恢复逻辑。NAS 官方 `lh` 0.0.337 不接受 `--memory-resume`。服务端不再生成、匹配或保存指纹；旧绑定仅作清理。可读个人记忆时新建原生会话，CLI 保留隐私脱敏；普通续聊、子线程隔离、记忆权限、团队学习和频道逻辑不变。不迁移历史数据。
- 独立配置：NAS Codex 助手关闭个人记忆，因 Codex 0.177.3 在 `exec resume` 后拒绝 `--profile`，以 `-c features.apps=false` 等价替代仅关闭 apps 的 `--profile p0-codex-lite`，不改官方适配器。原话题连续三次回复并核实同一原生会话；单次新会话成功不能验证 resume。
- 回归：服务端并发准备、会话持久化及 CLI 隐私、分发、MCP 生命周期共 53 项通过。后续发布先确认服务端不再发私有参数，再考虑 CLI。源码回退仅反向应用本次差异，勿整体回退频道提交；恢复旧参数会重现续聊错误。

## P-29 New API 的 SenseNova U1.6 Lite 文生图（2026-12-30，源码未部署）

`lh gen image` 显式传入 `newapi/sensenova-u1.6-lite` 可以生成图片，聊天工具查询参数却报 `ImageModelNotFound`。P-19 会追加 `:image`，把 OpenAI 兼容请求送往聊天接口。商汤文生图使用原始 ID 和 `/v1/images/generations`。

- `packages/model-bank/src/aiModels/newapi.ts` 定义尺寸、输出格式和水印。`packages/model-runtime/src/providers/newapi/index.ts` 在刷新模型时补齐类型和参数。保留账号启停选择，首次使用需在 New API 下启用该图片模型。不要将其指定为对话模型。
- `packages/database/src/repositories/aiInfra/index.ts` 读取时纠正旧聊天类型，不改库。`apps/server/src/routers/lambda/image/{index,utils}.ts` 仅为此组合兼容原有 CLI 参数。不支持参考图编辑，未更改计费策略。
- 验证时在隔离环境启用该模型，调用聊天内置工具 `getImageModelParameters` 和 `generateImage`，明确指定供应商及原始 ID。核对聊天卡片、最终回复、批次和下载尺寸，再复测 CLI 的 `output_format`、`response_format`、`self_correction`。禁用后应无法通过聊天工具选中该模型。回滚代码无需数据迁移。

### P1 账号默认生图模型

部署本补丁并启用商汤图片模型后，在目标账号使用 `lh user preferences --data '{"defaultImageModel":{"provider":"newapi","model":"sensenova-u1.6-lite"}}'`，刷新生图页。该命令合并个人偏好，跨工作区使用当前账号各自可见的模型列表。旧版服务端可能静默丢弃新字段，须核对偏好回读和实际批次。撤销时用 `lh user preferences --data '{"defaultImageModel":null}'` 并刷新。回滚版本前先清除偏好，无需数据库迁移。

- 聊天生图工具与 CLI 保留显式参数。业务路由未接管且参数不全时，以账号偏好补齐相符的请求。若偏好组合不可用，计费、入队前拒绝，不自动改用同名模型或其他供应商。访客沿用托管模型范围。未设置偏好时保留原默认规则。
- 生图页初始化时账号偏好优先于设备历史，仍能手动更换。对话模型、助手提示词和系统默认值不变。设置生图偏好不能保证网关免费。
- 隔离验收需分别核对已配置和未配置账号、单独指定模型、完整显式指定、停用模型、手动切换及重置偏好。检查生成批次的供应商和原始模型 ID，停用时确认无计费、无新批次。

## P-30 Channel ACK 策略与异常确认过滤（2026-12-30，待部署）

- Channel 级新增 ACK 策略：自动判断、仅用户发起、仅预计至少一分钟的任务、关闭。关闭策略仍执行正式回复和任务交接。按任务时长判断由开场模型估计，不是运行时计时器。
- 开场消息规范化丢弃独立 schema 字段、布尔值、JSON 残片和畸形工具参数，保留合法自然语言确认。无需 ACK 的线程内任务直接开工，不调用合成开场模型。
- 设置界面与 API 支持该策略。策略只读取 Channel 配置，不读取成员配置覆盖。
- 验证：相关 Vitest 4 个文件 54 项通过；涉及 TypeScript 文件定向 oxlint 通过；频道设置 lobe-design 检查 0 FAIL、0 WARN。NAS 未运行全仓类型检查，真实界面与生产行为待部署后验收。
- 文件：`apps/server/src/routers/lambda/{channel.ts,__tests__/channel.wakeConfig.test.ts}`、`apps/server/src/services/channel/{opener.ts,opener.test.ts,replyOpening.ts,replyOpening.test.ts}`、`packages/database/src/repositories/channel/opening.ts`、`packages/locales/src/default/channel.ts`、`locales/{en-US,zh-CN}/channel.json`、`src/features/Channels/Settings/{ReplySection.tsx,wakeForm.ts,wakeForm.test.ts}`、`src/services/channel.ts`。
