# 构建与发布

> 目标：改完补丁 → 出镜像 → 拿到 NAS。
> **拉取与部署不要照本文手打**：`lobehub-ops pull --sha <7位> --tag <镜像>` 已包含直连→镜像源→skopeo 兜底与 revision 校验，`lobehub-ops deploy` 包含备份、重建、验收与自动回滚。本文只记**为什么这样**和**容易踩的点**。

## 1. 触发构建

```bash
cd /vol1/1000/docker/Services/lobehub-src
git add -A
git commit -m "✨ feat(scope): 说明"
git push mine release/v2.3.7
```

- `build-custom.yml` 的触发分支是 **`release/v2.3.*`**，别的分支不会触发。
- fork 分支被 rebase 重写后才需要 `--force`；正常追加提交用普通 push，先 `git fetch mine` 确认远端没有别人的提交。
- 推完去 Actions 页看 `Build Custom LobeHub Artifacts`，并行两个 job：
  - `Build`：构建并推送 Docker 镜像，正常 **9–17 分钟**（有 layer cache 约 9 分钟）。
  - `Build Windows Desktop`：Windows 安装包，见 [`08-windows-desktop.md`](08-windows-desktop.md)。
- 本机 pre-commit 钩子会跑 `oxlint`。若该二进制在当前 CPU 上崩（`SIGILL` / `Illegal instruction`），用 `git commit --no-verify` 提交，并在交付记录里写明"本地 lint 未跑，以 CI 为准"。

## 2. 获取产物：优先 GHCR

镜像 tag 规则：`sha-` + **7 位短 sha**（`git rev-parse --short=7 HEAD`）。

```bash
lobehub-ops pull --sha ca55fa0 --tag lobe-custom:release-v2.3.7-nb3
```

- 脚本内部顺序：`docker pull` → `ghcr.nju.edu.cn` → `skopeo + 代理 + http2client=0` → artifact 兜底。
- **不要用 Actions artifact**：实测约 3 MB/分；同一产物 GHCR 3 分 51 秒拉完。
- `/v2/` 直接报 `EOF` 的成因与判据见 [`04-troubleshooting.md`](04-troubleshooting.md) §8，本文不重复。
- 后缀用于区分同一基线上的多次重建（`-nb21`、`-ntfy`、`-nb3`）。**不要复用旧 tag**，否则回滚无法区分。

## 3. 验证镜像真的来自本次代码

```bash
docker inspect lobe-custom:release-v2.3.7-nb3 \
  --format '{{index .Config.Labels "org.opencontainers.image.revision"}}'
```

输出应与 `git rev-parse HEAD` 一致。**不要只看 tag 名字**——tag 是人打的，label 才是构建时写进去的。`lobehub-ops pull` 会自动比对，失败即中止。

## 4. 构建失败的常见原因

| 症状                          | 原因                               | 处理                                                    |
| ----------------------------- | ---------------------------------- | ------------------------------------------------------- |
| Actions 根本没有 run          | 推送分支不匹配 `release/v2.3.*`    | 确认分支名                                              |
| API 返回 **422**              | fork 仓库 Actions 被平台侧禁用     | 仓库 Settings → Actions 重新启用                        |
| `pnpm patch` 失败             | 依赖漂移，patch 与新版依赖不匹配   | 见 `04-troubleshooting.md` §1                           |
| 构建 OOM / 超时               | GHA runner 资源                    | 重跑；持续失败再查 layer cache                          |
| Windows Desktop 没有 artifact | 安装包未生成或路径变化             | 查 `Verify Windows installer` job 与 `apps/desktop/release/` |

## 5. 升级 rebase 后的补丁在位检查

`git merge-base --is-ancestor` 只证明 rebase 成功，**不证明补丁还在**。判据三条：

1. 补丁 commit 数量对得上：`git log --oneline HEAD --not v<新版本> | wc -l`
2. 台账里登记的**每个补丁文件**都有差异 —— 文件清单从 `01-patches.md` 的 `**文件**` 字段取，本文不再维护第二份（历史上两处清单已经漂移过）。
3. 相关单测通过；本机跑不了时以 CI 为准（见 `04-troubleshooting.md` §5）。

## 6. 版本判定：看迁移水位，不看 `/api/version`

```bash
docker exec lobe-postgres psql -U postgres -d lobe -t -c \
  "SELECT max(id) FROM drizzle.__drizzle_migrations;"
```

`/api/version` 有过显示旧版本号的历史（tag 未同步）。**迁移水位变化才是真正的升级信号**。`lobehub-ops status` 已内置该查询。

## 7. 定制 CLI：可信产物与用户级安装

定制 CLI 使用单独的 `Build custom CLI` 工作流，仅支持手动 `workflow_dispatch`，不随分支推送自动构建，也不发布 npm、镜像或 Release。每次成功运行只产生一个 `lh-custom-<完整提交号>` artifact，保留 14 天，内有 tgz、`SHA256SUMS`、`BUILD-INFO` 和本次构建的根/CLI 锁文件。`BUILD-INFO` 记录完整提交号、包版本、tgz 与锁文件摘要、Node 版本以及七组帮助与手册检查结果。

安装前先确认来源是可信仓库的手动成功运行。`gh` 必须能读取该仓库的 Actions 元数据并下载 artifact；脚本会再次查询运行和 artifact 并校验 GitHub 计算的 zip 摘要，不把同源 `SHA256SUMS` 单独当作来源证明。

```bash
cd /vol1/1000/docker/Services/lobehub-src
scripts/lh-custom/install.sh \
  --repository <owner/repo> \
  --run-id <workflow-run-id> \
  --commit <完整40位提交号>
```

