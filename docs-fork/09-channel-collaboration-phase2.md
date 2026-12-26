# 频道协作机制增强（二期）P0/P1 交付说明

> 给 Codex 复核用。本文件不提交。基线 `2b77a34632`（`release/v2.3.9`），所有改动在工作区。
> 复核入口：`docs-fork/01-patches.md` → P-21。

## 一、结论

P0-1 / P0-2 / P0-3 / P1-1 / P1-2 / P1-3 全部有代码落地与可运行测试；P2 只做成本评估（按要求不实现界面）。
其中 **AC07–AC11 属于模型行为，只做到"提示词与控制流已就位"，未用真实对话验收**，下文逐条标注。

## 二、任务书 5 处修正的核对结果

| # | 任务书说法 | 复核结论 | 证据 |
|-|-|-|-|
| 1 | 三个字段是从零新增 | 成立。基线全仓 `rg "proactiveCollaboration\|autoWrapUp\|handoffDetection"` 零命中；本期新增 `handoffDetection`，另两个未实现（不在本次清单） | `git rev-parse HEAD` = `2b77a34632`；`rg` 无结果 |
| 2 | 写任一预算字段会连带启用讨论跟踪 | 成立，且已收敛为 `policy.discussionEnabled` 单一判据 | `policy.ts` 的 `discussionEnabled`；`policy.test.ts` 第 7、8 条用例 |
| 3 | 配置写 `metadata` 而非 `config` | 成立。`config` 用于成员配置，协作策略全部读 `channels.metadata` | `channels.metadata` 写入点：`discussion.ts` / `ChannelCoordinator.ts` |
| 4 | 历史表漏列 `d98f7c6e2f` | 未复核（不影响实现）。本期不改历史记录 | — |
| 5 | P1-2 必须窄口径 | 按窄口径实现：只认 `replyToId` + 父消息作者是 Agent + 父消息 @ 了本人 + 本次回复无有效 @ | `execution.ts` `detectMissedHandoff`；`replyMentions.test.ts` 两条新用例 |

## 三、改动清单（文件 → 要点 → AC）

| 文件 | 要点 | AC |
|-|-|-|
| `packages/database/src/repositories/channel/policy.ts`（新） | 唯一解析入口：metadata → env → 默认；显式 false 覆盖；越界/无效回退；排除判据集中 | AC01–AC04、AC17、AC20 |
| `policy.test.ts`（新） | 10 条纯函数用例：默认值、三层优先级、显式 false、越界夹取、排除、hop 上限 | 同上 |
| `discussion.ts` | `tracksDiscussion` / `budgets` / `stopRepeatedQuestions` / 收口协调者改走 policy | AC01、AC02、AC19、AC20 |
| `replyMentions.ts` | `channelMentionHopLimit` 委托 policy，导出常量保持兼容 | AC03、AC05、AC06 |
| `execution.ts` | hop 限制走 `mentionHopLimit(channel, {tracking})`；新增 `detectMissedHandoff` 与 `handoff_detected` 审计 | AC05、AC06、AC11、AC13 |
| `invite.ts` | 邀请人校验改用 policy 的协调者（支持全局默认协调者）；其余权限/上限不变 | AC18、P0-2 |
| `resumeDiscussion.ts` | 议题根回溯深度改用频道 hop 预算 | AC15、AC16 |
| `ChannelCoordinator.ts` | mainFirst 与协调者走 policy；`dispatch()` 改 options；注入 `channel_handoff` | AC01–AC04、P1-1 |
| `packages/prompts/src/chains/channel.ts` | `collaborationHint` 写入交接语义；新增 `channel_handoff` 块 | AC07–AC11（提示词侧） |
| `channel.test.ts` | 新增 2 条：交接语义断言、handoff 块渲染/缺省 | 同上 |
| `__tests__/replyMentions.test.ts` | 新增 2 条：检测关闭时不唤醒、开启时补唤醒且幂等/不改正文 | AC11、AC13 |
| `__tests__/invite.test.ts` | 新增 1 条：全局默认协调者可邀请、显式 `null` 关闭 | AC18、P0-2 |

