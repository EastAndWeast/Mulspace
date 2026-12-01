# Mulspace 阿里云同步主节点 (`sync.tianao1128.top`)

零依赖 Node 20+ 端到端加密同步服务端（仅保存密文，支持一次性 20 位 Base32 + 128 位随机槽位配对即焚 + 256 位 Vault 乐观锁自动双向同步 + 同 IP 限流与配额防护）。

## 安全特性
- **严格客户端 IP 识别**：默认仅使用连接 `socket.remoteAddress`，禁止读取可伪造的 `X-Forwarded-For`。当容器仅绑定在 `127.0.0.1:8787` 且由本机 Nginx 覆写 `X-Real-IP` 时，才设置 `SYNC_TRUST_PROXY=1`。
- **限流与防刷**：
  - `/v1/sync/pull`：每 IP 每分钟 15 次，且读取后强制即焚（不接受关闭销毁）。
  - `/v1/sync/push`：每 IP 每分钟 10 次；活跃槽位上限 2,000、总内存上限 32 MB，超限返回 `503`（不驱逐既有正常槽位）；不允许覆盖未过期的已有槽位（返回 `409`）。
  - `/v1/vault/:id`：每 IP 每小时最多创建 5 个新 Vault；单 IP 连续鉴权失败（403）每分钟超过 15 次返回 `429`；全局 Vault 上限 10,000 / 512 MB；默认 90 天闲置自动回收。

## 阿里云一键部署步骤

1. **域名解析**：在域名 DNS 将 `sync.tianao1128.top` A 记录指向你的阿里云服务器公网 IP，并确保阿里云安全组放行 `80` 和 `443` 端口。
2. **上传本目录并启动容器**（无需 `npm install`）：
   ```bash
   cd mulspace-sync
   mkdir -p data && chown -R 1000:1000 data
   docker compose up -d --build
   curl http://127.0.0.1:8787/health
   ```
   *(如果服务器没装 Docker，直接在 Nginx 后运行：)*
   ```bash
   PORT=8787 SYNC_DATA_DIR=/opt/mulspace-sync-data SYNC_TRUST_PROXY=1 node server.mjs
   ```
3. **配置 Nginx HTTPS 反向代理**：
   - 将 `nginx.sync.tianao1128.top.conf` 放到 `/etc/nginx/conf.d/`
   - 申请免费 HTTPS 证书并自动启用：
     ```bash
     certbot --nginx -d sync.tianao1128.top
     nginx -t && systemctl reload nginx
     ```
4. **验收**：
   ```bash
   curl https://sync.tianao1128.top/health
   # 返回 {"ok":true,"service":"mulspace-sync","version":2,"node":"aliyun"}
   ```
