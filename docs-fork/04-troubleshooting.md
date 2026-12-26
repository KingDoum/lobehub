# 故障速查

> 只记**本 fork 特有**或**反复踩过**的坑。补丁本身查 `01-patches.md`，升级/部署操作查 `lobehub-ops`（知识库手册）。

## 症状 → 原因 → 处理

| 症状 | 最可能原因 | 处理 |
|-|-|-|
| push 后 Actions 没动静 | 分支不匹配 `release/v2.3.*` | 确认分支名 |
| GitHub API 返回 **422** | fork 仓库 Actions 被平台侧禁用 | Settings → Actions 重新启用 |
| 构建卡在 `pnpm install` / patch 失败 | 依赖漂移，patch 与新版依赖不匹配 | 见下文 §1 |
| `docker compose up -d` 后目录数据消失 | 匿名卷陷阱 | 见下文 §2 |
| 容器重建后连错数据库 | `/etc/environment` 全局变量覆盖 compose 插值 | 见下文 §3 |
| 改了 `.env` 但行为没变 | env 在容器**创建时**注入，`restart` 不重读 | `docker compose up -d lobe` |
| 改了镜像 tag 但版本没变 | 同样，`restart` 不换镜像 | `up -d` 重建 |
| `/api/version` 显示旧版本 | 上游 tag 未同步 | 看迁移水位，不看版本号 |
| 手机收不到完成通知 | 三道门：渠道没配 / 时长不够 / 事件没走到 | 见下文 §4 |
| 站内通知中心空白 | `deliverInbox` 未接线或 `notifications` 无新行 | 见下文 §4 |
| 容器内访问内网服务超时 | `NO_PROXY` 漏加 | 把内网地址加进 `NO_PROXY` |
| `docker pull ghcr.io/...` 长时间无输出，像卡死 | daemon 未配代理，直连 GHCR | 见下文 §8 |
| 开始圆桌立即失败，日志含 `No procedure found on path "channel.startRoundtable"` | Docker 主站镜像仍是圆桌功能之前的旧提交 | 按 fork SOP 部署包含该 commit 的 GitHub 镜像；前端新不代表后端新 |
| 本地 `npx vitest` 报找不到依赖 | 本仓库没有根 `node_modules` | 以 CI 结果为准，见下文 §5 |
| `git status` 出现一堆 `.bak.*` | 编辑工具产生的备份 | 见下文 §6 |

---

## §1 依赖漂移导致构建中断

**症状**：`pnpm install` 阶段 patch 应用失败，构建直接红。

**原因**：`patches/*.patch` 是对某个依赖版本打的，上游升级依赖后上下文不匹配。

**处理**：
1. 找到失败的包与版本。
2. 从 npm registry 拉若干历史 tarball，逐个试 patch，定位「最后可用版本」。
3. 在 `package.json` 里 pin 到该版本，或重写 patch 适配新版本。
4. **上游有时会自行 pin 成与我们相同的值** —— 这时 patch 会在 rebase 时被 git 判定「already upstream」自动丢弃，属于正常，不要强行恢复。

## §2 匿名卷陷阱（重建容器后数据消失）

**症状**：`docker compose up -d` 后某个目录变空；但 `docker restart` 后数据还在。

**原因**：compose 只 bind mount 了**单个文件**（如 `config.yml`），同目录下的其他文件由**匿名卷**承载。`up -d` 重建容器会换一个新空卷；`restart` 复用原容器所以数据还在。

**处理**：
- 判据就是「`up -d` 丢、`restart` 不丢」——这是匿名卷，不是版本回归。
- 修复：把整个目录 bind mount，或给匿名卷命名。
- ⚠️ 不要用「回滚后恢复正常」当归因证据。

## §3 容器重建后连错数据库

**症状**：改完密码重建容器，应用连到了另一个库；`restart` 时一切正常。

**原因**：`/etc/environment` 里的全局 `MYSQL_*` 等变量会覆盖 compose 的 `${VAR}` 插值（shell 环境 > `.env`）。旧容器是当年在没有该变量的会话里创建的，所以一直正常。

**处理**：
1. 四者取证：`.env` / 当前 shell `env` / 容器 `.Config.Env` / `docker compose config`。
2. 定位污染源（`/etc/environment`、`/etc/profile.d/`）。
3. 临时：`env -u VAR docker compose up -d`。
4. 根治：给变量加独立前缀（`.env` 键改 `XXX_MYSQL_*`，compose 左侧容器内变量名保持不变）。

