# 构建与发布

> 目标：改完补丁 → 出镜像 → 拿到 NAS。操作细节与飞书《LobeHub Fork 维护指南》§4–§6 一致，这里只记**容易踩的点**。

## 1. 触发构建

```bash
cd /vol1/1000/docker/Services/lobehub-src
git add -A && git commit -m "feat(connector): ..."
GIT_SSL_NO_VERIFY=1 git push mine release/v2.3.4 --force
```

- `build-custom.yml` 的触发分支是 **`release/v2.3.*`**（`af80209dc7` 加的），别的分支不会触发。
- `--force` 是因为 fork 分支常被 rebase 重写；只要确认远端没有别人的提交即可。
- 推完去 Actions 页看 `Build Custom LobeHub Artifacts`。workflow 会并行执行两个 job：
  - `Build`：构建并推送 Docker 镜像，正常耗时 **9–17 分钟**（有 layer cache 时约 9 分钟）。
  - `Build Windows Desktop`：在 `windows-2025` runner 上按当前 fork 源码构建 Windows 安装包，通常比 Docker 慢。
- Windows Desktop job 不依赖私有 Cloud 覆盖层、签名密钥或更新服务器，只上传 Actions artifact。当前产物名格式为：

  ```text
  lobehub-desktop-windows-<package-version>-<run-number>
  ```

  下载后可直接安装；未签名 EXE 可能触发 Windows SmartScreen 提示。

- Windows Desktop 默认连接 `https://lobe.113096.xyz:4443`，使用独立 app ID、产品名和 `kingdou-lobehub://` 协议。
- 当前没有 Desktop 更新 feed，因此自动更新显式关闭，避免回落到官方 GitHub 更新源。
- 详细配置、安装后验证和以后恢复自动更新的步骤见 [`08-windows-desktop.md`](08-windows-desktop.md)。

2026-12-07 首次 Windows 构建成功：run `47766320236`，artifact
`lobehub-desktop-windows-2.3.7-48`，安装包 `LobeHub Fork-2.3.7-setup.exe`。

## 2. 获取产物：优先 GHCR

```bash
docker pull ghcr.io/kingdoum/lobehub:sha-<短sha7>
```

**不要用 artifact**：实测 artifact 下载约 3 MB/分，同一产物 GHCR 3 分 51 秒就拉完了。artifact 只在 GHCR 不可用时兜底。

镜像 tag 规则：`sha-` + **7 位短 sha**（`git log --oneline -1` 的前 7 位）。

### GHCR 在 `/v2/` 阶段直接报 `EOF`

2026-12-07 实测 `docker pull` 和普通 `skopeo copy` 都在
`Get "https://ghcr.io/v2/": EOF` 阶段失败，但 `curl` 和 token/tags API 正常。
这是 Go HTTP/2 握手在当前代理链路上被断开，不是鉴权或 tag 不存在。`skopeo`
加 `GODEBUG=http2client=0` 后可直接拉取：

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

本次 `sha-f46d1d6` 约 1.2 GB，复制耗时约 1 分钟。优先顺序仍是：
`docker pull` → 重试一次 → `ghcr.nju.edu.cn` → `skopeo + 代理 + http2client=0`
→ GitHub artifact。

## 3. 打本地 tag

```bash
docker tag ghcr.io/kingdoum/lobehub:sha-<短sha7> lobe-custom:release-v2.3.4-<后缀>
```

后缀用于区分同一基线上的多次重建（如 `-inbox`、`-mcpdesc`）。**不要复用旧 tag**，否则回滚时无法区分。

## 4. 构建失败的常见原因

| 症状                          | 原因                               | 处理                                                              |
| ----------------------------- | ---------------------------------- | ----------------------------------------------------------------- |
| Actions 根本没有 run          | 推送分支不匹配 `release/v2.3.*`    | 确认分支名                                                        |
| API 返回 **422**              | fork 仓库 Actions 被平台侧禁用     | 到仓库 Settings → Actions 重新启用；见飞书 §12.4                  |
| `pnpm patch` 失败             | 依赖漂移，patch 与新版依赖不再匹配 | 见飞书 §9：用 tarball 判定「最后可用版本」后重打 patch            |
| 构建 OOM / 超时               | GHA runner 资源                    | 重跑；持续失败再查 layer cache                                    |
| Windows Desktop 没有 artifact | 安装包未生成或路径变化             | 查看 job 的 `Verify Windows installer` 和 `apps/desktop/release/` |

## 5. 验证镜像真的来自本次代码

```bash
docker inspect ghcr.io/kingdoum/lobehub:sha-<短sha7> --format '{{index .Config.Labels "org.opencontainers.image.revision"}}'
```

输出应与 `git rev-parse HEAD` 一致。**不要只看 tag 名字**——tag 是人打的，label 才是构建时写进去的。

## 6. 升级 rebase 后的补丁在位检查

`git merge-base --is-ancestor` 只证明 rebase 成功，**不证明补丁还在**。必须逐条：

```bash
# 1) 补丁 commit 数量对得上
git log --oneline HEAD --not v<新版本> | wc -l

# 2) 每个补丁文件都有差异（把 01-patches.md 里的文件路径喂进来）
git diff --stat v<新版本> HEAD -- packages/prompts/src/toolResult/index.ts \
  packages/web-crawler/src/crawImpl/browserless.ts \
  packages/business/const/src/llm.ts \
  packages/builtin-tool-local-system/src/manifest.ts \
  apps/server/src/services/taskRunner/scheduleTick.ts \
  apps/server/src/routers/lambda/userMemory.ts \
  scripts/serverLauncher/startServer.js \
  packages/business-server/src/notification/gotify.ts \
  apps/server/src/services/notification/deliverInbox.ts \
  apps/server/src/modules/AgentRuntime/GatewayStreamNotifier.ts \
  .github/workflows/build-custom.yml

# 3) 运行相关单测
npx vitest run apps/server/src/modules/AgentRuntime/__tests__/GatewayStreamNotifier.test.ts
```

⚠️ 本仓库**没有根 `node_modules`**（依赖只在 GHA 里安装）。本地跑不了 vitest 时，用 CI 的类型检查 / 构建结果代替，并在记录里注明「本地未跑，以 CI 为准」。

## 7. 版本判定：看迁移水位，不看 `/api/version`

```bash
docker exec lobe-postgres psql -U postgres -d lobe -t -c \
  "SELECT max(id) FROM drizzle.__drizzle_migrations;"
```

`/api/version` 有过显示旧版本号的历史（tag 未同步）。**迁移水位变化才是真正的升级信号**。
