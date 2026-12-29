# 商业版抽离地图（OSS Restore Map）

> **用途**：上游不断把原本在 OSS 的功能移进 Cloud 商业版。本文件记录「哪些功能被抽走、抽到什么程度、能不能拿回来、拿回来要付多少成本」，作为是否恢复的决策依据。
> **基线**：`v2.3.7-32-g370ff2d9a7`（2026-12-05）｜本文件只读分析，不含未实施计划。

## 结论

上游抽离功能只有**两套机制**，恢复难度差异极大：

| 机制 | 特征 | 恢复方式 | 成本 |
|-|-|-|-|
| **A. 整模块移出 OSS** | commit 标题 `move ... behind business slots` / `out of the open-source tree`；文件被真正删除 | 从 git 历史 `git checkout <删除前父提交> -- <路径>` 捞回，再填 business slot | 取决于删了多少 |
| **B. 留接口删实现（空桩）** | 文件注释 `Cloud overrides this module; OSS deliberately performs no external side effect` | 自己写实现填进 slot | 取决于业务复杂度 |

**关键判据**：判断一个功能是否「白删了」，看**数据库表是否还在 OSS**。
上游抽离时几乎都保留 schema 和 server router，只删 UI 或用空桩抄掉副作用——因为 Cloud 要复用同一份 schema。
表在 = 数据层完整 = 恢复只是补 UI / 补实现。

`Channel` 就是机制 A 的样板（310 + 148 文件，已由本 fork 恢复，commit `370ff2d9a7`）。

## 一、机制 A：被整批移出 OSS 的功能（全量清单）

判定方法：

```bash
cd /vol1/1000/docker/Services/lobehub-src
git log --format='%h|%ad|%s' --date=short --diff-filter=D --name-only -400 \
  | awk -F'|' '/^@@/{if(c>0)print c"\t"h"\t"s;h=substr($1,3);s=$3;c=0;next} NF>0{c++} END{if(c>0)print c"\t"h"\t"s}' \
  | sort -rn | head -30
git log --oneline -i --grep="business slot\|open-source tree"
```

| 功能 | 抽离 commit | 规模 | 状态 | 可恢复性 |
|-|-|-|-|-|
| **Channel 频道**（协作频道、私信、共享访客） | `313dad1432` #24256 + `e415f32329` #24320 | 310 + 148 文件 | ✅ 已恢复（`370ff2d9a7`） | 已完成 |
| **Agent Share**（Agent 对外分享、访客对话） | `ab5ec4c81d` #19467 | 60 文件，**全是前端 UI** | ❌ 未恢复 | ⭐ 最高，见 §2 |
| **通讯录 Contact**（联系人/私信对象/名片） | `fcd202e8ae` #23614 | 42 文件改动，-3081 行 | ⚠️ 改为空插槽 | 中，需自己写实现 |
| im_layout 图标栏布局 | `bbefd5f523` #23084 | 57 文件 | — | ❌ **不是商业抽离**，是实验不发布，别恢复 |

## 二、头号候选：Agent Share（证据链）

**判断：这是目前除频道外最值得恢复的功能，成本远低于频道。**

被删的全部是 UI：

```
src/features/AgentShareSettings/**   26 文件   ← 分享设置页（链接/权限/工具/用量/额度）
src/features/AgentShareVisitor/**    33 文件   ← 访客侧对话界面
src/components/Skeleton/AgentShareVisitor.tsx 1 文件
```

**服务端与数据层全部还在 OSS**（逐项已核）：

| 依赖 | 路径 | 状态 |
|-|-|-|
| 数据库 schema | `packages/database/src/schemas/agentShare.ts`（10.7 KB） | ✅ 在 |
| 服务端 router | `apps/server/src/routers/lambda/agentShare.ts`（654 行） | ✅ 在 |
| 访客对话运行时 | `apps/server/src/routers/lambda/shareChat/**`（9 文件） | ✅ 在 |
| 分享闸门 | `apps/server/src/services/agentShare/**`、`aiAgent/shareGate/**` | ✅ 在 |
| 客户端 service | `src/services/agentShare.ts`（90 行） | ✅ 在 |
| 常量与类型 | `packages/const/src/agentShare.ts`（270 行）、`packages/types/src/agent/share.ts` | ✅ 在 |
| 路由骨架 | `src/routes/(main)/agent/share/index.tsx`（32 行） | ✅ 在 |
| 加载骨架屏 | `src/components/Skeleton/AgentShare.tsx`（118 行） | ✅ 在 |