## §4 通知不来的排查顺序

通知链路有三段，**按顺序查，不要跳**：

1. **渠道是否配置**：`GOTIFY_URL` / `GOTIFY_APP_TOKEN` 是否在容器 env 里（`docker exec lobe-database env | grep GOTIFY`）。
2. **时长门槛**：`GOTIFY_MIN_DURATION_MS` 默认 10 分钟。短任务**不会**推。判据是 Gotify 消息正文里的 `⏱ Xm Ys` 是否都 ≥ 阈值。
3. **站内 vs 推送**：
   - 站内：查 `notifications` 表是否有新行（`agent_run_completed`）。
   - 推送：查 `notification_deliveries`。
4. **不要去 nas-monitor 或 hook-hub 找原因** —— 前者规则集里没有 `agent.run.completed`，后者 `NOTIFY_ON_SUCCESS=false`（成功根本不推）。这两处都是**无关组件**。

**已知边界**：手机**系统级**推送受 FCM SenderId 归属限制（官方 APP 的 token 属于 LobeHub 官方 EAS 项目），自部署实测 `403 SENDER_ID_MISMATCH`。站内通知通 ≠ 系统推送通。

## §5 本地质量检查的真实边界（2026-12-10 修正）

旧版这里写「没有根 `node_modules`」，**已过期**。实测根 `node_modules` 在，测试可以本地跑：

```bash
# 包内测试（用包自己的 vitest 配置）
cd packages/model-bank && ../../node_modules/.bin/vitest run src/aiModels/__tests__/index.test.ts
# apps/server 测试（根配置只收 apps/server + src）
./node_modules/.bin/vitest run apps/server/src/globalConfig/__tests__/xxx.test.ts
```

**本机确实不可用的两项，以 CI 为准**：

| 项 | 现象 | 替代做法 |
|-|-|-|
| `tsc -p apps/server/tsconfig.json --noEmit` | 约 75 秒后 OOM（`Ineffective mark-compacts near heap limit`，4GB heap） | 建最小 tsconfig：`extends` 原配置 + `"include": []` + `files` 只列改动文件 + `types: []`，再用 `NODE_OPTIONS=--max-old-space-size=6000` 跑 |
| `oxlint` | `Illegal instruction`（SIGILL，CPU 指令集不兼容），导致 pre-commit 失败 | `git commit --no-verify`，在交付记录写明「本地 lint 未跑，以 CI 为准」 |

注意：定向 tsc 若报 `TS2688 Cannot find type definition file for 'vitest/globals'`，那是环境缺类型库；去掉测试文件或加 `"types": []` 后可看到真实错误——**不要把它当成唯一错误就收工**，本次就是靠这一步才发现 `providerId` 不存在于 `AiFullModelCard`。

## §6 `.bak.*` 文件混进 git

编辑工具（`file_edit` 等）会生成 `<file>.bak.<timestamp>` 备份，出现在 `git status` 的未跟踪列表里。

**处理**：
- 提交前 `git status --short` 确认，**不要把 `.bak.*` 提交上去**。
- 建议在 `.gitignore` 加一行 `*.bak.*`（注意：这会让上游 `.gitignore` 产生差异，属可接受的低风险补丁；若不希望增加差异，就手动清理）。

## §7 rebase 冲突高发文件

按历史经验，冲突优先级从高到低：

1. `apps/server/src/routers/lambda/userMemory.ts`（P-07，上游活跃修改）
2. `packages/business-server/src/agent-run/notify*.ts`（P-09，空桩持续被改）
3. `packages/builtin-tool-local-system/src/manifest.ts`（P-04，文案改动多）
4. `apps/server/src/services/agentSignal/**`（P-05，目录可能搬迁）

预检命令：`git diff v<旧>..v<新> -- <文件>`，有输出就要准备手工合并。

## §8 拉取 GHCR 镜像极慢

**症状**：`docker pull ghcr.io/kingdoum/lobehub:sha-xxxxxxx` 十几分钟没有输出，看起来像卡死。

**原因**：`/etc/docker/daemon.json` 里 `"proxies": {}` —— **docker daemon 没有配置代理**，直连 GHCR。实测带宽只有 100 kbps–1 MB/s 量级、RTT 280ms+ 且有重传。

**关键判据：先确认它在推进，不要误杀**：

```bash
# 采样两次，看临时层是否在变化
du -sb /vol1/docker/tmp; sleep 25; du -sb /vol1/docker/tmp
```