## 四、验收对照（AC01–AC20）

| AC | 状态 | 依据 |
|-|-|-|
| AC01 已有频道无独立配置时继承全局默认 | **代码验证** | `policy.test.ts` env 层用例；`discussionEnabled` 由 env 配置触发 |
| AC02 新建普通多人频道自动获得策略 | **代码验证（同一条解析路径）** | 解析不依赖频道创建时间或字段存在性；未做 UI 建频道实测 |
| AC03 频道独立配置优先 | **代码验证** | `policy.test.ts` metadata 覆盖 env |
| AC04 显式 `false` 覆盖全局 `true` | **代码验证** | `policy.test.ts` 三条布尔用例 |
| AC05 第 10 跳可唤醒 | **代码验证** | 既有用例 `honours the Channel's own budget` + 判定未改 |
| AC06 第 11 跳明确停止 | **代码验证** | 同上，`stop === 'hops'` 写 `discussionStop` |
| AC07 完成任务后主动交还 | **已实现未验证** | 仅提示词 + 交接块事实；模型是否执行未验收 |
| AC08 有新证据可再次 @ | **已实现未验证** | 同上 |
| AC09 同任务执行中不重复催促 | **已实现未验证** | 同上；服务端 `stopRepeatedQuestions` 是另一层确定性保护 |
| AC10 等待确认能正确交接 | **已实现未验证** | 同上 |
| AC11 普通疑问句无明确责任人不自动唤醒 | **规则验证 + 模型未验证** | `detectMissedHandoff` 只在"父消息 @ 了本人"时触发；提示词明确禁止凭问号推断 |
| AC12 五个分支同时结束只综合一次 | **代码验证** | 既有用例 `consolidates parallel interruptions once`；`wrapup:<root>` 去重 |
| AC13 CEO 总结不重开讨论 | **代码验证** | 收口消息走 `discussionWrapUp` 早退；检测对 `discussionWrapUp` 直接返回 |
| AC14 用户停止不继续 | **代码验证** | `settleDiscussion` 在 `status !== 'active'` 早退；既有 stop 用例 |
| AC15 「继续讨论」能恢复 | **代码验证** | 既有 `resumes through a real message after a limit change` |
| AC16 重复恢复不重复投递 | **代码验证** | 既有用例 + `deliver` 冲突忽略 + `mentionResumedAt` |
| AC17 圆桌/私聊/项目频道不受影响 | **代码验证** | `excludedFromCollaboration` 单测；`discussionEnabled` 判据未变 |
| AC18 越权与跨工作区邀请被拒 | **代码验证** | `invite.test.ts` 5 条（含新增） |
| AC19 预算触发记录停止原因 | **代码验证** | `discussionStop` 写 `metadata.discussionStop`；既有用例 |
| AC20 关闭增强可回退原行为 | **代码验证** | policy 默认值等于原常量；`handoffDetection` 默认 false；不设 env / 不写字段时等价上游 |

## 五、风险清单（哪些是规则近似）

1. **`handoffDetection` 的判据是规则近似**：只覆盖"父消息由 Agent 发出且 @ 了你、你回复却没 @"。父消息没 @ 你、但显然在等你回答的情况（例如点名用昵称、或线程内上下文明确）不会补唤醒——这是刻意的窄口径，宁可漏，不可误唤醒。
2. **`channel_handoff` 的 hop 数字来自 `requestMentionHops`**，与 `recordMentions` 使用的值同源；若上游改了 hop 语义，两处需同步。
3. **预算下界沿用原实现**：`maxDiscussionMinutes` / `maxDiscussionTasks` 只夹上界（240 / 200），不强制 30 / 40 下限，避免改变已有频道取值。任务书里"30–240 / 40–200"按"现有 clamp 区间"理解为上界夹取。
4. **默认协调者只在成员中生效**：env 指定的 Agent 若不是活跃成员，`advance` 与 `inviteExpert` 都不会把它当协调者；但这依赖调用方传入的 `members` 列表（`advance` 在有候选时才查成员），无候选时不做额外查询。
5. **`ChannelCoordinator` 层测试未运行**：`apps/server` 的测试在裸 vitest 下无法解析 `@/` 别名（`Cannot find package '@/config/db'`），需要仓库的 `bun run check`；本机无 bun。
6. **未用真实对话验收**：AC07–AC11 全部属于模型行为，提示词存在 ≠ 模型执行。

