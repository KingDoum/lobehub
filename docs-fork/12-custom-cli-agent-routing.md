# LobeHub 定制 CLI 打包与 Agent 自动选择开发说明

2026-12-19 · v1.0 · 待指挥官接手 · 自用 NAS / zsh

## 1. 交付目标

Agent 继续输入 `lh`。在符合条件的 NAS zsh 会话中，执行前按命令选择一次程序。例如 `lh doc view` 走全局 CLI，`lh channel create-thread` 走用户目录的 `lh-custom`。手册查询与执行选择同一个版本。普通终端继续使用全局 CLI，用户也能显式调用 `lh-custom`。

GitHub Actions 从同一份 Fork 提交构建独立的 npm 压缩包，供 NAS 用户级安装。第一期只覆盖频道业务命令。保持全局 `lh`、连接进程、登录状态、工作区和 Agent 提示词不变。Windows、其他 shell、运行中的连接进程迁移另行立项。

## 2. 开工先核对现场

交接快照为 `release/v2.3.9-channel-project`，HEAD `adb0bf41f8`，仓库 CLI `0.0.452`。下面的草稿均未跟踪，新克隆或新 worktree 中不会自动出现。先在 NAS 原工作区核对并按路径保留草稿，避免混入移动端、频道服务端和 P-25 等在途改动。不要执行全目录暂存或清理。

| 位置 | 交接时的实际状态 | 接手动作 |
| --- | --- | --- |
| `.github/workflows/build-custom-cli.yml` | 草稿支持手动触发及推送 `release/v*` | 首版收窄触发范围，见第 4 节 |
| `scripts/lh-custom/agent.zsh`、`scripts/lh-custom/agent.test.zsh` | 分流函数和替身测试 | 补缺失入口、隔离环境和退出码用例 |
| `scripts/lh-custom/pack.sh`、`scripts/lh-custom/install.sh` | 打包与用户级安装草稿 | 验证真实安装、版本、回退和首次安装失败 |
| `scripts/lh-custom/source.sh` | 临时源码启动器 | 仅供开发排查，不随正式包安装 |
| `~/.zshenv` → `~/.config/lobehub/agent.zsh` | 已存在，当前 Agent zsh 已加载 `lh` 函数 | 先只读核对，避免重复追加或覆盖用户配置 |
| `~/.local/bin/lh-custom` | 已存在，通过 Bun 直接运行工作区 `apps/cli/src/index.ts` | 当前没有版本隔离，切分支或修改源码会影响后续调用 |

**临时规避**。在当前 zsh 中用 `command lh --version` 可跳过函数查看全局版本。需要在当前 shell 恢复全局行为时，先用 `type lh` 确认函数来源，再用 `unfunction lh`。新开的合格 zsh 会重新加载配置。持久停用需备份并仅移除 `~/.zshenv` 中对应的加载块，保留其他配置。无需重启连接服务。

本说明不代表已完成 CI、安装或线上联调。现有角色提示词若直接调用仓库源码、绝对路径或 `command lh`，会绕过分流。先盘点实际调用方式，记录绕过点，不擅自改角色。

## 3. M1　让命令选择可预测

**范围**。加载时与每次调用时都检查 `LOBEHUB_AGENT_ID`、`LOBEHUB_OPERATION_ID` 非空。它们仅用于识别会话，权限继续由服务端判断。用参数数组匹配，允许最前面有一个 `man`，只在匹配时略过它，执行时原样传递所有参数。

| 输入（含对应的 `lh man …`） | 目标 |
| --- | --- |
| `channel`、`channel -h`、`channel --help`、`channel help` | `lh-custom`，让 Agent 看得到定制命令 |
| `channel inspect`、`publish`、`propose`、`create-thread`、`post`、`archive-thread`、`unarchive-thread`（均在 `channel` 下） | `lh-custom` |
| `channel history`、其他未列命令、全局 `--version`、无法识别的前置选项 | 原全局 `lh` |
| 缺任一会话标识 | 原全局 `lh` |