只差 4 个 slot 填实：

| Slot | 现状 | 需做的事 |
|-|-|-|
| `src/business/client/useAgentShareSupported.ts` | 恒返回 `UNSUPPORTED`（`supported:false, visible:false`）→ 隐藏全部入口 | 改为真实判定 |
| `src/business/client/AgentShareSettingsPage.tsx` | `() => null` | 指向捞回的 `features/AgentShareSettings/Page` |
| `src/business/client/AgentDeliveriesPage.tsx` | 空壳 | 同上 |
| `src/business/agent-share.ts` | 只剩 `AGENT_SHARE_ALLOWED_PROVIDERS = undefined` | 按需配置允许的 provider |

**唯一需要自己决定的一点**：Agent Share 的经济模型是「访客的对话跑在创建者账号上并计费」（`runFee.ts` / `spendGate` / `agent-share/spendGate.ts`）。
单用户自部署没有计费中枢 → 恢复时让 `spendGate` 放行即可，不需要重建账单。

**第一步验证命令**（不落盘，只取到临时目录看编译面）：

```bash
cd /vol1/1000/docker/Services/lobehub-src
git checkout ab5ec4c81d^ -- src/features/AgentShareSettings src/features/AgentShareVisitor \
  src/components/Skeleton/AgentShareVisitor.tsx
git status --short | wc -l   # 期望 60
bun run check src/features/AgentShareSettings src/features/AgentShareVisitor
```

## 三、机制 B：空桩型抽离（接口留、实现删）

统一契约注释：`Cloud overrides this module; OSS deliberately performs no external side effect`。

`packages/business-server/src/notification/gotify.ts` 是本 fork 自己写下的应对范式：
**保留空桩语义（未配置即 no-op），只在配了出口时注入副作用**。上游也认这个模式（`b240789fea feat(notification): fill four more OSS notification stubs`）。

### 已由本 fork 填过的

| 类别 | 桩 | 出口 |
|-|-|-|
| 通知 | Agent 介入、定时任务结果、图片/视频完成 | Gotify（`GOTIFY_NOTIFY_*` 开关） |

### 还有价值的空桩（可填）

| 类别 | 插槽 | 说明 | 难度 |
|-|-|-|-|
| 通讯录 | `src/business/server/contact/addressBook.ts` | `getAddressBook` 返回 `emptyAddressBook`，`areMutualContacts` 恒 `false`。**频道已恢复 → 私信/共享访客功能目前是残缺的**，因为这个插槽没填 | 中 |
| 分享发布 | `packages/business-server/src/canvasPublish.ts` | 抛 `Canvas publishing is not available in this deployment`。需对象存储 + 公网子域名 | 中（本部署已有公网域名） |
| 文件/页面分享 | `src/business/client/features/FileShare`、`PageShare`、`HtmlPageShareButton` | 分享按钮空壳 | 中 |
| 会话分析 | `useBusinessConversationAnalytics` | 统计埋点 | 低 |
| 文档字数限制 | `useBusinessDocumentCharLimit` | 商业版才限字数 → 自部署可放开 | 低（白送） |

### 不建议填的空桩（依赖云服务或单人无意义）

