# FORK.md — 本仓库是 LobeHub 的私有 fork

> **上游**：https://github.com/lobehub/lobehub（remote 名 `origin`）
> **本仓库**：https://github.com/KingDoum/lobehub（remote 名 `mine`）
> **当前基线**：`v2.3.7` ｜ 分支 `release/v2.3.7`
> **部署镜像**：`lobe-custom:release-v2.3.7-ntfy`（容器 `lobe-database`）｜ 迁移水位 `235`

这个文件是 fork 的**唯一入口**。各项操作都有对应入口，不要互相引用：

| 事实 | 真源 |
|-|-|
| 有哪些补丁、为什么、怎么验证 | `docs-fork/01-patches.md` |
| P-27 自治 2.0（开发分支，默认关闭，未部署） | [架构和运维](docs-fork/14-autonomy.md) · [验收记录](docs-fork/14-autonomy-acceptance.md) |
| 服务端升级 / 部署 / 回滚 / 改 .env 怎么操作 | **`lobehub-ops` 脚本**（`/usr/local/bin/lobehub-ops`，源码 `Services/lobe-chat-db/lobehub-ops.sh`）；手册见知识库 `技术主管/lobehub-ops 运维工具手册` |
| NAS 定制 CLI 怎么发布 | `scripts/lh-custom/`，见 `docs-fork/02-build-release.md` §7–8 和知识库《LobeHub Fork 当前维护与升级 SOP》§1.10 |
| 构建怎么触发、产物怎么拿 | `docs-fork/02-build-release.md` |

飞书《LobeHub Fork 维护指南》只是历史 SOP，**滞后于代码**；规则冲突时以上表为准。

## 为什么 fork

上游 Community Edition 满足自部署的绝大部分需求，但有若干行为对单人长期使用不友好（工具结果被截断、通知只推手机不落站内、长任务超时太短、mini 模型成本、图片模型不跟进新版本）。这些都能用**小范围、低冲突**的补丁解决，且不需要碰上游的商业接缝。

**不做的事**：不改上游的业务分层（`business-server` / `business`），不试图把 cloud 能力搬回 OSS。fork 只做「上游不打算做、但自部署确实需要」的增量。

## 文档地图

| 文件                                                                       | 内容                                                                   | 什么时候读                                       |
| -------------------------------------------------------------------------- | ---------------------------------------------------------------------- | ------------------------------------------------ |
| `/usr/local/bin/lobehub-ops`（知识库手册）                                 | **服务端运维入口**：status / doctor / check / pull / deploy / verify / rollback / env | 任何升级、部署、回滚、改 .env                    |
| [`docs-fork/01-patches.md`](docs-fork/01-patches.md)                       | **补丁台账**：每个补丁的动机、改动、验证方式、rebase 风险              | 想改代码 / 升级前预检 / 怀疑某个行为是补丁造成的 |
| [`docs-fork/02-build-release.md`](docs-fork/02-build-release.md)           | 构建触发、GHA 产物获取、镜像 revision 校验                             | 改完代码要出镜像                                 |
| [`docs-fork/03-deploy-topology.md`](docs-fork/03-deploy-topology.md)       | 容器拓扑、卷、环境变量、回滚点（**操作走 lobehub-ops**）               | 部署 / 回滚 / 排查环境问题                       |
| [`docs-fork/04-troubleshooting.md`](docs-fork/04-troubleshooting.md)       | 踩坑索引（症状 → 原因 → 处理）                                         | 出问题时先查这里                                 |
| [`docs-fork/05-mcp-connector.md`](docs-fork/05-mcp-connector.md)           | MCP 连接器的描述透传（补丁 P-13）专项                                  | 关心「模型看不到连接器功能描述」                 |
| [`docs-fork/06-oss-restore-map.md`](docs-fork/06-oss-restore-map.md)       | 商业版功能抽离与 OSS 恢复地图                                          | 判断某个能力为何消失、是否值得恢复               |
| [`docs-fork/07-channel-roundtable.md`](docs-fork/07-channel-roundtable.md) | Channel 多 Agent 圆桌（补丁 P-18）专项：设计、使用、状态机、验收和待办 | 继续开发 / 排查 / 升级 Channel 圆桌              |
| [`docs-fork/08-windows-desktop.md`](docs-fork/08-windows-desktop.md)       | Windows Desktop 私有分发、自建后端、构建和更新策略                     | 构建 / 安装 / 排查 Desktop 或调整默认服务器      |

## 四条硬规则

1. **`docs-fork/` 与 `FORK.md` 上游永不创建** —— 这是 rebase 零冲突的前提，也是补丁台账放在仓库里而不是飞书里的原因。
2. **补丁必须能一句话说清动机，且能给出验证方法** —— 做不到的补丁不进 `01-patches.md`。
3. **升级后必须重新验证补丁在位** —— `git merge-base --is-ancestor` 只证明 rebase 成功，不证明补丁还在。
4. **运维不手写命令** —— 服务端升级 / 部署 / 回滚 / 改 `.env` 一律用 `lobehub-ops`。手写 `sed -i` + `docker compose up` 正是历史上漏备份、漏验收、误用 `down` 断网关的来源。

## NAS 定制 CLI（P-26）

每次升级核对 [频道命令与兼容性](docs-fork/12-custom-cli-agent-routing.md) 和 P-25 `channel.startThread`。需要更新时按 [构建与回退手册](docs-fork/02-build-release.md) 单独触发 `Build custom CLI`，核对目标提交后安装用户级 `lh-custom`。同版本 `agent.zsh`、`channel-commands` 和 `validate-command-list.sh` 需一起配置并在新 Agent zsh 中核验。保留官方全局 `lh` 和连接进程。分别记录服务端、CLI 包和分流配置的版本及回退点。

## 快速状态

```bash
lobehub-ops status                      # 镜像 / revision / 版本 / 迁移水位 / 重启数
cd /vol1/1000/docker/Services/lobehub-src
git status --short                      # 有没有未提交的补丁
git log --oneline HEAD --not v2.3.7     # 本 fork 相对基线的 commit
git diff --stat v2.3.7 HEAD             # 改了哪些文件
```