如果已经下载 Actions artifact zip，可追加 `--artifact-zip <zip路径>`；脚本仍会查询 GitHub 元数据，并要求 zip 摘要与 GitHub 返回值一致。安装器只写用户目录：

- 新版本安装到 `~/.local/share/lh-custom/releases/`，使用隔离 npm 配置和 `--ignore-scripts`。
- 安装后核对包元数据、唯一 `lh-custom` 入口、Node 下限、运行时版本和七组频道帮助/手册。
- 最后才用同目录临时链接原子替换 `~/.local/bin/lh-custom`，不调用或替换官方全局 `lh`，也不修改 PATH、登录态或服务启动配置。
- 包的运行依赖仍需从 npm 获取；该安装流程不承诺离线安装。

正式安装使用独立构建的版本包。`scripts/lh-custom/source.sh` 只用于开发排查，直接从工作区运行的源码入口不得配置为长期使用的生产入口。CLI 的 JavaScript 运行依赖会打入单文件供桌面嵌入式入口使用；`Build custom CLI` 工作流会在无 `node_modules` 的临时目录检查版本与 `channel inspect --help`。

归档保留期过后，已安装目录仍可用于回退，但不要把旧 artifact 当成新的可信下载来源。

## 8. 定制 CLI：回退与服务端兼容

正常回退只恢复上一个入口，不删除当前或上一版本目录：

```bash
scripts/lh-custom/rollback.sh
```

脚本先核对当前入口仍指向保留的 release 及其安装记录，不要求已经损坏或失去执行权限的当前版本还能启动。随后在同目录准备旧文件或旧链接，原子恢复并保留当前 release 供排查。受管旧版本会先核对目标路径和 SHA，通过后才执行版本检查；目标在检查前发生变化时不会运行该目标，也不会切换入口。判断受管归属同时依据原始链接路径和安装记录：即使整个旧 release 目录已移走，原始链接仍表明它属于受管安装，缺少可核实的记录或有效 SHA 时不会因为目录消失而把目标降级为可变源码。兼容缺少新标记的旧安装记录时也重新按原始链接判断。旧入口是指向源码或全局文件的链接时，状态会标记为可变来源，目标变化时明确警告后恢复原链接，因此恢复后仍会随那个目标变化。

普通文件若使用与 `scripts/lh-custom/source.sh` 相同的 Bun 源码启动方式，也会记录为可变源码启动器。启动器文件本身的 SHA 仍必须匹配备份；工作区源码版本变化时，回退会明确警告并恢复启动器，而不是把版本漂移误判为启动器损坏。

首次安装在原本没有 `lh-custom` 时没有可恢复入口。先关闭分流，再显式删除本次入口：

1. 备份当前配置，停止在 `~/.zshenv` 或 `~/.config/lobehub/agent.zsh` 中加载 `scripts/lh-custom/agent.zsh`，并新开 zsh 确认不再定义 `lh` 函数。只在当前 shell 执行 `unfunction lh` 不足以关闭后续会话。
2. 确认新终端已经走官方 `lh`，再运行：

```bash
scripts/lh-custom/rollback.sh --routing-disabled
```

不要用删除整个 `~/.local/bin`、替换全局 `lh` 或重启服务来替代回退。历史 release 暂不自动清理，确保最近一次可用产物过期后仍可回退。

`lh channel create-thread` 还需要服务端部署 P-25 的 `channel.startThread`。安装 CLI 不会部署服务端。旧服务端缺少该过程时，客户端会说明 `channel.startThread` 不存在并提示核对路由和 CLI 版本，只执行一次写调用，不会改发主频道或反复创建；处理办法是补齐同版本服务端，不能靠重试 CLI 解决。完整上游升级核对项见 [定制 CLI 分流说明](12-custom-cli-agent-routing.md)。

## 9. 2026-12-26 v2.3.10 → v2.3.11 实录

- 上游正式版：`v2.3.11`。`v2.3.12-canary.*` 未跟进。
- 发布提交：`263faa7a5d42ad021f430d137d9ee64399a39766`，由 `v2.3.11` 合并现有 `release/v2.3.10` 定制提交后，再加入频道与 Codex 记忆会话改动。
- `lobehub-ops check v2.3.11 v2.3.10`：14 个补丁文件零重叠，真重叠面 1 个文件，新增上游 SQL 为 0，未发现 DROP/TRUNCATE 或改列类型。试合并无冲突。
- 镜像构建：`Build Custom LobeHub Image` 已推送 `ghcr.io/kingdoum/lobehub:sha-263faa7`，OCI revision 与发布提交一致。`Test Selected Files` 成功，Windows Desktop 子任务成功。
- 定制 CLI：手动运行 `51887835857` 成功，artifact `lh-custom-263faa7a5d42...` 已安装，版本为 `0.0.452-fork.263faa7a5d42`。频道路由切换到 `$HOME/.config/lobehub/routing/263faa7a5d42...`，`lh man channel create-thread` 通过。
- 部署验收：`lobehub-ops deploy` 备份数据库 240 MB，镜像从 `lobe-custom:release-v2.3.10-c51e26c` 切换到 `lobe-custom:release-v2.3.11-263faa7`。迁移水位 `254 → 255`，接口、Gateway、SPA、RestartCount 和话题消息关联全部通过。独立 `verify standalone` 再次通过。
- 备份与回退：部署日志在 `backups/deploy.20261226_113021.log`，上一镜像保留为 `lobe-custom:release-v2.3.10-c51e26c`。未执行 `docker compose down`。
