# Mulspace 零知识跨设备同步备用节点（Cloudflare Workers：`sync.tianao1128.xyz`）

作为阿里云主节点（`https://sync.tianao1128.top`）的自动容灾备用节点，客户端内置**无需用户填写**，当主节点不可达时自动切换。

## 安全与强一致性架构（SQLite Durable Objects）
- **配对通道强一致即焚（`SyncSlotDO`）**：每个 128 位随机槽位对应独立的 SQLite Durable Object，禁止覆盖未过期槽位（`409`），读取与销毁在同一单线程事务内完成（不再受 KV 最终一致性窗口影响），到期由 DO Alarm 自动清理。
- **Vault 线性一致乐观锁（`SyncVaultDO`）**：每个同步库独立拥有单线程序列化写入的 SQLite Durable Object，彻底消除并发写覆盖丢失（lost update），并配备 90 天闲置 Alarm 自动回收。
- **边缘限流与配额（`RateLimiterDO`）**：仅使用 Cloudflare 边缘注入的 `CF-Connecting-IP`（不读取 `X-Forwarded-For`），强制执行每 IP pull（15/min）、push（10/min）、vault 创建配额（5/hr）与连续鉴权失败限流（15/min）。

## 部署至 `sync.tianao1128.xyz`
1. 确保域名 `tianao1128.xyz` 已接入你的 Cloudflare 账号，且已登录 Wrangler：
   ```bash
   cd workers/multab-sync
   npx wrangler login
   ```
2. 部署 Durable Objects 与 Worker（首次部署含 `new_sqlite_classes` 迁移）：
   ```bash
   npx wrangler deploy
   curl https://sync.tianao1128.xyz/health
   # 返回 {"ok":true,"service":"mulspace-sync","version":2,"node":"cloudflare"}
   ```
3. *(可选)* 如果此前曾部署过仅使用 KV 的旧版本 `multab-sync-relay`，升级完成后可在 Cloudflare Dashboard 删除不再使用的 KV 命名空间。
