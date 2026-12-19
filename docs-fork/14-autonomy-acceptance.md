# 自治 2.0 专项验收记录

2026-12-20，分支 `feat/autonomy-v2`，基线 `1872e0a496`。代码提交 `c43af4f5ee`。本记录对应开发环境，未获产品验收结论，禁止据此启用生产。

## 执行与审查

主会话能确认 GPT-6，负责公共接口、迁移、运行时、产品整合和测试。原生子代理按指定模型创建。三名 `gpt-6-luna` 分别负责督办、验收和学习。督办工程师交叉检查学习，验收工程师交叉检查督办与集成。`gpt-6.3-astra` 以技术主管身份独立审查，未担任主会话。审查提出缺省触发来源、用量、人工验收、采纳反馈、命令证据与审批冲突等问题。主会话完成修复并定向复测。未创建永久助手。

## 场景与证据

下表的通过范围限于对应断言。E 表示 `apps/server/src/services/autonomy/__tests__/execution.db.test.ts`，R 表示 `review/index.db.test.ts`，L 表示 `learning/index.db.test.ts`，P 表示 `supervision/policy.test.ts`。E、R、L 使用隔离 PGlite。E 模拟派发，部分测试模拟评审。R 使用真实数据库关联，模拟模型和对象读取。PG 使用独立的临时 PostgreSQL，仅建外键和访问控制所需的基础表，真实应用 9002 迁移。

| 编号 | 实际观察                                                                                  | 验证边界                          |
| ---- | ----------------------------------------------------------------------------------------- | --------------------------------- |
| T01  | E 闲聊没有登记                                                                            | 固定样本                          |
| T02  | E、P 方案讨论、问题和否定指令未触发                                                       | 未测多语言真实分布                |
| T03  | E 明确指令登记，隐式故障在工具活动后登记                                                  | 未跑完整聊天入口                  |
| T04  | E、P 承诺后结束进入待派发                                                                 | 未调用真实模型                    |
| T05  | PG 写入等待后退出测试进程，重启数据库，新进程恢复等待并派发一次                           | GitHub 和派发模拟，未重启整套应用 |
| T06  | E 同令牌并发唤醒仅一次生效                                                                | 数据库层                          |
| T07  | E 两个子操作完成后可派发，频道 `replyMentions` 测试覆盖交接                               | 未跑真人频道                      |
| T08  | E 子操作失败进入待决，子任务策略覆盖取消                                                  | 未测真实失联重派                  |
| T09  | R 文件关联缺失或对象不可读均返工                                                          | 未连真实对象存储                  |
| T10  | R 口头声明和异操作证据不足以通过                                                          | 未核实外部交付系统                |
| T11  | R 失败退出码被拒，成功退出码且有附件时通过。E 两批按序推进                                | 评审、派发分段验证                |
| T12  | R 达到返工上限转待决，P 验证退避上限                                                      | 未实测供应商额度耗尽              |
| T13  | E 停止后回调无派发，暂停恢复保留观察                                                      | 已在执行的工具不自动撤回          |
| T14  | E 新请求递增版本，旧审批、重复登记失效                                                    | 未覆盖任意自然语言修订            |
| T15  | E、L 完成后写入、重新检索、采纳、撤销。频道 ProjectLearningService 默认适配器真实读库命中 | 未评估长期相关性                  |
| T16  | L 用户、工作区、Agent 和频道隔离，待审核经验不可检索                                      | 未跑多账号产品流程                |
| T17  | E 注入学习失败后仍 completed，保留有限重试                                                | 故障注入                          |
| T18  | E 待决数据可读，工具审批保留原操作                                                        | 首页未渲染验收                    |
| T19  | E 有效审批只派发一次，过期和越权被拒，工具续接跟踪新操作                                  | 未点击真实审批卡                  |
| T20  | E 首页、会话数据和桌宠状态映射一致                                                        | 未做 Web、Desktop 联屏验收        |
| T21  | E、L 关闭后查询与学习受限                                                                 | 未做全产品关闭回归                |
| T22  | E 持久化用量去重，评审用量计入预算，达到上限阻止新调度                                    | 回调模拟，不能截断在途调用        |
| T23  | PG 两个独立客户端并发扫描仅一次有效派发                                                   | 未运行两个完整应用实例            |
| T24  | E 超时及不确定结果阻止重派，包括同时索要授权的回复                                        | 未接真实支付、部署等回执          |
| T25  | P 排除缺省来源、Goal、Cron 和编排调用。E 阻止 Goal、Cron 候选登记。频道定向回归通过       | 未跑真实 Goal 和 Cron 作业        |

