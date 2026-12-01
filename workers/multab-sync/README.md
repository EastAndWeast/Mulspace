# Multab 零知识跨设备同步备用节点（Cloudflare Workers：`sync.tianao1128.xyz`）

作为阿里云主节点（`https://sync.tianao1128.top`）的自动容灾备用节点，客户端内置**无需用户填写**，当主节点不可达时自动切换。

## 功能特性
- **6 位一次性配对通道**（`/v1/sync/push` + `/v1/sync/pull`）：端到端加密传输 256 位同步密钥与初始快照，读取后立即销毁（最多存 5 分钟）。
- **Vault 长期密文库**（`/v1/vault/:vaultId`）：按版本乐观锁存端到端加密书签/分组，带 Bearer HMAC 认证，服务器全程不知明文。

## 3 步部署至 `sync.tianao1128.xyz`
1. 确保域名 `tianao1128.xyz` 已接入你的 Cloudflare 账号。
2. 安装并登录 Wrangler、创建 KV 命名空间：
   ```bash
   cd workers/multab-sync
   npx wrangler login
   npx wrangler kv namespace create MULTAB_SYNC_KV
   ```
   把输出的 `id` 填入 `wrangler.toml` 中的 `REPLACE_WITH_YOUR_KV_NAMESPACE_ID`。
3. 部署绑定自定义域 `sync.tianao1128.xyz`：
   ```bash
   npx wrangler deploy
   curl https://sync.tianao1128.xyz/health
   # 返回 {"ok":true,"service":"mulspace-sync","version":2,"node":"cloudflare"}
   ```
4. *(可选)* 在 Cloudflare Dashboard → Security → WAF → Rate limiting rules 为 `/v1/sync/pull` 添加每 IP 每分钟 15 次限流，进一步防止枚举。