- 数字**从大变小（归零）** = 刚完成一个大层落盘，正在下下一层 → **正常，继续等**。
- 数字**完全不动**且 `ss -tn | grep :443` 连接数掉到 0 → 才是真卡死。

另一个判据：`ps -o etime,time -p <pull pid>`，`TIME`（CPU 时间）接近 `00:00:00` 说明在等网络，不是死锁。

**实测耗时**：1.14 GB 镜像约 **17.5 分钟**（2026-11-23）。历史最好记录 3 分 51 秒，差异来自当时网络状态。

**要真正提速**：给 daemon 配代理后重启 docker。⚠️ 重启 docker daemon 会重建所有容器（`live-restore: true` 可缓解，但仍属高风险操作，需挑无人使用的时机并提前记录回滚点）。

**2026-12-07 补充：`ghcr.io/v2` 直接 `EOF`**

`docker pull` 与普通 `skopeo copy` 都可能在 `Get "https://ghcr.io/v2/": EOF`
阶段失败，但 `curl`、token API 和 tag 列表正常。此时用 `skopeo` 并关闭 Go
HTTP/2：

```bash
GODEBUG=http2client=0 \
HTTPS_PROXY=http://127.0.0.1:7890 \
HTTP_PROXY=http://127.0.0.1:7890 \
/tmp/skopeo copy --policy /tmp/policy.json \
  --src-authfile "$HOME/.docker/config.json" \
  --dest-daemon-host unix:///var/run/docker.sock \
  --retry-times 5 \
  docker://ghcr.io/kingdoum/lobehub:sha-<短sha7位> \
  docker-daemon:lobe-custom:release-vX.X.X-<后缀>
```

本次 `sha-f46d1d6` 在关闭 HTTP/2 后约 1 分钟拉取完成；在此之前默认
HTTP/2 连续 5 次都在握手阶段报 `EOF`。`registry-mirrors` 本身不处理
ghcr.io 的代理问题；`ghcr.nju.edu.cn` 只是可替换的匿名前缀源，本次实测返回 502。

## §9 夜间回顾重复触发、经验提取失败和后续命中

调度和回顾摘要排除同一作用域内 `agentSignal.kind = nightly-review` 且 `thread_id IS NULL` 的独立夜审话题。普通话题中的子线程不会导致整条话题被排除。

主任务完成后，检查 `agent_operations.metadata.nightlyExpertise`。`noDomains` 表示当前助手没有可用的直接绑定。`validationErrors` 按话题记录每次校验的前五个字段路径和错误码，修复成功也保留。最终失败看 `failures`。缺失工具调用与校验错误共用 `retries`，每话题最多追加一次，每助手每轮最多追加三次。

以下只读查询按上海日期汇总本实例最近七天个人夜审新增的经验。后续命中要求另一次运行，跨话题命中还要求来源话题不同。命中可能是再次违反规则，不能单独证明行为改善。较新的经验可观察时间较短。

```sql
WITH cohort AS (
  SELECT l.id, l.created_at, r.id AS origin, r.subject_id,
         (l.created_at AT TIME ZONE 'Asia/Shanghai')::date AS day
  FROM expertise_lessons l
  JOIN expertise_runs r ON r.id = l.origin_run_id
  JOIN agent_operations o ON r.reflection_key = 'topic:' || r.subject_id || ':operation:' || o.id
    AND o.user_id = r.user_id AND o.workspace_id IS NULL
  WHERE r.workspace_id IS NULL AND r.subject_type = 'topic'
    AND o.metadata #>> '{agentSignal,kind}' = 'nightly-review'
    AND l.created_at >= (((now() AT TIME ZONE 'Asia/Shanghai')::date - 6) AT TIME ZONE 'Asia/Shanghai')
)
SELECT c.day, count(DISTINCT c.id) AS learned,
       count(DISTINCT c.id) FILTER (WHERE h.id IS NOT NULL) AS hit_again,
       count(DISTINCT c.id) FILTER (WHERE later.subject_type = 'topic'
         AND later.subject_id <> c.subject_id) AS hit_in_other_topics
FROM cohort c
LEFT JOIN expertise_hits h ON h.lesson_id = c.id AND h.run_id <> c.origin AND h.created_at > c.created_at
LEFT JOIN expertise_runs later ON later.id = h.run_id
GROUP BY c.day ORDER BY c.day;
```