- 保持 `PATH` 不变。定制入口使用固定用户路径，全局入口用 `command lh` 避免递归。子进程直接执行可执行文件、`zsh -f`、非 zsh 环境不会自动获得函数。
- 已匹配的定制入口缺失或不可执行时，向标准错误输出路径和修复提示，返回非零。任何已启动的命令只运行一次，透传退出码、标准流和原始参数。超时、接口缺失、权限拒绝均禁止换版本重发，尤其是发消息、建线程和归档。
- 明确 `lh man` 根目录仍来自全局版。需要发现频道能力时查 `lh man channel`。不输出凭据、环境变量值、消息正文或完整请求。
- 维护一份命令清单，或用一致性测试约束路由、安装验证和 CI，防止三处各自更新。不要将整个 `channel` 命名空间无条件转发。

## 4. M2　独立构建和可追溯产物

1. 先核对远端可见性和发布授权。上次查询显示远端公开，仓库说明称私有。未确认前只做本地开发，不上传源码、产物或生产数据。当前分支推送还匹配 `.github/workflows/build-custom.yml` 的 Docker 构建。独立 CLI 工作流无法阻止其他工作流触发。
2. 首次验证用授权的独立构建机，或在允许的仓库使用 `workflow_dispatch`（工作流需已在默认分支注册）。若需首次分支验证，限定专用非 release 测试分支并先审查其他触发器。首版移除草稿中的宽泛 push 触发，后续按需与版本发布同步。权限仅需 `contents: read`，不发布 npm、镜像或 Release。
3. 复用仓库环境和锁文件，核对 `apps/cli/package.json` 的 Node 要求（当前 `>=22.15`）。在构建机运行 CLI 的 `prepublishOnly`，包含报告模板、CLI 构建、模板复制和手册生成。只在干净的目标提交构建，禁止把未提交工作区标成 HEAD 产物。
4. 在临时目录组包。包名 `lh-custom`，仅暴露 `lh-custom`，保留运行依赖、模块类型、Node 要求、`dist/index.js`、`dist/maintenanceWorker.mjs` 和相关资源。记录完整 `gitHead`，版本示例 `0.0.452-fork.<12位提交号>`。验证 `apps/cli/src/pkg.ts` 读取的运行时版本与包元数据一致，不能只看文件名。
5. 在空目录安装 tgz，检查 `.bin/lh` 不存在，验证版本和七个命令的帮助与手册。检查包文件列表，排除 `.env`、凭据和本机配置。通过后上传 tgz 和 `SHA256SUMS`，产物名带完整 SHA，建议保留 14 天。归档包可能仍需联网安装 npm 依赖，不承诺离线运行。

## 5. M3　用户级安装与回退

- 开发验证用临时 `HOME`，隔离凭据、npm 配置和已有入口。正式切换另获授权。校验可信工作流来源、目标提交、唯一 tgz、摘要和 Node 版本。与包同源的校验文件只能证明一致性，不能单独证明来源可信。
- 在 `~/.local/share/lh-custom/` 下新建版本目录，禁用 npm 安装脚本。通过版本、命令帮助、手册检查后，备份当前入口，使用同文件系统内的临时链接原子替换 `~/.local/bin/lh-custom`。失败保留原入口。禁止全局安装、替换 `lh` 或修改服务启动配置。
- 保存上一版本路径、入口类型和 SHA。回退时恢复原链接或原文件并核对版本。首次安装原本无入口时，先关闭分流再移除本次入口。若上一版是源码启动器，恢复后仍随工作区变化，需明确记录。保留最近一次可用安装目录，避免产物过期后无法回退。
- **服务端依赖**。`create-thread` 依赖 `channel.startThread`。核对 `apps/cli/src/api/channel.ts`、`apps/server/src/routers/lambda/channelHistory.ts` 和 [P-25 台账](01-patches.md)。安装 CLI 不会部署服务端。旧服务端缺路由时明确提示版本不匹配，禁止自动改发主频道或反复创建。

## 6. 自用验收与交付证据

工程师用替身和临时目录完成下表，审计官重点核对写命令调用次数、包来源、全局入口和回退。连接类命令仅用替身测试，禁止操作真实连接。无需多设备矩阵。