| 类别 | 文件 | 原因 |
|-|-|-|
| 计费/额度 | `runFee` `spendGate` `machine-payments/*` `workspaceCredits` `storageOverage` `topUp` `subscription` | 需要账单中枢与支付渠道 |
| Workspace 团队 | `workspaceMember` `workspaceTeam` `trpc-middlewares/rbacPermission` `workspaceAuditLog` `workspaceApiKey` | 单用户自部署没有多租户语义 |
| Sandbox | `sandboxRun` `sandboxStorage*` | 需外部沙箱服务（E2B 类）|
| 托管设备 | `managedDevice` `deviceAgentRunCredential` | 需云端设备编排 |
| 其它 | `referral` `accountDeletion` `openapiUsage` `topicAnalysis` | 低价值 |

## 四、恢复优先级建议

1. **Agent Share** —— 只删 UI，服务端齐全，60 文件，成本 ≈ 频道的 1/8。
2. **通讯录 Contact** —— 频道恢复后它的缺失变成实际缺陷（私信、共享访客取不到人），必须补。
3. **分享发布（Canvas/Page/File）** —— 有公网域名，可自建；纯增量。
4. 其余按需，不要为了「功能完整」去碰计费与 Workspace。

## 五、验证一个功能能不能恢复，跑这三条

```bash
cd /vol1/1000/docker/Services/lobehub-src
# 1) 这个功能是被删了，还是被换成空桩？
git log --oneline -i --grep="<功能名>" --grep="business slot\|open-source tree"
# 2) 抽离前删了哪些文件、删了多少
git diff-tree --no-commit-id --name-status -r --diff-filter=D <commit>
# 3) 数据层还在不在（在 = 可恢复）
ls packages/database/src/schemas/<表>.ts apps/server/src/routers/lambda/<router>.ts
```

## 来源

- 现场源码：`/vol1/1000/docker/Services/lobehub-src`，基线 `v2.3.7-32-g370ff2d9a7`
- 上游提交：`313dad1432` `e415f32329` `ab5ec4c81d` `fcd202e8ae` `bbefd5f523` `b240789fea`
- 本 fork 已恢复样板：`370ff2d9a7`（Channel，463 文件）

## 六、单账号部署的适用性（2026-12-05 判定）

**前提**：本实例只有一个账号（admin 自用）。商业版功能大多是「多人协作」或「对外服务」模型，账号数直接决定有没有使用者。

| 功能 | 单账号是否值得恢复 | 判据 |
|-|-|-|
| **通讯录 Contact** | ❌ **不需要** | 它是「人的目录」。唯一用法是跨用户：私信别人、把成员拉进群、经分享访问别人的 Agent。单账号下所有人都查不到，恢复也是空表。 |
| **Agent Share** | ❌ **基本不需要** | 访客**必须登录本实例账号**才能进（`shareChat` 全部逻辑以 `visitorUserId` 驱动；`getSharedAgent` 遇 UNAUTHORIZED 直接跳登录页）。单账号 = 没有访客。例外：愿意给朋友/家人开第二个账号时才有意义。 |
| **Channel 频道** | ✅ **恰恰最有价值** | `channel_members` 的约束是 `actorType IN ('user','agent')` —— 成员可以是 Agent。单账号下就是「你 + 几个 Agent 在同一个频道里协作」，不依赖通讯录。 |
| 计费 / Workspace / Sandbox / 托管设备 | ❌ 不要 | 同上，账号模型不匹配且依赖云服务。 |

### 关键结论

**恢复商业版功能前，先问「这个功能的用户模型需要几个账号」。**
单账号部署下，凡是靠「人 ↔ 人」运转的功能（通讯录、分享给访客、团队协作）都不值得恢复；能自己跟自己用的功能才有价值。

已恢复的频道之所以有价值，不是因为它是「协作频道」，而是因为 **Agent 可以当成员**——这是单账号下唯一能成立的协作形态。

### 验证命令

```bash
# 频道成员是否允许 Agent
rg -n "actor_type_check|actorType IN" packages/database/src/schemas/channel.ts
# 频道对通讯录的依赖面（应只有跨用户分享访问）
rg -n "addressBook|areMutualContacts" apps/server/src/services/channel/ChannelService.ts
# 分享访客是否强制登录
rg -n "visitorUserId|UNAUTHORIZED" apps/server/src/routers/lambda/shareChat/
```
