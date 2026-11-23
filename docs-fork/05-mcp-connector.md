# MCP 连接器描述透传（P-13）

> 对应补丁：`01-patches.md` → **P-13**  
> 状态：**已部署并验证通过**（2026-11-23，镜像 `release-v2.3.4-mcpdesc`，commit `24ff4ce8c7`）

## 1. 现象

Agent 在 auto 模式下看到的是 `<available_tools>` 列表，每个连接器只有一句：

```
nas-mcp-v2 connector with 27 tools
```

用户在连接器里写的功能描述**到不了模型**。模型只能靠工具名猜用途，选错工具、重复探测的成本很高。

## 2. 根因：两条 manifest 路径不一致

同一个连接器，UI 和 Agent 走的是两套 manifest 构建：

| 路径 | 函数 | description 来源 |
|-|-|-|
| UI（连接器详情页） | `buildStreamableMcpManifest` | `r?.description \|\| getMcpServerDescription(...)` ✅ 读 `metadata.description` |
| Agent（注入模型） | `buildConnectorManifest` | 只读 `connector.name`，拼 `"${name} connector with N tools"` ❌ |

而 `buildConnectorManifests` 调用 `buildConnectorManifest` 时**根本没传 metadata**。

**关键事实**：`ConnectorMetadata` 接口（`packages/database/src/schemas/connector.ts`）**本来就定义了 `description?: string`**，数据也在库里 —— 只是 agent 侧没接线。属于纯接线缺失，不是缺功能。

另：`ConnectorModel.query()` 用 `select().from(userConnectors)` 全字段查询，`metadata` 会完整返回，**不需要改数据层**。

## 3. 补丁内容

`packages/mecha/src/toolSet/manifestPool.ts`

```ts
export interface ConnectorFacts {
  // ...
  /** Connector-level metadata from `user_connectors.metadata`. `description`
   * overrides the generated "N tools" summary so the model sees the same text
   * the user wrote in Settings > Connectors. */
  metadata?: Record<string, unknown> | null;
  // ...
}
```

```ts
meta: {
  avatar: 'MCP_AVATAR',
  description:
    (typeof connector.metadata?.description === 'string' && connector.metadata.description) ||
    `${connector.name} connector with ${api.length} tools`,
  title: connector.name,
},
```

`src/libs/mcp/buildConnectorManifests.ts`

```ts
const manifest = buildConnectorManifest(
  {
    identifier: connector.identifier,
    isEnabled: connector.isEnabled,
    // Pass connector metadata through so a user-supplied `description`
    // reaches `meta.description` (and therefore the model), instead of
    // the generated "N tools" summary.
    metadata: connector.metadata,
    name: connector.name,
    links: connector.links,
    tools: toolsByConnector.get(connector.id) ?? [],
  },
  mcpApps,
);
```

**回退行为**：`metadata.description` 不是非空字符串时，完全回到原文案 —— 对存量连接器零影响。

## 4. ⚠️ 供给端缺口（重要，别忽略）

**当前 UI 没有「描述」输入框，也没有写回路径。** 实测源码：

| 场景 | 行为 |
|-|-|
| 新建自定义 MCP 连接器 | `CustomConnectorModal` 提交的 metadata 只有 `boundDeviceId` / `customHeaders` / `connectVia`，**不含 description** |
| 编辑已有连接器 | 表单会把 `metadata.description` 读进 `customParams.description` 做初始值，但保存时 metadata 是 `{...connector.metadata}` 再改 headers 等 —— **description 保留但不更新** |
| 旧插件迁移 | `legacyPluginMigration.ts` 会写 `metadata.description = legacy.customParams.description` —— 唯一会自动写入的路径 |

**结论**：补丁把「管道」接通了，但「水源」没接。不解决这一点，补丁上线后对绝大多数连接器**没有任何可见效果**。

两条路：

### 路 A：先用 SQL 直接写（立刻可用，推荐先做）

