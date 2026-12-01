# Mulspace 阿里云同步主节点 (`sync.tianao1128.top`)

零依赖 Node 20+ 端到端加密同步服务端（仅保存密文，支持一次性 6 位配对码即焚 + 256 位 Vault 乐观锁自动双向同步 + 同 IP 限频防暴力枚举）。

## 阿里云一键部署步骤

1. **域名解析**：在域名 DNS 将 `sync.tianao1128.top` A 记录指向你的阿里云服务器公网 IP，并确保阿里云安全组放行 `80` 和 `443` 端口。
2. **上传本目录并启动容器**（无需 `npm install`）：
   ```bash
   cd mulspace-sync
   mkdir -p data && chown -R 1000:1000 data
   docker compose up -d --build
   curl http://127.0.0.1:8787/health
   ```
   *(如果服务器没装 Docker，也可以直接 `PORT=8787 SYNC_DATA_DIR=/opt/mulspace-sync-data node server.mjs`，配合 `pm2` 或 `systemd` 守护。)*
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