| 验收点 | 最小证据 |
| --- | --- |
| 分流 | `zsh -f scripts/lh-custom/agent.test.zsh` 通过。补齐缺任一标识、加载后撤销标识、普通终端、未知命令、入口缺失及不可执行 |
| 写操作 | 替身返回 42，调用记录仅一条，退出码仍为 42。含空格、星号、空参数和换行的参数逐项一致 |
| 安装 | 临时 HOME 完成 A → B → A，另测损坏包、错误 SHA、首次无旧入口。全局 `lh` 路径与摘要不变 |
| 构建 | 提供构建记录、提交号、包版本、摘要、七组帮助和手册检查结果。CI 实际执行分流测试 |
| 产品行为 | 在独立测试环境用一个 Agent、一个测试频道验证 `lh man channel` 和一次主动开线程，核对仅新增一个线程。旧服务端错误用模拟响应覆盖 |

NAS 只做定向检查，不运行 Next.js 编译、全仓类型检查或全量 lint。高内存命令遵守 `sh scripts/nasHeavy.sh` 约束。没有独立环境时标注未验项，禁止在生产频道试发。按项目验收规则记录所需证据，手册可见不能证明服务端调用成功。

## 7. 上游升级与结案

每次同步上游时比较新旧 tag 的 `apps/cli/src/commands/channel.ts`、`apps/cli/src/api/channel.ts`、`apps/cli/package.json`、`packages/types/src/channelCli.ts` 和服务端路由。逐项决定保留、适配或移除补丁。同步核对 Agent 提示中写死的命令，保留回归用例。

已核对 `v2.3.10` 将创建命令改为 `channel thread create`，保留隐藏别名 `channel create-thread`。升级到该版时补齐 `thread` 层帮助与新命令的精确匹配，测试新旧入口各自只执行一次。隐藏别名可能不会生成独立手册，按实际生成结果调整检查并引导到规范命令。升级前不要向当前版强行发送新语法。

每次上游升级还要核对以下交付契约，不能只因现有 CI 绿灯就跳过：

1. 分流：比较频道子命令帮助和 CLI 提示，更新 `channel-commands` 后同步校验摘要，运行 `zsh -f scripts/lh-custom/agent.test.zsh`。新增命令未确认前必须继续走全局入口，清单异常时保持阻断。
2. 构建：比较 `apps/cli/package.json` 的 Node 下限、`tsdown.config.ts` 的入口与资源、报告复制和手册生成。`pack.sh`、`verify-artifact.mjs` 与工作流 artifact 文件名/布局需一起调整，运行 `sh scripts/lh-custom/pack.test.sh`；保持构建资源精确白名单。
3. 安装：比较 `apps/cli/src/pkg.ts` 的版本读取方式、包名、bin 和依赖。安装器必须继续用 GitHub 运行、工作流、提交、artifact 名称和 zip 摘要绑定来源，完整读取 artifact 分页并核对 `total_count`，再运行 `sh scripts/lh-custom/install.test.sh`。不要把同源摘要当成来源证明。
4. 服务端：若上游修改 `channel.startThread` 入参、返回或权限，核对 P-25 路由、CLI API 包装和旧服务端缺路由测试。客户端缺路由只能报告版本错配，不得改发主频道或自动重试写操作。
5. 文档：更新 [补丁台账](01-patches.md) 中 P-25/P-26、[构建发布手册](02-build-release.md) 的 artifact 名称与安装回退步骤，并明确“源码完成、CI 通过、NAS 切换、服务端兼容、真实 Agent 验证”各自状态。没有独立环境时保留未验标记，禁止在生产频道试发。

指挥官按 M1、M2、M3 分阶段验收。交付时将补丁和回归点补入 [补丁台账](01-patches.md)，将可信产物获取、安装和回退流程补入 [构建发布手册](02-build-release.md)。结案分别写明源码完成、CI 通过、NAS 切换、服务端兼容和真实 Agent 验证状态。未经授权不推送、不部署、不更改真实用户配置。
