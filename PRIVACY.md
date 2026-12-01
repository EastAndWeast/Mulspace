# Privacy Policy / 隐私政策

This policy explains how **Mulspace** (`https://github.com/EastAndWeast/Mulspace`) handles user data and network connections.

## Core Privacy Guarantee

**Mulspace does not collect telemetry, usage analytics, crash reports, or behavioral tracking data.** All browsing profiles, cookies, bookmarks, and credentials are stored locally on your device.

## Local-First Storage

All workspace data is stored locally on the user's device, including:
- Isolated browser workspace profiles (`persist:ws-<id>` cookies, LocalStorage, IndexedDB, cache, ServiceWorkers)
- Multab personal workbench data (bookmark categories, pinned items, recent records, quick notes)
- User preferences, Material Design 3 theme settings, encrypted workspace credentials, and local proxy routing configurations

## Network Connections & Exit Routing

External network requests occur for the specific features below:

1. **Web browsing & fail-closed workspace proxies**: Tab navigation respects the owning workspace's proxy configuration. If a workspace is bound to a managed node or custom proxy whose core/config/node is unavailable, network requests in that workspace are blocked (**fail-closed**) instead of falling back to direct connections.
2. **Favicons, bookmark icons, and site metadata**: Webpage favicons, Multab bookmark icons, and bookmark metadata lookups (`fetchMultabSiteMeta`) are fetched by the main process through the **active/owning workspace's isolated Electron session** (so they follow the workspace proxy) and handed to the UI shell as bounded `data:` URLs. The UI chrome blocks direct remote image loads (`img-src 'self' data: blob:`).
3. **New-tab wallpapers**: By default, remote wallpapers are **disabled** and only built-in local offline wallpapers (or user-selected local image files) are used. If you explicitly enable **Bing daily wallpapers**, Mulspace fetches metadata and images from `https://cn.bing.com` (and `.bing.com`) through the active workspace's session.
4. **Translation (user-initiated)**: When you trigger text or full-page translation, text is sent via the active workspace's session to Google Translate (`translate.googleapis.com`), with fallback to MyMemory (`api.mymemory.translated.net`) if Google Translate is unreachable.
5. **AI & MCP integrations (user-configured)**: Calls to user-configured LLM providers (OpenAI-compatible APIs, Anthropic, Gemini, or local Ollama) and HTTP MCP servers are routed through the active workspace's session proxy.
6. **Multab end-to-end encrypted sync (optional / opt-in)**: Sync uses a 12-character Base32 pairing code (3 groups of 4) with a memory-hard `scrypt`-derived slot ID and derives keys with `scrypt` + **AES-256-GCM** client-side encryption before leaving the device. Once paired to a vault, Mulspace automatically synchronizes encrypted vault snapshots on local edits (2.5 s debounce), shortly after startup (5 s), and polls every **60 seconds** against the configured HTTPS relay endpoints (default dual-relay mirroring to `https://sync.tianao1128.top` and `https://sync.tianao1128.xyz`, or your self-hosted HTTPS relay) via the application's network stack. You can unpair at any time.
7. **Update checks (when enabled)**: Checking `https://api.github.com/repos/EastAndWeast/Mulspace/releases/latest` (and release `SHA512SUMS.txt` manifests) when triggered manually or automatically per settings via the application's network stack.
8. **Proxy subscriptions & Chrome Web Store extensions (user-initiated)**: Importing a remote proxy subscription URL or installing an extension from Chrome Web Store initiates user-requested downloads (CRX downloads route through the active workspace session).

---

## 隐私政策（中文摘要）

**本软件不收集任何遥测、使用统计、崩溃上报或个人行为追踪数据；工作区会话、Multab 书签速记、加密凭据与代理规则全部本地优先保存。**

实际可能产生的外部网络连接如下：
1. **网页浏览与工作区代理（Fail-Closed）**：网页请求按所属工作区代理出站；当托管节点不存在、代理内核缺失或异常退出时，将阻断该工作区联网以防直连泄露，不会静默回落直连。
2. **图标与站点元数据抓取**：标签页与书签图标、站点元数据识别均由主进程经对应工作区的隔离会话（遵循工作区代理）拉取并转为 `data:` URL 后交给界面显示，界面层禁止直接外联拉图。
3. **新标签页壁纸**：默认**关闭**在线壁纸，仅使用本地内置壁纸或用户自选本地图片；仅当用户在壁纸设置中**显式开启**「必应每日在线壁纸」时，才经当前工作区会话访问 `cn.bing.com` 拉取每日壁纸。
4. **翻译功能（用户主动触发）**：主动使用划词或整页翻译时，经当前工作区会话请求 `translate.googleapis.com`，不可达时回退到 `api.mymemory.translated.net`。
5. **AI 与 MCP 集成（用户主动配置）**：用户配置的外部大模型接口与 HTTP MCP 服务均经当前工作区会话代理出站。
6. **Multab 端到端加密同步（可选开启）**：采用 12 位 Base32 配对码（3 组各 4 位）经内存困难型 `scrypt` 派生槽位 ID 及 `scrypt` + **AES-256-GCM** 客户端加密；完成配对后，应用会在编辑防抖（2.5 秒）、启动后（5 秒）及每 **60 秒**轮询配置的 HTTPS 中转站（默认双写 `sync.tianao1128.top` 与 `sync.tianao1128.xyz`，或自建 HTTPS 中转），随时可在同步弹窗解除配对。
7. **版本更新与用户主动资源导入**：按设置检查 GitHub Releases（含 `SHA512SUMS.txt` 校验），或按用户指令导入订阅与扩展商店 CRX。

## Contact

For privacy questions or security reports, please open an issue at:
https://github.com/EastAndWeast/Mulspace/issues