## 六、本机验证环境限制

- 无 `bun`（`/home/admin/.bun` 只有 install/cache），`bun run check` 不可用；改为 `node_modules/.bin/vitest`（包内目录跑）与 `tsrs`。
- `oxlint` 报 `Illegal instruction`，本地未跑 lint，以 CI 为准。
- 全仓 `tsrs` 46 个错误均为既有前端依赖版本漂移（与 P-20 台账记录一致），本补丁文件零错误。
- 频道仓储全量 83 文件 / 705 用例：698 通过；5 失败中 3 条为并行超时（串行重跑通过），2 条在 HEAD 基线上同样失败。

## 七、P2 频道协作设置界面成本评估（本次不实现）

现状：`src/features/Channels/Settings/` 已有 `general | members | reply | advanced` 四个 tab，全部走 SPA，桌面与 Web 复用同一份代码；移动端 `MobileChannelPage` 只读。

建议新增 `collaboration` tab，控件只有四项：`mainFirst` 开关、`handoffDetection` 开关、三个预算数字（hops / tasks / minutes）、协调者选择器（从现有成员中选）+「恢复默认」。

| 项 | 工作量 | 说明 |
|-|-|-|
| 前端 tab + 表单 + 恢复默认 | 2–3 人日 | `Settings/CollaborationSection.tsx`、`tabs.ts` 增一项、`tabs.test.ts`；约 300–450 行 |
| i18n | 0.5 人日 | en-US / zh-CN 手写，约 10–14 个键 |
| 服务端写接口 + 校验 | 1–1.5 人日 | 需 owner/admin 校验、字段白名单、与 policy 相同的范围夹取；目前只有 metadata 直写，没有对外接口 |
| 移动端入口 | 0.5–1 人日 | 仅当要求手机端可配置；不做则为 0 |
| 测试与文案 | 1 人日 | 表单校验、权限、回退默认 |
| **合计** | **4.5–6.5 人日** | 不含真实对话验收 |

上游维护成本：

- 新增 tab 属 `Settings/index.tsx` 与 `tabs.ts` 的改动，上游一旦重构 Settings 布局，每次大版本预计 1–2 处冲突。
- 服务端 `channel.update` 若上游加入同名能力需手动合并；字段白名单必须与 `policy.ts` 的范围夹取保持同源，否则界面能写入 `policy` 不认的值。
- 无数据库迁移（metadata jsonb），回退只需删 tab。

结论：**二期不做界面**。运维侧用 `channels.metadata` + 环境变量已足够；若要做，先做"协调者 + handoffDetection + 三个预算数字"四项，去掉高级项可以把成本压到 3 人日左右。

---

# 返工记录（对照 Codex 2026-12-14 审计）

审计 10 条逐条核对源码后的处置。判定标准：能给出代码行 + 复现路径的记为「成立」。

