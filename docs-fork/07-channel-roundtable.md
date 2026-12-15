# Channel 多 Agent 圆桌（P-18）

> 对应补丁：`01-patches.md` -> **P-18**
>
> 状态：**服务端已部署；真实产品验收 4/5 通过，主持人综合结论待可用 provider key 后补验**
>
> 上游设计参考：[智能体间通信：当智能体不再和你说话](https://lobehub.com/zh/blog/agent-to-agent-messaging-2026)

## 1. 结论

本功能不是让频道里的所有 Agent 无条件互相回复，而是在现有 Channel 上增加一层明确、可停止、可追溯的圆桌编排：

- **Channel 是房间**：成员、权限、消息历史、队列和 Agent 运行环境继续复用现有 Channel。
- **Thread 是一次圆桌**：每个圆桌只讨论一个议题，有固定参与者、主持人、轮数和终态。
- **主持人是一名参与者**：讨论结束后只唤醒主持人，由它输出共识、分歧、开放问题和建议。
- **发起人是频道成员**：记录公开保存在 Thread 中，执行身份、设备和工具权限仍属于发起人。
- **默认安静**：每一轮只通过显式 mention 唤醒参与者，不把消息广播给频道里的所有 Agent。
- **服务端拥有编排权**：客户端只负责开始、停止和展示，不依赖某个浏览器标签页持续轮询推进。

现有 Agent-to-Agent 私聊机制没有被替换。`ChannelMessagingService.askAgent()` 仍遵循“请求发起者拥有交互记录”的原则；圆桌则是有意选择多人可见的共享房间记录。

## 2. 从文章吸收的设计原则

| 文章中的风险                       | 本实现的处理                                                                       |
| ---------------------------------- | ---------------------------------------------------------------------------------- |
| 交接记录归谁不清楚                 | 每个圆桌固定为命名 Thread；`requesterMemberId`、参与者和主持人写入 Thread metadata |
| 群发导致噪声和重复劳动             | 每轮只 mention 当前参与者；Agent 回复提示中禁止继续 mention 其他参与者             |
| “没有回复”无法区分排队、运行和失败 | UI 分别显示 queued、working、replied、failed、stopped                              |
| 失败任务被静默重试                 | 上一轮失败的 Agent 不进入下一轮；重试必须由现有 Channel job retry 路径显式发起     |
| 响应方私有推理被公开               | Thread 只投影公开回复；Agent 自己的 topic、工具过程和私有推理不进入圆桌消息        |
| 无限交接形成循环                   | 轮数、时间、成本都有上限；现有 reply-mention hops 上限继续作为第二道保护           |

## 3. 用户流程

1. 打开一个已加入的 Channel 主时间线。
2. 点击 composer 左侧的 `+`。
3. 选择 **Start roundtable / 开始圆桌**。
4. 填写议题，选择至少两个 active Agent，并指定其中一名主持人。
5. 设置讨论模式、最大轮数、时间上限和可选美元成本上限。
6. 启动后会自动创建并打开一个命名 Thread。
7. Thread 顶部显示状态、轮次、主持人、成本及任务计数。
8. 发起人或频道管理员可以在 `discussing` / `synthesizing` 时点击 **Stop roundtable / 停止圆桌**。
9. 到达终态后，Thread 保留完整公开记录；主持人回复带“圆桌结论”标记。

入口只在 Channel 主时间线出现，不在已有 Thread 的 composer 中出现。

## 4. 状态机

```text
discussing
  |-- 全部 job settled 且还需要下一轮 --> discussing
  |-- 达到最大轮数 ----------------> synthesizing
  |-- 没有任何 Agent 回复 -----------> failed
  |-- 到达截止时间 -----------------> timed_out
  |-- 到达成本上限 -----------------> budget_exhausted
  `-- 发起人/管理员停止 ------------> stopped

synthesizing
  |-- 主持人回复完成 ---------------> completed
  |-- 主持人执行失败 ---------------> failed
  `-- 发起人/管理员停止 ------------> stopped
```

终态：

- `completed`
- `failed`
- `stopped`
- `timed_out`
- `budget_exhausted`

`discussing` 和 `synthesizing` 是仅有的活动状态。

## 5. 一轮如何推进

1. `start()` 创建一条不唤醒任何人的 Thread root。
2. 创建 Thread，并冻结参与者、主持人、模式、轮数、截止时间和成本上限。
3. 发布第一轮请求，显式 mention 所有参与者。
4. `ChannelCoordinator.complete()` 在每个 job 完成、静默、失败或取消后调用 `advanceAfterReply()`。
5. `advanceAfterReply()` 只在当前轮所有 job settle 后决策：
   - 至少两个 Agent 回复且还有轮数：创建下一轮。
   - 达到最大轮数，或只剩一个有效参与者：创建主持人总结请求。
   - 没有任何回复：标记 `failed`。
   - 已过期或已超预算：进入对应终态。
6. 后续轮只 mention 上一轮实际回复的 Agent，失败者不会被静默重发。
7. 主持人总结完成后记录 `conclusionMessageId`，状态改为 `completed`。

每轮和总结都使用确定性的 `requestKey`。重复 callback、进程恢复或客户端重试不会重复创建同一轮 job。

### 证据优先规则

圆桌请求不是普通频道问答。每轮请求会明确要求参与者：

- 先研究，再给立场；知识库只作为线索，不作为当前项目状态的证明。
- 有 `lobe-local-system` 时，必须用它查看当前仓库、配置、Git 状态、迁移或运行结果；外部事实使用 `lobe-web-browsing`。
- 回复开头必须有 `Evidence checked`，列出实际使用的工具、文件、命令或来源及得到的证据。
- 没有现场证据时明确写 `LIVE EVIDENCE UNAVAILABLE`，并把相关结论标为未验证。
- 圆桌 turn 不生成普通 Channel 的自动 opening，避免重复预热句或无意义的 `true`。

## 6. 数据模型

不新增表，不新增迁移。圆桌状态保存在：

```text
channel_threads.metadata.roundtable
```

示例：

```json
{
  "agenda": "决定下一阶段应该优先解决什么",
  "conclusionMessageId": null,
  "currentRequestMessageId": "<message-id>",
  "currentRound": 1,
  "deadlineAt": "2026-12-07T04:15:00.000Z",
  "hostMemberId": "<channel-member-id>",
  "maxCostUsd": 2,
  "maxRounds": 3,
  "mode": "discussion",
  "participantMemberIds": ["<member-a>", "<member-b>"],
  "requesterMemberId": "<user-member-id>",
  "spentCostUsd": 0,
  "startedAt": "2026-12-07T04:00:00.000Z",
  "status": "discussing",
  "workspaceId": null
}
```

圆桌请求消息使用：

```text
channel_messages.metadata.roundtable
```

第一轮示例：

```json
{
  "maxRounds": 3,
  "role": "round",
  "round": 1
}
```

总结请求示例：

```json
{
  "role": "synthesize"
}
```

公开 Thread 和消息投影会把上述状态转成 `ChannelRoundtableState` / `ChannelMessageMetadata['roundtable']`，客户端不直接信任任意 `metadata` JSON。

## 7. 代码地图

| 层               | 位置                                                           | 职责                                                      |
| ---------------- | -------------------------------------------------------------- | --------------------------------------------------------- |
| 类型             | `packages/types/src/channel.ts`                                | 圆桌状态、模式、请求参数和公开消息/Thread 投影类型        |
| 服务端编排       | `apps/server/src/services/channel/ChannelRoundtableService.ts` | 创建 Thread、发轮次、推进、停止、总结、成本与截止时间判定 |
| Coordinator 接线 | `apps/server/src/services/channel/ChannelCoordinator.ts`       | job settled 后调用圆桌推进器                              |
| API              | `apps/server/src/routers/lambda/channel.ts`                    | `startRoundtable` / `stopRoundtable`                      |
| 服务端只读投影   | `packages/database/src/repositories/channel/view.ts`           | 在 detail Thread/message 中暴露圆桌状态                   |
| Thread 列表投影  | `packages/database/src/repositories/channel/history.ts`        | 在 Thread summary 中暴露圆桌状态                          |
| 客户端 API       | `src/services/channel.ts`                                      | 调用 start/stop endpoint                                  |
| 客户端 store     | `src/store/channel/action.ts`                                  | 写入后刷新 Channel、Thread 和列表缓存                     |
| Composer 入口    | `src/features/Channels/Composer.tsx`                           | `+` 菜单入口及启动后打开 Thread                           |
| 启动表单         | `src/features/Channels/Roundtable/StartRoundtableContent.tsx`  | 议题、参与者、主持人、模式和限制设置                      |
| 状态条           | `src/features/Channels/Roundtable/Status.tsx`                  | 状态、轮次、成本、任务计数和停止按钮                      |
| 消息标记         | `src/features/Channels/ChannelMessage.tsx`                     | 轮次标签与“圆桌结论”标签                                  |
| 测试             | `ChannelRoundtableService.test.ts`、`Roundtable/form.test.ts`  | 编排、预算、失败参与者、权限和表单行为                    |

## 8. 权限和可见性

- 只有 Channel 成员可以创建圆桌。
- 所有参与者必须是该 Channel 的 active Agent。
- 主持人必须同时是参与者。
- 只有圆桌发起人或 Channel owner/admin 可以停止。
- 普通成员停止请求返回 `FORBIDDEN`，非成员返回 `NOT_FOUND`。
- 停止时先把 Thread 状态写成 `stopped`，再取消 open jobs；迟到的 completion callback 不会复活讨论。
- Thread 是公开共享记录，但只包含公开消息、主持人结论和圆桌状态，不包含 Agent 私有 topic 内容。

## 9. 当前硬限制

- 参与者：2–20 个 active Agent。
- 轮数：1–6。
- 时间上限：1–120 分钟。
- 成本上限：可选、非负美元数。
- 模式：`discussion`、`review`、`debate`。
- 无效、重复或已离开 Channel 的参与者会被拒绝。
- 标题和议题有服务端长度限制。

## 10. 本地验证

当前仓库的 `pnpm` 可能不在默认 PATH，本机可使用：

```bash
cd /vol1/1000/docker/Services/lobehub-src
PNPM=/home/admin/.nvm/versions/node/v22.23.2/bin/pnpm
```

定向测试：

```bash
$PNPM exec vitest run --silent=passed-only \
  apps/server/src/services/channel/ChannelRoundtableService.test.ts \
  apps/server/src/services/channel/ChannelCoordinator.test.ts \
  apps/server/src/services/channel/relayReceipt.db.test.ts \
  src/features/Channels/Roundtable/form.test.ts \
  src/features/Channels/ChannelMessage.test.tsx
```

最近一次结果：`5 files / 50 tests passed`。

格式与 UI lint：

```bash
$PNPM exec prettier --check \
  apps/server/src/services/channel/ChannelRoundtableService.ts \
  src/features/Channels/Roundtable/Status.tsx

node .agents/skills/lobe-design/scripts/lint-lobe.mjs \
  src/features/Channels/Roundtable/Status.tsx \
  src/features/Channels/Roundtable/StartRoundtableContent.tsx \
  src/features/Channels/Roundtable/index.tsx
```

最近一次结果：Prettier 通过，Lobe Design lint `0 FAIL / 0 WARN`。

全仓类型检查：

```bash
$PNPM run type-check
```

圆桌代码本身无类型错误；当前仍有三个既有无关错误：

- `apps/server/src/routers/lambda/userMemory.ts` 两处 nullability。
- `packages/connector-data/src/github/graphql/client.ts` 一处 `bigint` 类型不兼容。

本机 `oxlint` 二进制会以 `Illegal instruction` 退出，因此不能把本轮局部 oxlint 结果作为质量门。

## 11. 真实产品验收

已发布验收：

https://lobe.113096.xyz:4443/acceptance/803f0ec2-479c-455b-8b20-d10460dfd379

结果：4 pass / 1 blocked / 0 fail。

通过：

- 从主 Channel composer 的 `+` 菜单进入并打开启动 modal。
- 创建命名 Thread，冷刷新后状态仍存在。
- 活动状态显示 queued/working/failed/stopped 计数；停止后冷刷新仍为 `stopped`。
- 真实 `startRoundtable` 请求、首轮消息标记、Thread metadata 和任务状态可相互追溯。

阻塞：

- 主持人综合结论未完成产品验收。
- 本地真实 Agent 返回 `InvalidProviderAPIKey`，没有可用的真实讨论结果和 synthesis 消息。
- 没有使用 Agent Mock、伪造回复或伪造截图。

验收中还发现并修复了停止后的计数问题：`cancelled` job 不再显示为 `failed`，而是单独计入 `stopped`。

### 2026-12-07 部署补记

Windows 客户端已经是圆桌版本，但生产 Docker 原先仍运行旧提交
`b9c6181c0b`，因此点击“开始圆桌”时服务端返回：

```text
No procedure found on path "channel.startRoundtable"
```

现已把主站切换到同一 GHA run 的镜像
`lobe-custom:release-v2.3.7-roundtable-f46d1d6`，revision 为
`f46d1d6dd1a60e2b7192a8cd0b01ca1bc28d6cb4`。切换后：

- 未认证调用 `channel.startRoundtable` 返回 `401 UNAUTHORIZED`，证明 procedure 已注册。
- `/api/version` 返回 `2.3.7`，数据库迁移水位保持 `235`。
- 部署前备份：`backups/lobe_pre_roundtable.20261207_160430.dump`。
- 回退镜像保留：`lobe-custom:release-v2.3.7-p17`。

真实 UI 讨论和主持人 synthesis 仍需用当前可正常回复的两个 Agent 重新发起一次圆桌验证。

证据优先版本随后在同一 GHA 流程构建并部署：

- run `47785394194`，commit `59161c92fe9b80926efcb62f371acbd277dddd20`。
- 镜像 `lobe-custom:release-v2.3.7-evidence-59161c9`。
- 部署前备份 `backups/lobe_pre_evidence.20261207_171600.dump`。
- 验证：revision 对齐、迁移水位 `235`、`database migration pass`、`Gateway: Started successfully`、`RestartCount=0`。
- 圆桌首轮现在要求 live evidence、`Evidence checked`、`LIVE EVIDENCE UNAVAILABLE` 降级标记，并注入 `lobe-local-system`；普通 Channel 不受影响。

## 12. 已知限制和后续开发顺序

### P0：补验主持人结论

配置可用的真实 provider/model key，重跑主持人 synthesis case。需要验证：

- 主机收到 `role: synthesize` 请求。
- 主持人回复持久化为结论消息。
- UI 显示“圆桌结论”标签。
- Thread 状态变为 `completed`，`conclusionMessageId` 指向该回复。

### P1：把时间上限做成真正的外部定时器

当前截止时间在每轮 job settled 后检查。因此：

- 正常有 completion callback 时会按时收口。
- 如果所有 Agent job 同时永久停滞且没有 watchdog callback，Thread 可能停留超过 `deadlineAt`。

建议接入现有 Channel delayed wake：

1. 创建圆桌时调度一个基于 `maxDurationMinutes` 的 delayed `wakeChannel()`。
2. 在 Channel advance 前增加圆桌 reconcile。
3. 到达截止时间时写 `timed_out`，取消当前轮 open jobs。
4. 使用 Thread ID 做幂等键，冷启动后可重新调度。

### P1：成本上限要在轮内生效

当前成本在 job settled 后汇总，因此单轮内部仍可能超过上限。后续应在 AgentOperation 成本变化时触发 reconcile，或把预算拆成每轮预留额度。

### P1：增加共识判定和提前结束

当前默认跑满 `maxRounds` 再总结，没有“已经形成共识，提前结束”的判定。建议给主持人增加结构化 round verdict：

```text
continue | consensus | blocked
```

只有主持人或独立 judge 返回明确 `consensus` 时才提前进入总结，避免普通措辞被误判。

### P2：硬性禁止参与者在圆桌里继续 @mention

当前通过 prompt 要求参与者不要 mention 其他人，但没有在服务端强制屏蔽。Agent 仍可能忽略指令，产生额外 job。现有 reply-mention hop 上限能阻止无限循环，但后续应在圆桌 Thread 中：

- 记录 mention 用于展示；
- 不因参与者回复中的 mention 创建新的圆桌外 job；
- 或者直接把这类 mention 降级为纯文本。

### P2：失败后的显式重试 UI

服务端已经不会静默广播失败者，现有 `retryJob` 也能显式重试。当前圆桌状态条还没有“重试失败参与者 / 再开一轮”的产品入口。

### P2：补充项目嵌套路由验收

本轮验收使用顶层 `/channels/:channelId` 路由。项目嵌套路由在本地首次加载时曾停在 loading shell，未作为通过证据。下一轮需要在干净冷启动下补验：

```text
/project/:projectId/channels/:channelId
/project/:projectId/channels/:channelId/threads/:threadId
```

### P3：移动端

当前 Channel 仍主要使用桌面布局，移动路由会避让 Channel 页面。圆桌 UI 暂不承诺移动端完整体验。

### P3：表单上限与缺口提示

- UI 尚未阻止选择超过 20 个 Agent，服务端会拒绝。
- 可用 Agent 很多时，参与者列表需要搜索或虚拟滚动。
- 成本输入还没有模型预估和币种说明。

## 13. 升级 / rebase 检查清单

- 保留恢复后的 Channel client/server，不要重新落回商业版空槽。
- 确认 `ChannelCoordinator.complete()` 的四个 settled 分支仍调用 `advanceRoundtable()`。
- 确认 `startRoundtable` / `stopRoundtable` 仍位于 Lambda Channel router。
- 确认 `channel_threads.metadata` 和 `channel_messages.metadata` schema 没有被收窄。
- 运行本文件第 10 节的定向测试。
- 冷启动 local full-stack Web，手动走一次开始、停止和冷刷新。
- 配置可用模型后，补跑 synthesis case。
- 检查中英文 locale key 是否保留。
- 检查 Channel feature flag 在自部署环境是否开启。

## 14. 相关文档

- 补丁台账：`docs-fork/01-patches.md` -> P-18
- Channel 服务设计：`apps/server/src/services/channel/README.md`
- OSS 恢复背景：`docs-fork/06-oss-restore-map.md`
- 上游文章：https://lobehub.com/zh/blog/agent-to-agent-messaging-2026

## 主频道优先与公开协作

单个频道的 `channels.metadata.mainFirst` 为布尔值 `true` 时开启，删除该字段即可恢复上游行为。无需迁移。仅在服务端配置，客户端没有新增开关。

- 主时间线跳过自动开场，省去预回复，也不会由开场模型新建或续接线程。手动进入的线程和正式圆桌保留原流程。用户主动要求开线程时仍可使用相应工具。
- 主频道的普通回复通过 `channel_collaboration` 提醒 Agent 对具体分歧、证据缺口和交接主动点名。按需让原提问者复核，不重复催促已在并行回答的成员。共享访客、可选跟进、线程和圆桌不注入。
- 沿用原有公开提及解析、权限与接力次数限制。模型决定是否提及，未增加自动广播或定时任务。
- 验收时分别检查主频道讨论、单人简单提问、手动线程与正式圆桌。核对消息的 thread_id、mentions 与实际完成的 channel_jobs，区分点名与成功唤醒。

## 原生频道按需邀请专家

在非项目群的 `channels.metadata.inviterAgentId` 填入已入群的原生协调者 Agent ID，移除该字段即可停用。建议同时开启 `mainFirst`，否则开场模型可能先把请求移入线程。没有设置邀请人的频道默认拒绝邀请。频道所有者在主时间线直接 @ 协调者，请它按议题组织讨论。

- 协调者用 `listChannels` 核对现有成员，使用已授权的 `searchAgent` 从用户自己的 Agent 中选择缺少的专长。已在群内的成员仍用普通 @。只有原生运行时提供 `lobe-channel.inviteAgent`。
- 每次调用只接受目标 Agent ID、公开理由和具体问题。服务端根据活跃操作确定频道和邀请人，复核频道所有者身份、工作区、成员、原始请求及目标归属。私聊、项目、线程、圆桌、共享访客和 Agent 转交的请求均不能邀请。
- 加入后是常驻成员，可见频道历史。每条原始请求最多新增 3 位，超出时由用户手工选择。停用开关不会移除已有成员。指定的协调者仅应在确有必要公开讨论时使用此能力。
- 新增成员、公开提问、向该成员投递一个任务、记录审计使用同一事务。邀请本身不消耗接力次数，专家首次转交从第 1 跳开始。按原始消息和目标去重。queued 表示已排队，alreadyInvited 表示已邀请，alreadyMember 表示已是成员。任务执行失败使用原有重试机制。
- 验证时检查同一请求重试、第四个目标、非协调者、目标越界及转发消息。回读成员和任务，再检查公开提问、专家回复及刷新后的成员名单。

## 讨论预算、自动收口与继续讨论

在 `channels.metadata` 上按频道配置，删掉字段即回默认值，无需迁移。仅服务端生效，客户端没有开关。

| 字段 | 默认 | 作用 |
|-|-|-|
| `maxMentionHops` | 10 | Agent 连续接力上限，1–50。单独设置任一有效预算字段即可启用讨论跟踪 |
| `maxDiscussionTasks` | 40 | 检查接力前已创建的任务数，1–200。总结单独排队 |
| `maxDiscussionMinutes` | 30 | 从首次任务创建开始计时，1–240 分钟。到期阻止新接力，运行中的任务可结束 |
| `stopRepeatedQuestions` | 关闭 | 同一 Agent 重复相同的已投递提问时暂停。开启也会启用讨论跟踪 |
| `inviterAgentId` | 无 | 指定的协调者，同时是收口人 |

行为：

- 达到任一预算时，回复仍记录 `@` 但不唤醒。停止原因写入该回复的 `metadata.discussionStop`，议题根写入 `metadata.discussionRoot`，审计 `reply_mentioned` 带 `stop` 与 `hopLimitReached`。
- 同一议题按 `discussionRoot` 归并，收口请求用 `requestKey = wrapup:<root>` 去重，因此多条并行分支只产生一次收口。
- 收口的发起人是协调者 Agent，不是频道主人。正文以 `【频道自动提示】` 开头并列出被压住的提问；没有可用协调者时，自动提示以被截断的 Agent 为显示身份，不派发总结任务。
- 收口运行只做总结：`lobe-channel.postMessage`、`sendMessage`、`inviteAgent`、`createThread`、`steerThread`、`watchThreads` 在该运行中被拒绝，提示词要求给出结论、未解决问题与需决策项，不要点名、不要派单。
- 收口判断覆盖回复发布、静默、失败、放弃和释放写入者等终态，最后一条分支失败或沉默也会收口。
- 用户在对话里单独发送 `继续讨论` 会恢复未处理的提问：从审计与 metadata 定位中断（含旧版只写审计的第 4 跳），按请求者与议题隔离，已恢复或已有任务的不重放。恢复任务带 `discussionResume` 与聚焦上下文，提示词要求逐条回答、复用已验证证据。
- 普通群主时间线启用可配置预算和自动总结。未配置时默认最多连续交接 10 次，不启动任务数和时长预算。线程和项目保留默认接力限制，超限只在当前对话提示。主动停止不会排队总结。不同人的请求及每条恢复指令各有自己的议题根和执行身份。

验证清单：

- 第 N 跳正常唤醒，第 N+1 跳停止并留下 `discussionStop`。
- 多条并行分支只出现一条 `wrapup:<root>`，且发起人是协调者而非频道主人。
- 收口回复里的 `@` 不产生新任务；收口运行调用上述四个工具被拒绝。
- 最后一条分支失败或静默时仍然收口。
- 旧数据（无 metadata、只有审计第 4 跳）可被 `继续讨论` 恢复；重复发送不重放。

## 全局协作策略与交接检测（二期）

三层优先级：**频道 `metadata` → 服务端环境变量 → 代码默认值**（`packages/database/src/repositories/channel/policy.ts`）。布尔项显式 `false` 覆盖环境变量 `true`；无效或越界值回退默认；三层都不配时行为与上游一致，无需改动历史频道数据。

| 环境变量 | 默认 | 对应 metadata 字段 |
|-|-|-|
| `CHANNEL_MAIN_FIRST` | 关闭 | `mainFirst` |
| `CHANNEL_MAX_MENTION_HOPS` | 10 | `maxMentionHops` |
| `CHANNEL_MAX_DISCUSSION_TASKS` | 40 | `maxDiscussionTasks` |
| `CHANNEL_MAX_DISCUSSION_MINUTES` | 30 | `maxDiscussionMinutes` |
| `CHANNEL_STOP_REPEATED_QUESTIONS` | 关闭 | `stopRepeatedQuestions` |
| `CHANNEL_DEFAULT_COORDINATOR_AGENT_ID` | 无 | `inviterAgentId` |
| `CHANNEL_HANDOFF_DETECTION` | 关闭 | `handoffDetection` |

- 讨论跟踪仍按原排除判据：`agentPairKey`（Agent 之间）、单 Agent 对话、私聊、项目频道不启用；线程不启用。设置任一有效预算即启用跟踪，这一连带关系没有拆开。
- 默认协调者：`CHANNEL_DEFAULT_COORDINATOR_AGENT_ID` **只在目标 Agent 已是频道活跃成员时生效**；频道 `metadata.inviterAgentId` 优先；显式写 `null` 或 `''` 关闭。不授予成员资格，邀请权限、人数上限、工作区校验不变。
- 交接检测 `handoffDetection`（默认关闭）：只在已启用讨论跟踪的普通群主时间线生效，判据窄到四条——回复引用的消息由 Agent 发出、该消息 @ 了回复者、本次回复没有解析出任何有效 @、仍在预算内。命中时给提问的 Agent 补一次唤醒并写审计 `handoff_detected`；同一回复重试不重复投递，不唤醒静音/已退出成员，收口消息与线程不触发。
- 提示词：主时间线新增交接语义（有效 @ 才唤醒、完成后 @ 原发起人、有新证据才再次 @、同任务不重复催促、自然结束、收口期不重开、不凭问号或第二人称推断责任人），并注入 `channel_handoff` 块说明请求者、协调者、当前跳数与剩余预算。模型是否照做需要真实对话验收。

验证清单：

- 不配任何环境变量、频道也不写新字段：行为与改前一致；`handoffDetection` 关闭时，答了某 Agent 的问题却没 @ 的回复不会唤醒任何人。
- 环境变量设为 10 跳、频道写 `maxMentionHops: 3`：以 3 为准；频道写 `mainFirst: false`、环境变量为 true：以 false 为准。
- 全局默认协调者配置后，该 Agent 不是成员时不邀请、不收口；显式 `null` 时连默认值也不生效。
- 开启 `handoffDetection` 后，父消息 @ 了回复者的场景补唤醒一次且只补一次；收口消息、线程、项目频道不触发。

### 二期返工修正（Codex 审计后）

- **顺序**：补唤醒判定在收口判断之前完成；命中补唤醒就不再收口，避免「CEO 已开始总结、专家又被唤醒」。
- **计数**：补唤醒同样写入 `mentionHops`，因此补唤醒不会把接力链重置回第 1 跳。
- **预算**：补唤醒与显式 @ 共用同一套检查——时间、任务数、重复提问；超预算就不补唤醒，也不新增任务。
- **判据收紧**：父消息必须只 @ 当前回复者一人；广播和多人指派不补唤醒。仍无法区分「指派」与「致谢」，所以 `handoffDetection` 保持默认关闭。
- **隔离**：Agent 之间、单 Agent、私聊、项目频道完全不读取全局环境层，`CHANNEL_MAIN_FIRST` 之类不会渗进去。
- **注入**：`channel_handoff` 只在讨论跟踪启用、主时间线、非 share、非圆桌时出现；Thread 不再显示与真实预算不符的跳数。
- **收口六项**：已达成共识 / 有证据支持的结论（注明依据）/ 未解决分歧 / 未完成任务 / 需用户决策 / 建议下一步；无共识写「尚未达成共识」，证据不足写「证据不足」，禁止造共识。
- **环境变量校验**：分钟 30–240、任务 40–200、跳数 1–50，越界视为未配置并回退默认；频道 metadata 仍允许历史小预算。
