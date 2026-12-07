# Windows Desktop 私有分发

> 对应补丁：`01-patches.md` -> **P-12**
>
> 构建配置：`.github/workflows/build-custom.yml` -> `build-desktop-windows`
>
> 默认后端：`https://lobe.113096.xyz:4443`

## 1. 当前状态

截至 2026-12-07：

- GitHub Actions 已成功生成 Windows Desktop artifact。
- 构建 run：`47766320236`，commit `f46d1d6dd1`。
- Windows job 耗时 `11m53s`，Docker job 耗时 `18m16s`。
- artifact 名称：`lobehub-desktop-windows-2.3.7-48`。
- 安装包已下载到 NAS：

  ```text
  apps/desktop/release/github-run-47766320236/LobeHub Fork-2.3.7-setup.exe
  ```

NAS 现行知识库中的《LobeHub Fork 当前维护与升级 SOP》和《LobeHub Fork
升级历史记录》也确认了同一套生产地址与 GHA 运维经验：

- 主站是 `https://lobe.113096.xyz:4443`。
- 设备网关是 `https://device-gateway.113096.xyz:4443`。
- Fork 构建通常需要约 15–25 分钟，新 Desktop job 应预留更长时间。
- GitHub 有时出现配置看似启用、但运行层仍禁用：push 不触发或 `workflow_dispatch` 返回 422 时，需要在 Actions 页面明确启用 workflow。

## 2. 能不能不构建直接用？

分两种情况：

- **浏览器使用**：不需要 Desktop 构建，直接访问 `https://lobe.113096.xyz:4443`。
- **Windows Desktop**：需要构建当前 fork。官方 PC 客户端自带的是官方 renderer，不包含本 fork 恢复的 Channel UI；“在设置里填自建服务器”只能切换后端，不会把官方客户端替换成 fork 的前端。

因此，自己写的 Channel 圆桌要在 Desktop 中出现，必须使用 fork Desktop 产物。

## 3. 产物从哪里拿

推送匹配 `release/v2.3.*` 的分支后，在 GitHub Actions 中打开：

```text
Build Custom LobeHub Artifacts
  -> Build Windows Desktop
  -> Artifacts
  -> lobehub-desktop-windows-<version>-<run-number>
```

artifact 内是未签名 NSIS 安装包。Windows 可能出现 SmartScreen 提示。

当前不会自动发布到 GitHub Release，也不会提供自动更新 feed。

## 4. 私有分发身份

Windows job 使用以下构建变量：

| 变量                          | 值                                       | 作用                                                          |
| ----------------------------- | ---------------------------------------- | ------------------------------------------------------------- |
| `DESKTOP_REMOTE_SERVER_URL`   | `https://lobe.113096.xyz:4443`           | Desktop 首次登录、OIDC、TRPC 代理和设备网关发现默认指向自建站 |
| `DESKTOP_APP_ID`              | `com.kingdoum.lobehub-desktop`           | Windows AppUserModelID 和安装身份                             |
| `DESKTOP_PRODUCT_NAME`        | `LobeHub Fork`                           | 安装目录 / 用户数据目录 / 显示名                              |
| `DESKTOP_EXECUTABLE_NAME`     | `LobeHubFork`                            | EXE 文件名                                                    |
| `DESKTOP_PACKAGE_NAME`        | `lobehub-fork-desktop`                   | Linux/包名等分发标识                                          |
| `DESKTOP_PROTOCOL_SCHEME`     | `kingdou-lobehub`                        | 自定义深链和 OAuth handoff，避免与官方 `lobehub://` 抢注册    |
| `DESKTOP_DOWNLOAD_URL`        | `https://lobe.113096.xyz:4443`           | shell rescue 失败时的下载页                                   |
| `DESKTOP_DISABLE_AUTO_UPDATE` | `1`                                      | 禁用应用与 Core OTA，避免回落到官方 GitHub feed               |
| `DEVICE_GATEWAY_URL`          | `https://device-gateway.113096.xyz:4443` | 固定使用自建设备网关，不回落官方 gateway                      |

私有 app ID、产品名和协议必须从第一次发布开始保持稳定。后续修改会让 Windows 把新安装当成另一个应用，并留下旧用户数据和旧深链注册。

## 5. 默认连接链路

首次打开 Desktop 时：

1. 默认 `storageMode` 仍是 `cloud`，但 cloud 模式的有效地址由构建变量覆盖，不再固定为 `lobehub.com`。
2. OIDC authorization URL 指向：

   ```text
   https://lobe.113096.xyz:4443/oidc/auth
   ```