```sql
-- 看现状
SELECT identifier, metadata->>'description' AS description
FROM user_connectors ORDER BY identifier;

-- 写入（用 || 合并，避免覆盖 customHeaders 等其他键）
UPDATE user_connectors
SET metadata = COALESCE(metadata, '{}'::jsonb)
            || jsonb_build_object('description', 'NAS 运维 MCP：磁盘/内存/CPU 状态、容器与服务管理、日志与进程排查、数据库只读查询')
WHERE identifier = 'nas-mcp-v2';

-- 回读确认
SELECT identifier, metadata->>'description' FROM user_connectors WHERE identifier = 'nas-mcp-v2';
```

写入后如果 agent 侧仍是旧文案，检查是否有进程内缓存，必要时 `docker compose up -d lobe` 重建。

**已执行（2026-11-23）**：为 7 个自建连接器写入 `metadata.description`（`nas-mcp-v2` / `feishu-mcp-v2` / `ha-mcp-v2` / `lh-mcp` / `trade-mcp` / `work-mcp` / `movie-mcp`；`search1api` 为内置插件，原有描述）。全部用 `||` 合并写入，`customHeaders` 等既有键零丢失。

### 路 B：补 UI 输入框（阶段 1.5）

在 `CustomConnectorModal` 加「描述」字段，并在两条提交路径都写回 `metadata.description`：

- 创建路径：把 `customParams.description` 合进 metadata
- 编辑路径：在 `nextMetadata` 里补 `description`（当前只处理 headers / connectVia / boundDeviceId）

改动不大（约 20–30 行），但属于**新功能**，需要单独评估后再做。

## 5. 验证方法（补丁上线后）

1. 给某个连接器写入 description（路 A）。
2. 新建一个 auto 模式的话题，触发一次需要该连接器的任务。
3. 看 `<available_tools>` 里该连接器的描述是否变成写入的文本。
4. 回归：没有 description 的连接器仍显示 `"N tools"` 文案。

## 6. 阶段 2（未启动，待评估）

MCP SDK 的 `initialize` 返回里带 `instructions` 字段，但 `getClient` 里 `await t.initialize(...)` 的返回值被直接丢弃。若消费它并映射成 `systemRole`，可以让 MCP server 自己声明使用说明 —— 比连接器级描述更细。

**注意**：`ToolSystemRoleProvider` 已有 systemRole 分支，但 MCP manifest 当前不产出 systemRole，属于另一条链路，不要与本补丁混在一起做。

## 7. 验证记录（2026-11-23）

### 7.1 部署

| 项 | 值 |
|-|-|
| 镜像 | `lobe-custom:release-v2.3.4-mcpdesc` |
| commit | `24ff4ce8c7` |
| revision label | 与 `git rev-parse HEAD` 一致 |
| 容器 | `lobe-database`（Up，3210） |

### 7.2 运行时验证（决定性证据）

给 `movie-mcp` 写入 description 后，用 `lh_run_agent` 在**全新话题**里跑一轮（system prompt 重建）：

```
<tool identifier="movie-mcp" name="电影信息查询工具集，覆盖影片检索、详情、评分与上映信息">
```

这句话只存在于 `user_connectors.metadata.description`，模型原样输出 → 链路 `DB metadata → buildConnectorManifests → buildConnectorManifest → meta.description → <available_tools>` 全通。

### 7.3 批量验证

第二次新话题要求列出 6 个连接器描述：`ha-mcp-v2` / `lh-mcp` / `trade-mcp` / `work-mcp` 均原样输出；`nas-mcp-v2` / `feishu-mcp-v2` 报「未找到」——因为二者在该 agent 上**已激活**，不进入 `<available_tools>`（未激活清单），属正常现象，非失败。

### 7.4 回归

未写 description 的连接器仍显示 `"<name> connector with N tools"`，存量行为不变。

### 7.5 验证方法可复用

`lh_run_agent(agent_id=agt_iZMk3s8fb2dg, prompt=..., 不传 topic_id)` 会派生任务 + 新建话题，agent run 的 system prompt 重新构建，是最干净的「新上下文」验证手段；结果用 SQL 查 `messages WHERE topic_id=...` 读取，不依赖模型自述。
