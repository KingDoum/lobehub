# FORK.md — 本仓库是 LobeHub 的私有 fork

> **上游**：https://github.com/lobehub/lobehub（remote 名 `origin`）  
> **本仓库**：https://github.com/KingDoum/lobehub（remote 名 `mine`）  
> **当前基线**：`v2.3.4` ｜ 分支 `release/v2.3.x`  
> **部署镜像**：`lobe-custom:release-v2.3.4`（容器 `lobe-database`）

这个文件是 fork 的入口。**所有补丁的事实以本目录为准**。飞书《LobeHub Fork 维护指南》是操作 SOP，**滞后于代码**：它没有覆盖 P-03（mini 模型默认值）、P-05（Agent Signal 开关）、P-06（定时任务原子锁）、P-07（记忆抽取同步化）、P-08（downstash 兼容）这几族补丁。

## 为什么 fork

上游 Community Edition 满足自部署的绝大部分需求，但有若干行为对单人长期使用不友好（工具结果被截断、通知只推手机不落站内、长任务超时太短、mini 模型成本）。这些都能用**小范围、低冲突**的补丁解决，且不需要碰上游的商业接缝。

**不做的事**：不改上游的业务分层（`business-server` / `business`），不试图把 cloud 能力搬回 OSS。fork 只做「上游不打算做、但自部署确实需要」的增量。

## 文档地图

| 文件                                                                       | 内容                                                                   | 什么时候读                                       |
| -------------------------------------------------------------------------- | ---------------------------------------------------------------------- | ------------------------------------------------ |
| [`docs-fork/01-patches.md`](docs-fork/01-patches.md)                       | **补丁台账**：每个补丁的动机、改动、验证方式、rebase 风险              | 想改代码 / 升级前预检 / 怀疑某个行为是补丁造成的 |
| [`docs-fork/02-build-release.md`](docs-fork/02-build-release.md)           | 构建触发、GHA 产物获取、镜像命名                                       | 改完代码要出镜像                                 |
| [`docs-fork/03-deploy-topology.md`](docs-fork/03-deploy-topology.md)       | 容器、卷、端口、环境变量、回滚点                                       | 部署 / 回滚 / 排查环境问题                       |
| [`docs-fork/04-troubleshooting.md`](docs-fork/04-troubleshooting.md)       | 踩坑索引（症状 → 原因 → 处理）                                         | 出问题时先查这里                                 |
| [`docs-fork/05-mcp-connector.md`](docs-fork/05-mcp-connector.md)           | MCP 连接器的描述透传（补丁 P-13）专项                                  | 关心「模型看不到连接器功能描述」                 |
| [`docs-fork/06-oss-restore-map.md`](docs-fork/06-oss-restore-map.md)       | 商业版功能抽离与 OSS 恢复地图                                          | 判断某个能力为何消失、是否值得恢复               |
| [`docs-fork/07-channel-roundtable.md`](docs-fork/07-channel-roundtable.md) | Channel 多 Agent 圆桌（补丁 P-18）专项：设计、使用、状态机、验收和待办 | 继续开发 / 排查 / 升级 Channel 圆桌              |
| [`docs-fork/08-windows-desktop.md`](docs-fork/08-windows-desktop.md)       | Windows Desktop 私有分发、自建后端、构建和更新策略                     | 构建 / 安装 / 排查 Desktop 或调整默认服务器      |

## 三条硬规则

1. **`docs-fork/` 与 `FORK.md` 上游永不创建** —— 这是 rebase 零冲突的前提，也是补丁台账放在仓库里而不是飞书里的原因。
2. **补丁必须能一句话说清动机，且能给出验证方法** —— 做不到的补丁不进 `01-patches.md`。
3. **升级后必须重新验证补丁在位** —— `git merge-base --is-ancestor` 只证明 rebase 成功，不证明补丁还在。见 `02-build-release.md` 的验证清单。

## 快速状态

```bash
cd /vol1/1000/docker/Services/lobehub-src
git status --short                      # 有没有未提交的补丁
git log --oneline HEAD --not v2.3.4     # 本 fork 相对基线的 commit
git diff --stat v2.3.4 HEAD             # 改了哪些文件
```
