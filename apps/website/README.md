# Mulspace 官网 (`@wb/website`)

Mulspace 官方中文介绍站点，采用「创意空间」编辑式排版设计，位于 Mulspace 单一仓库的 `apps/website` 目录中，已配置绑定自定义域名 **`mulspace.tianao1128.top`**。

## 本地开发与预览

在仓库根目录执行：

```bash
# 安装工作区依赖（首次）
pnpm install

# 启动官网开发服务器
pnpm dev:website

# 构建官网生产静态资源（输出到 apps/website/dist）
pnpm build:website

# 启动本地生产预览服务器（默认 http://127.0.0.1:4173）
pnpm preview:website

# 类型检查
pnpm --filter @wb/website typecheck
```

---

## Cloudflare 免费上线指南（免绑卡）

目前 [wrangler.jsonc](./wrangler.jsonc) 已默认关闭 R2 绑定，你可以**无需绑定信用卡**直接部署到 Cloudflare Workers 免费版：

- **官网页面**：走 Workers Static Assets（免费，静态资源不消耗 Worker 请求次数）。
- **点击直接下载**：Worker 的 `/downloads/latest.json` 与 `/downloads/<mac-arm64|mac-x64|win-x64>` 会自动实时获取 GitHub Releases 最新版本安装包，访客点击即可直接下载 `.dmg` / `.exe`，同时保留 GitHub Releases 页面兜底。
- **免费 HTTPS 证书**：`mulspace.tianao1128.top` 为单级子域名，自动享受 Cloudflare 免费通用 SSL。

### 部署步骤（连接同一个 GitHub 仓库）

1. 确认根域名 `tianao1128.top` 已托管在 Cloudflare DNS，且未手动添加冲突的 `mulspace` 记录。
2. 将当前仓库提交并推送到 GitHub `EastAndWeast/Mulspace` 的 `main` 分支。
3. 在 Cloudflare Dashboard → **Compute (Workers) → Workers & Pages → Create → Import a repository**，选择 `EastAndWeast/Mulspace`：
   - **Root directory（根目录）**：留空（使用仓库根目录）
   - **Build command（构建命令）**：`pnpm install --frozen-lockfile && pnpm --filter @wb/website build`
   - **Deploy command（部署命令）**：`npx wrangler deploy --config apps/website/wrangler.jsonc`
4. 点击 **Save and Deploy**，部署完成后即可访问 `https://mulspace.tianao1128.top`。

---

## 可选进阶：后续开通 Cloudflare R2 开启高速直链

若后续通过 PayPal 或其他方式开通了 R2（10 GB 免费存储 + 出站流量永久免费），只需三步即可无缝切换，无需改动前端代码：

1. 在 Cloudflare R2 创建名为 `mulspace-releases` 的存储桶，并生成具有 `Object Read & Write` 权限的 API Token。
2. 取消 [wrangler.jsonc](./wrangler.jsonc) 中 `r2_buckets` 的注释并重新部署官网。
3. 在 GitHub 仓库 `Settings → Secrets and variables → Actions` 添加 `CLOUDFLARE_R2_ACCOUNT_ID`、`CLOUDFLARE_R2_ACCESS_KEY_ID`、`CLOUDFLARE_R2_SECRET_ACCESS_KEY`，此后打 Tag 发版会自动将安装包同步至 R2。
