# Mulspace 反馈接收 Worker（GitHub Issue + 邮件兜底）

独立部署于 `https://feedback.tianao1128.top`，让 Mulspace 桌面端客户无需 GitHub 账号即可直接提交反馈：

1. **主通道（GitHub Issue）**：若已配置 `GITHUB_FEEDBACK_TOKEN` Secret，自动在 `EastAndWeast/Mulspace` 创建带分类标签的 Issue 并返回 `#编号`。
2. **兜底通道（邮件直投）**：若未配置 GitHub Token 或 GitHub API 调用失败，自动通过 Cloudflare `FEEDBACK_EMAIL` 绑定将反馈内容及脱敏诊断信息发送到 `tianao1128@outlook.com`。

## 配置 GitHub Token（开启自动建 Issue 主通道）

1. 在 GitHub 生成一个仅限 `EastAndWeast/Mulspace` 仓库、权限为 `Issues: Read and write` 的 Fine-grained Personal Access Token。
2. 执行以下命令写入 Worker Secret：

```bash
cd workers/feedback
npx wrangler secret put GITHUB_FEEDBACK_TOKEN
```