3. Desktop callback 指向：

   ```text
   https://lobe.113096.xyz:4443/oidc/callback/desktop
   ```

4. 登录成功后，renderer 的 `/trpc`、`/webapi`、`/api/auth` 和 market 请求通过 Electron backend proxy 转发到该站点。
5. 设备网关从该站点的 `config.getGlobalConfig` 动态发现，不再隐式使用官方 gateway。

当前自建站 global config 只暴露 `deviceGatewayConfigured: true`，没有返回公开
`deviceGatewayUrl`。如果不额外传入 `DEVICE_GATEWAY_URL`，Desktop 会按上游逻辑回落到
`https://device-gateway.lobehub.com`。Windows 构建已显式覆盖为
`https://device-gateway.113096.xyz:4443`。

服务端需要满足：

- `https://lobe.113096.xyz:4443` 对 Windows 用户的网络可达。
- TLS 证书有效，不能依赖用户手工忽略证书错误。
- 服务端存在 Desktop OIDC client `lobehub-desktop` 和 `/oidc/callback/desktop` 路由。
- `AUTH_TRUSTED_ORIGINS` 等认证配置允许 Desktop handoff。
- URL 不要带尾部 `/`。

## 6. 仍然存在的官方链接

以下内容仍可能指向 `lobehub.com` 或 GitHub：

- 帮助文档、协议、隐私、更新日志、GitHub issue 等信息链接。
- 未设置构建变量时的源码 fallback。
- 官方品牌资源、菜单里的官网 / GitHub 入口。

这些是普通信息链接，不是 Desktop 控制面。当前 Windows job 已显式覆盖：

- 登录和同步后端。
- backend proxy。
- 设备网关发现来源。
- rescue 下载页。
- 应用 / Core 自动更新来源。

## 7. 为什么关闭自动更新

当前 `lobe.113096.xyz:4443` 没有 Desktop 更新 feed：

```text
/desktop-updates/stable/latest.yml
```

如果没有关闭更新，electron-updater 会回落到上游 GitHub provider，可能出现：

- 检查官方更新；
- 下载与 fork 不兼容的安装包；
- app ID / 协议 / 用户数据身份混淆；
- 更新覆盖自定义 Channel 前端。

因此当前产物明确禁用自动更新，只做手动 artifact 分发。

## 8. 以后恢复自动更新

需要同时准备：

1. 稳定的安装包下载目录和 `latest.yml` / blockmap。
2. Windows 代码签名证书；否则自动更新下载后的安装体验不可靠。
3. `UPDATE_SERVER_URL`。
4. 将 `DESKTOP_DISABLE_AUTO_UPDATE` 改为 `0`。

推荐目录：

```text
https://lobe.113096.xyz:4443/desktop-updates/
  stable/
    latest.yml
    LobeHub-Fork-<version>-setup.exe
    LobeHub-Fork-<version>-setup.exe.blockmap
```

然后在 workflow 中设置：

```yaml
UPDATE_SERVER_URL: https://lobe.113096.xyz:4443/desktop-updates
DESKTOP_DISABLE_AUTO_UPDATE: '0'
```

自动更新恢复前必须验证：

- 官方安装版可以升级到 fork 版，或明确要求卸载重装。
- 更新后的 app ID、产品名、协议和用户数据目录不变化。
- 更新包仍默认连接 `https://lobe.113096.xyz:4443`。
- Channel 圆桌 frontend 没有被官方 core 覆盖。

## 9. 构建与验证

2026-12-07 实际构建结果：

| 项                    | 值                                                                 |
| --------------------- | ------------------------------------------------------------------ |
| GitHub run            | `47766320236`                                                      |
| commit                | `f46d1d6dd1a60e2b7192a8cd0b01ca1bc28d6cb4`                         |
| Windows artifact      | `16036461907`，`lobehub-desktop-windows-2.3.7-48`，约 149 MiB      |
| Windows installer     | `LobeHub Fork-2.3.7-setup.exe`，156,306,788 bytes                  |
| SHA256                | `6b9d517995f2cf47d0c1dc71f681a11fc5ce8a5af4d71937de2361a71e7d9384` |
| Docker image artifact | `16036962163`，`lobehub-custom-image`，约 326 MiB                  |

远端构建：

```bash
git add -A
git commit -m "✨ feat(desktop): ship fork Windows build against self-hosted server"
GIT_SSL_NO_VERIFY=1 git push mine release/v2.3.7 --force
```

触发后检查：

- `Build Windows Desktop` 成功。
- `Verify Windows installer` 找到 EXE。
- artifact 在 14 天保留期内可下载。

