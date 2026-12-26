# 部署拓扑与回滚

> 现网目录：`/vol1/1000/docker/Services/lobe-chat-db`（compose 与 `.env` 都在这里）
> 源码目录：`/vol1/1000/docker/Services/lobehub-src`
> **部署 / 回滚 / 验证一律执行 `lobehub-ops`**，本文只记录拓扑与判据，不再给手打命令。

## 1. 服务拓扑

| 服务名（compose） | 容器名 | 镜像 | 端口 / IP |
|-|-|-|-|
| `lobe` | `lobe-database` | `lobe-custom:release-v2.3.11-263faa7` | `3210:3210`，固定 `172.18.0.7` |
| `logto` | `lobe-logto` | `svhd/logto:1.38` | `3001-3002` |
| `minio` | `lobe-minio` | `minio/minio` | 见 compose |
| `postgresql` | `lobe-postgres` | `paradedb/paradedb:0.21.14-pg17` | 见 compose |
| `redis` | `lobe-redis` | `redis:7-alpine` | 见 compose |

网络：`lobe-network`（bridge，`172.18.0.0/16`，网关 `172.18.0.1`）。

**依赖顺序**：`lobe` 依赖 logto / minio 启动、postgres 健康检查通过。改 `lobe` 镜像时不需要动其他四个。

> 注意：服务名是 `lobe`，容器名才是 `lobe-database`。`docker compose` 用**服务名**（`up -d lobe`），`docker exec` 用**容器名**（`lobe-database`）。

## 2. 关键环境变量

配置来源是 `env_file: .env` + compose 里的 `environment:` 覆盖。**compose 的 `environment` 优先于 `.env`**。

| 变量 | 作用 | 备注 |
|-|-|-|
| `TOOL_RESULT_MAX_LENGTH` | 工具结果截断上限（P-01） | 现网 100000 |
| `GOTIFY_URL` / `GOTIFY_APP_TOKEN` | Gotify 推送（P-09） | 不设 = 整个渠道 no-op |
| `GOTIFY_MIN_DURATION_MS` | 完成通知最短运行时长门槛 | 现网 600000（10 分钟） |
| `AGENT_GATEWAY_URL` | agent gateway 公网地址 | 缺失会导致工具通道异常 |
| `DEVICE_GATEWAY_URL` | 设备网关内网地址 | `http://172.18.0.11:8787` |
| `QSTASH_URL` | 指向 `downstash` | 自部署替代 QStash |
| `FEATURE_FLAGS` | 服务端运行时功能开关 | 现网 `-agent_self_iteration,+channel,+agent_knowledge_space` |
| `SYSTEM_AGENT` | 后台服务模型选择 | 现网 `default=newapi/gpt-5.6-luna` |
| `HTTP_PROXY` / `HTTPS_PROXY` | 出网代理（mihomo） | `172.18.0.1:7890` |
| `NO_PROXY` | 内网直连白名单 | **新增内网服务必须加进来**，否则走代理会超时 |
| `LOBE_EXTRA_IMAGE_MODELS` | 额外图片模型卡（P-19），JSON 数组 | 现网配 `gemini-nano-banana-3` 与 `gemini-nano-banana-2.1`；id 写上游 id，卡自动为 `<id>:image` |

⚠️ **`/etc/environment` 里的全局变量会覆盖 compose 的 `${VAR}` 插值**（shell 环境 > `.env`）。历史事故：`MYSQL_*` 全局变量把容器指到了错误的数据库。给 LobeHub 的变量加独立前缀可根治。`lobehub-ops doctor` 会点名报出。

⚠️ **改 `.env` 必须重建容器**，`restart` 不重读。用 `lobehub-ops env K=V`（幂等 upsert + 回读校验），再 `lobehub-ops deploy <当前镜像> --skip-backup`。

**内部 Channel 持久化**：开关在宿主 `.env`；Channel 成员、消息、Thread 和任务在 PostgreSQL 的 `data-pg17/`；附件在 MinIO 的 `s3_data/`；Redis 队列与去重状态在命名卷 `lobe-chat-db_redis_data`。迁移部署时必须同时保留 `.env`、`data-pg17/`、`s3_data/`。

## 3. 部署 / 回滚 / 验证

| 动作 | 命令 | 内置保障 |
|-|-|-|
| 部署 | `lobehub-ops deploy <镜像>` | 备份 compose/.env/pg_dump → 换 tag → `up -d --force-recreate --no-deps lobe` → 验收 → 失败自动回滚 |
| 回滚 | `lobehub-ops rollback [镜像]` | 回到 `state.previous_tag` 或指定镜像 |
| 验证 | `lobehub-ops verify` | 迁移水位、启动日志、RestartCount、revision、首页 SPA 资源、话题-消息关联 |

**停机窗口**：2026-12-26 v2.3.11 实测约 **13 秒**（从重建到就绪）。会打断在途会话，挑无人使用时执行。

**永不 `docker compose down`**：会删 `lobe-network`，agent / device gateway 以 external 引用它，工具通道会全断。

**回滚不回退数据库迁移**：新迁移会留在库里；新版本做了不兼容 schema 变更时，回退镜像可能报错。升级前的迁移水位由 `deploy` 自动记录，也可手查：

```bash
docker exec lobe-postgres psql -U postgres -d lobe -t -c \
  "SELECT max(id) FROM drizzle.__drizzle_migrations;"
```

## 4. 相关容器（不在本 compose 内但强相关）

| 容器 | 作用 | 影响 |
|-|-|-|
| `lobe-agent-gateway` | Agent 工具通道 | 重建会中断工具调用 |
| `lobe-device-gateway` | 设备转发 | `lobe-local-system` 经此转发 |
| `lobe-qstash`（downstash） | 替代 QStash | 定时任务依赖 |
| `lobe-hook-hub` | Agent 审计接收端 | 见 `04-troubleshooting.md` |

**重建 gateway 类容器会切断工具通道**，此时 `lobe-local-system` 可能不可用，改用 `nas-mcp-v2` 的 SSH 直连继续操作。
