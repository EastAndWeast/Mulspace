# Mulspace 存储拆分优化方案（设计文档 / 本轮不实施）

## 1. 当前瓶颈（实测 `ST2`）

当前所有状态均保存在单一 JSON 文件 `browser-state.json` 中（[json-storage.ts](../packages/storage/src/json-storage.ts)）：
- 工作区配置（`workspaces`）
- 全部工作区的标签页列表与快照（`tabsByWorkspace`）
- 全局设置（`settings`）
- 代理订阅与节点列表（`proxySubscriptions` / `proxyNodes`，可达数百条）
- Multab 书签分类、条目与 base64 图标（`multab`）
- Skills、MCP Servers、已安装扩展、自定义主题

任何一次轻微状态变更（例如页面标题更新 `page-title-updated`、favicon 变化或切换标签静音）都会触发：
1. 对整个 `PersistedBrowserState` 执行密文字段转换（`transformSecretsForDisk`）
2. 主线程同步 `JSON.stringify(diskState)` 序列化数 MB JSON
3. 创建临时文件、`fsync` 与 `rename` 整包覆盖重写

实测结果（`30 workspaces × 10 tabs (含 8KB favicon) + 500 书签 + 200 节点`，约 `3 MB` 文件）：单次 `saveTabsForWorkspace` 耗时 **p50 ≈ 11–33 ms**，会直接阻塞 Electron 主进程事件循环。

---

## 2. 拆分目标与文件布局

将单文件 `browser-state.json` 按“变更频率”与“数据归属”拆分为多文件（或迁移至 SQLite WAL）：

| 目标路径 | 存储内容 | 写入频率 | 优化方式 |
| --- | --- | --- | --- |
| `state/settings.json` | `settings`、`lastActiveWorkspaceId`、全局开关 | 极低（仅用户修改设置） | 独立写入，避免带出标签页与书签数据 |
| `state/workspaces.json` | `workspaces` 数组 | 低（增删改工作区、排序） | 仅保存工作区配置，加密字段仅在此序列化 |
| `state/tabs/<workspaceId>.json` | 单个工作区的 `Tab[]` | 高（导航、标题、切标签） | 按工作区隔离 + 脏标记队列 + 300ms 去抖批量落盘 |
| `state/favicons/<sha256>.bin` | 独立内容寻址 Favicon 二进制缓存 | 极低（首次抓取写入，按 LRU 淘汰） | Tab/Multab JSON 内仅存 64B `sha256` 引用，彻底消除 16KB base64 重复序列化 |
| `state/proxies.json` | `proxySubscriptions` + `proxyNodes` | 低（导入/更新订阅） | 独立加密文件，不影响标签页写入延迟 |
| `state/multab.json` | `multab` 书签、分类、笔记与同步 Vault 元信息 | 中低（编辑书签/同步） | 与高频标签状态解耦 |
| `state/extensions-ai.json` | `skills`、`mcpServers`、`extensions`、`customThemes` | 极低 | 独立保存 |

### 可选进阶方案（SQLite WAL）
若后续标签页与历史规模继续扩大，可将 `tabs` 与 `favicons` 表统一迁入 `better-sqlite3`（开启 `PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL;`），实现单行 `UPDATE tabs SET title = ?, url = ? WHERE id = ?` 的 **< 0.5 ms** 增量写入，不再重写整表。

---

## 3. 写入队列与一致性保障

1. **按域独立串行队列**：每个逻辑文件维护独立的 `dirty` 标志与 coalescing `flushLoop`，互不阻塞。
2. **原子写入**：继续沿用 `tmp -> fsync -> chmod(0o600) -> rename` 与 3 代 `.bak.1/.bak.2/.bak.3` 滚动备份策略。
3. **Favicon 内容寻址回收**：应用启动后台低优先级任务扫描所有 `tabs/*.json` 与 `multab.json` 引用的哈希集合，延迟清理未被引用的孤立 `.bin` 文件（保留 7 天宽限期，防止与并发写入竞争）。

---

## 4. 平滑迁移与回滚设计

1. **只读兼容检测**：启动时若检测到 `state/v2.manifest.json` 不存在而旧版 `browser-state.json` 存在：
   - 先完整备份旧文件为 `browser-state.v1.pre-migration.bak`。
   - 解析并校验旧状态后，依次写入各拆分文件并 `fsync`。
   - 全部拆分文件校验通过后，写入 `state/v2.manifest.json`（含 `schemaVersion: 2`、各子文件校验和）。
2. **失败自动回退**：迁移任意一步失败时清理半成品 `state/` 目录，保留原 `browser-state.json` 不动并向用户展示提示，确保零数据丢失。
3. **验证指标**：拆分后在相同 30 工作区 / 300 标签页 / 500 书签压测下，单次标签标题更新落盘主线程阻塞应从 11–33 ms 降至 **< 2 ms**（主配置文件体积下降 > 90%）。