安装后检查：

- 首次登录浏览器打开的 authorization URL 是 `lobe.113096.xyz:4443`。
- 登录回调能回到 `kingdou-lobehub://auth/callback`。
- 开发者工具或日志中的 TRPC / WebAPI 目标不是 `lobehub.com`。
- Channel 页面存在，且 `+ -> Start roundtable` 可见。
- 更新菜单不会连接官方 GitHub 更新源。

本地相关测试：

```bash
PATH=/home/admin/.nvm/versions/node/v22.23.2/bin:$PATH \
  /home/admin/.nvm/versions/node/v22.23.2/bin/pnpm --dir apps/desktop \
  exec vitest run --silent=passed-only \
  shell/__tests__/shell-main.test.mjs \
  src/main/core/infrastructure/__tests__/UpdaterManager.test.ts \
  src/main/core/infrastructure/coreOta/__tests__/CoreUpdateManager.int.test.ts \
  src/main/controllers/__tests__/RemoteServerConfigCtr.test.ts
```

本机交叉打包实测：

- `main`、`preload`、`renderer` 和 `core-dist` 都已能构建。
- 编译产物已确认包含自建主站、设备网关、独立协议和禁用更新标记。
- `electron-builder --win` 在 Linux 上最终被 native module 拦住：

  ```text
  node-gyp does not support cross-compiling native modules from source
  ```

因此 Windows EXE 必须在 `windows-2025` runner 或真实 Windows 主机上生成。

`apps/desktop` 是独立依赖树。执行 `pnpm install` 后，根仓库 type-check 可能同时看到
根和 Desktop 的两份 `@types/react`，产生大量 `CSSProperties` 重复类型错误；这不是
Desktop 代码本身失败。Desktop 自己的检查通过：

```bash
pnpm --dir apps/desktop run type-check
```

## 10. 代码地图

| 作用                        | 位置                                                                       |
| --------------------------- | -------------------------------------------------------------------------- |
| Windows / Docker CI         | `.github/workflows/build-custom.yml`                                       |
| 默认远端服务器 env          | `apps/desktop/src/main/env.ts`                                             |
| 主进程 build-time 注入      | `apps/desktop/vite.main.config.ts`                                         |
| Renderer 默认远端服务器注入 | `apps/desktop/vite.renderer.config.ts`                                     |
| Cloud 模式 selector         | `src/store/electron/selectors/sync.ts`                                     |
| OIDC / token refresh        | `apps/desktop/src/main/controllers/AuthCtr.ts`、`RemoteServerConfigCtr.ts` |
| backend proxy               | `apps/desktop/src/main/core/infrastructure/BackendProxyProtocolManager.ts` |
| 设备网关覆盖                | `apps/desktop/vite.main.config.ts` -> `DEVICE_GATEWAY_URL`                 |
| 应用更新开关                | `apps/desktop/src/main/modules/updater/configs.ts`                         |
| Core OTA 开关               | `apps/desktop/src/main/core/infrastructure/coreOta/CoreUpdateManager.ts`   |
| 安装包 publish / 元数据     | `apps/desktop/electron-builder.mjs`                                        |
| shell rescue 下载页         | `apps/desktop/shell/main.js`                                               |

## 11. 已知阻塞

- Windows 安装包尚未在真实 Windows 机器上完成安装、登录和 Channel 冒烟。
- 当前没有 Windows 代码签名证书，可能出现 SmartScreen 提示。
- 当前没有 Desktop update feed。
- 这些都不影响用浏览器访问自建 LobeHub，但会影响 Windows 安装包的下载、信任和自动更新体验。

## 12. NAS 参考文档

以下文件是本次方案的外部经验来源，不在本仓库内：

```text
/vol1/1000/docker/Services/dsh-runtime/knowledge/技术主管/
  LobeHub Fork 当前维护与升级 SOP.md
  LobeHub Fork 升级历史记录.md
/vol1/1000/docker/Services/ai-work-space/
  LobeHub-部署SOP-摸底交付-part1.md
  LobeHub-部署SOP-摸底交付-part2.md
```

吸收后的结论：

- 先以 NAS 实际环境变量为准，不从官方默认值反推。
- 自建站与设备网关是两个独立公网域名，必须分别覆盖。
- Docker 构建和 Desktop 构建应拆成独立 job，避免一个平台失败阻塞另一个产物。
- GHA 成功后再用 revision label / artifact 内容核对来源，不能只看 tag。
- Fork 的 Desktop 不能依赖官方自动更新，否则可能被官方 core 覆盖。
