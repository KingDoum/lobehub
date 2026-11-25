# 部署拓扑与回滚

> 现网目录：`/vol1/1000/docker/Services/lobe-chat-db`（compose 与 `.env` 都在这里）  
> 源码目录：`/vol1/1000/docker/Services/lobehub-src`

## 1. 服务拓扑

| 服务名（compose） | 容器名 | 镜像 | 端口 / IP |
|-|-|-|-|
| `lobe` | `lobe-database` | `lobe-custom:release-v2.3.4` | `3210:3210`，固定 `172.18.0.7` |
| `logto` | `lobe-logto` | `svhd/logto:1.38` | `3001-3002` |
| `minio` | `lobe-minio` | `minio/minio` | 见 compose |
| `postgresql` | `lobe-postgres` | `paradedb/paradedb:0.21.14-pg17` | 见 compose |
| `redis` | `lobe-redis` | `redis:7-alpine` | 见 compose |

网络：`lobe-network`（bridge，`172.18.0.0/16`，网关 `172.18.0.1`）。

**依赖顺序**：`lobe` 依赖 logto / minio 启动、postgres 健康检查通过。改 `lobe` 镜像时不需要动其他四个。

> 注意：服务名是 `lobe`，容器名才是 `lobe-database`。`docker compose` 命令用**服务名**（`up -d lobe`），`docker exec` 用**容器名**（`lobe-database`）。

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
| `FEATURE_FLAGS` | 服务端运行时功能开关 | 现网 `-agent_self_iteration,+channel,+agent_knowledge_space`；后两项分别开启内部多 Agent Channel 和 Agent 专属知识空间 |
| `SYSTEM_AGENT` | 后台服务模型选择 | 现网 `default=newapi/gpt-5.6-luna`；`channelRouting` 尚未单独指定 |
| `HTTP_PROXY` / `HTTPS_PROXY` | 出网代理（mihomo） | `172.18.0.1:7890` |
| `NO_PROXY` | 内网直连白名单 | **新增内网服务必须加进来**，否则走代理会超时 |

⚠️ **`/etc/environment` 里的全局变量会覆盖 compose 的 `${VAR}` 插值**（shell 环境 > `.env`）。历史事故：`MYSQL_*` 全局变量把容器指到了错误的数据库。给 LobeHub 的变量加独立前缀可根治。

**内部 Channel 持久化**：开关在宿主 `.env`；Channel 成员、消息、Thread 和任务在 PostgreSQL 的 `data-pg17/`；附件在 MinIO 的 `s3_data/`；Redis 的队列和去重状态在命名卷 `lobe-chat-db_redis_data`。迁移部署时必须同时保留 `.env`、`data-pg17/` 和 `s3_data/`，Redis 卷用于保留未完成队列和短期状态。

## 3. 部署一个新镜像

```bash
cd /vol1/1000/docker/Services/lobe-chat-db

# 1) 先记回滚点
docker inspect lobe-database --format '{{.Config.Image}}'   # 旧镜像名
cp docker-compose.yml docker-compose.yml.bak.$(date +%s)

# 2) 改镜像 tag
sed -i 's|image: lobe-custom:.*|image: lobe-custom:release-v2.3.4-<后缀>|' docker-compose.yml

# 3) 重建（不是 restart —— restart 不会换镜像）
docker compose up -d lobe

# 4) 等健康
docker ps --filter name=lobe-database --format '{{.Status}}'
docker logs --tail 100 lobe-database
```

**停机窗口**：实测约 **5–8 秒**。会打断在途会话，挑无人使用时执行。

## 4. 回滚

```bash
# 只回镜像，不碰数据
sed -i 's|image: lobe-custom:.*|image: lobe-custom:release-v2.3.4|' docker-compose.yml
docker compose up -d lobe
```

**回滚不会回退数据库迁移**。升级带来的新迁移会留在库里；如果新版本做了不兼容的 schema 变更，回退镜像可能报错。**升级前必须记迁移水位**：

```bash
docker exec lobe-postgres psql -U postgres -d lobe -t -c \
  "SELECT max(id) FROM drizzle.__drizzle_migrations;"
```

## 5. 部署后验证清单

| 项 | 命令 | 期望 |
|-|-|-|
| 容器在跑 | `docker ps --filter name=lobe-database` | `Up` |
| 迁移通过 | `docker logs lobe-database \| grep -i migration` | 无 error |
| Gateway 启动 | `docker logs lobe-database \| grep -i "Gateway Started"` | 有 |
| 镜像 revision | `docker inspect lobe-database --format '{{index .Config.Labels "org.opencontainers.image.revision"}}'` | 等于本次 commit |
| 迁移水位 | 见上 | 与升级前比较，记录变化 |
| 补丁生效 | 见 `01-patches.md` 各条验证 | 逐条 |

## 6. 相关容器（不在本 compose 内但强相关）

| 容器 | 作用 | 影响 |
|-|-|-|
| `lobe-agent-gateway` | Agent 工具通道 | 重建会中断工具调用 |
| `lobe-device-gateway` | 设备转发 | `lobe-local-system` 经此转发 |
| `lobe-qstash`（downstash） | 替代 QStash | 定时任务依赖 |
| `lobe-hook-hub` | Agent 审计接收端 | 见 `04-troubleshooting.md` |

**重建 gateway 类容器会切断工具通道**，此时 `lobe-local-system` 可能不可用，改用 `nas-mcp-v2` 的 SSH 直连继续操作。