## 复现与实际结果

从仓库根目录执行。PG 脚本依赖本地 PostgreSQL 工具及非 root 账号，使用单独临时目录和 Unix socket，退出时销毁实例。

```sh
export TEST_SERVER_DB=0
sh scripts/nasHeavy.sh bunx vitest run --project server --maxWorkers=1 \
  $(find apps/server/src/services/autonomy -name '*.test.ts' ! -name restart.db.test.ts | sort) \
  apps/server/src/services/channel/projectLearning/ProjectLearningService.db.test.ts --reporter=verbose
sh scripts/nasHeavy.sh sh scripts/testAutonomyRestart.sh
sh scripts/nasHeavy.sh sh -c 'cd packages/database && bunx vitest run --silent=passed-only src/repositories/channel/__tests__/replyMentions.test.ts'
node .agents/skills/lobe-design/scripts/lint-lobe.mjs src/features/Autonomy/index.tsx src/features/HomeInbox/index.tsx src/features/DesktopPet/DesktopPetBubble.tsx src/features/Conversation/ChatInput/index.tsx
```

定向 `bun run check --lint` 检查 46 个文件，无错误。原有行保留 3 项警告，涉及 `replyMentions.test.ts` 的 `prefer-array-find`、`HomeInbox` 的 `preserve-manual-memoization` 和 `ChatInput` 的 `use-memo`。四个界面文件通过设计检查，无警告。服务端 10 个文件 58 项通过，频道 37 项通过。PG 写入和恢复各通过一次，属于同一场景的两阶段，未重复计为两项独立场景。

曾复现 `checkout` 被当作 `check`、不确定结果可经授权重派、异操作工具结果被采信。最后两项在修复前定向测试均失败，修复后纳入服务端回归。Astra 最终确认 T24 优先级、T10 证据范围和经验采纳限制三项源码通过。日志摘录见 [测试证据](./14-autonomy-tests.txt)。

## 未完成与外部条件

- `gh repo view KingDoum/lobehub --json visibility,nameWithOwner` 返回 `PUBLIC`，与任务书的私有 fork 前提冲突。未向公开远端推送代码，未触发 CI，无构建结果。未发现可用的独立私有构建环境。需要私有构建入口，或明确允许将分支公开推送。
- NAS 未执行全仓类型检查、Next.js 编译、生产迁移、功能启用或部署。取得隔离构建后，仍需在无生产数据的独立实例验证真实工具审批、评审模型费用、对象存储、外部构建回执、设备重连、频道失联恢复、Goal 与 Cron 回归，并录制 Web 和桌宠证据。暂无产品验收链接。
- 当前实现的覆盖范围有限。上下文过长采用有界重试和检查点，未实现通用上下文压缩。授权沿用运行时权限和人工审批，缺少通用外部操作回执协议。表格重算、镜像版本、外部 API 和数据库业务断言仍依赖具体工具。模型预算在回调与调度边界生效。
- 经验按已有权限隔离，未自动推断根因、提取任意用户纠正、跨角色发布公共知识或验证真实重复问题率。缺少足够的人工标注和授权范围，不能将命中后返工率视作根因复发率。自动连续换批限于明确分批的低风险普通对话。以上开发缺口须在正式验收前补足或明确收窄范围。