| 编号 | 审计结论 | 我的判定 | 处置 |
|-|-|-|-|
| BUG-01 | 收口先于补唤醒 | **成立** | 补唤醒判定前移到 `settleDiscussion` 之前；命中则 `closing` 不再执行，收口与补唤醒不会同时发生 |
| BUG-02 | 补唤醒丢 hop 计数 | **成立** | `mentionHops` 写入条件加入 `handoff`；新增用例验证第 3 跳在 2 跳预算下停止 |
| BUG-03 | 补唤醒绕过时间/任务/重复预算 | **成立** | 补唤醒复用 `discussionStop(root, 1)`，与显式 @ 同一套预算 |
| BUG-04 | 判据不足证明「有待答问题」 | **部分成立**（设计取舍） | 收紧为「父消息只 @ 我一人」，广播/多人指派不再补唤醒；仍无法区分「指派」与「致谢」，保持默认关闭 |
| BUG-05 | 排除频道仍受全局策略影响 | **成立** | 排除频道（Agent 之间/单 Agent/私聊/项目）不再读取环境层，`handoffDetection` 强制 false |
| BUG-06 | 关闭增强仍注入交接提示词 | **成立** | 仅当 `discussionEnabled` 且主时间线、非 share、非圆桌时注入；Thread 不再出现与真实预算不符的跳数 |
| BUG-07 | 自动收口缺六项要求 | **成立** | `discussion.ts` 与 `channel_discussion_wrapup` 均改为六项，并要求「无共识写尚未达成共识」「证据不足写证据不足」「禁止造共识」 |
| BUG-08 | 预算上下界与任务书偏差 | **成立** | 环境层严格区间（分钟 30–240 / 任务 40–200 / 跳数 1–50），越界视为未配置回退默认；频道 metadata 保留历史小预算（既有 `maxDiscussionTasks: 1` 用例依赖） |
| BUG-09 | `deliver` 返回值不证明新增任务 | **成立**（既有问题） | 补唤醒改为插入后回查 `channel_jobs` 行，查不到即不算成功 |
| BUG-10 | 验收结论超出覆盖范围 | **成立** | 本文件下方 AC 表按实际覆盖改写，不再把「既有机制」记为通过 |

## 返工后的 AC 状态（修正版）

| 验收项 | 返工前 | 返工后 | 仍有缺口 |
|-|-|-|-|
| AC01–AC04 继承与覆盖 | 通过 | 通过 | — |
| AC05 第 10 跳可唤醒 | 部分 | 通过（新增 hand-off hop 用例） | 无 |
| AC06 第 11 跳停止 | 不满足 | 通过 | 无 |
| AC07–AC11 模型行为 | 未验证 | 未验证 | 缺真实多 Agent 对话 |
| AC12 多分支只综合一次 | 部分 | 部分 | 仍无「五分支同时结束」用例，仅两分支序列 |
| AC13 总结不重开讨论 | 部分 | 通过（收口消息与补唤醒互斥） | 无 |
| AC14 用户停止不继续 | 待验证 | 通过（archived 后补唤醒不触发） | 无 |
| AC15/AC16 恢复与去重 | 通过 | 通过 | — |
| AC17 特殊频道排除 | 不满足 | 通过（policy 单测覆盖四类频道） | 提示词层圆桌排除沿用上游 |
| AC18 邀请权限隔离 | 通过 | 通过 | — |
| AC19 预算停止记录 | 不完整 | 通过 | 补唤醒被预算拦截时不写 `discussionStop`（不改变讨论状态，刻意如此） |
| AC20 关闭增强回退 | 不满足 | 通过 | 需真实对话确认提示词无残留 |

## 返工新增回归用例

`replyMentions.test.ts`（27 passed）新增 5 条：

1. `hands the answer back before any wrap-up can close the root` —— 收口与补唤醒互斥。
2. `keeps the hop count after a hand-off so the next hop still stops at the budget` —— hop 持久化。
3. `applies the task budget to a hand-off as well` —— 任务预算覆盖补唤醒。
4. `takes no hand-off once the owner stopped the Channel` —— 停止态保护。
5. `does not treat a broadcast as a pending question` —— 单一指派约束。

`policy.test.ts`（12 passed）新增 3 条：排除频道忽略部署层、环境层越界回退默认、频道自有小预算保留。

`channel.test.ts`（33 passed）补充收口六项文案断言。
