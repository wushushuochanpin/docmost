---
file: docs/operations/kubernetes-deployment/README.md
description: Docmost production Kubernetes architecture, delivery boundary, initial cutover, verification, and recovery runbook.
created_at: 2026-10-20 08:46:35 Asia/Shanghai
updated_at: 2026-12-13 12:50:39 Asia/Shanghai
timezone: Asia/Shanghai
source_of_truth: .github/workflows/deploy.yml, deploy/k8s/production, and the live xenzify-dev K3s cluster
applies_to:
  - operations
  - architecture
  - deployment
disclaimer: 本文可能更新，仅供参考；当前代码、实际运行状态和源系统优先。
---

# Docmost Kubernetes production

## Runtime boundary

`book.dev.xenzify.com` 的应用进程运行在 `xenzify-dev` 单节点 K3s 的 `docmost`
namespace。宿主 Nginx 代理固定 ClusterIP `10.43.30.30:3000`。PostgreSQL 和 Redis
暂时保留在原 Compose 数据卷中，只通过节点私网 `10.3.0.16` 暴露给集群 Service；
普通发布不重启这两个依赖，也不操作宿主 Docker。

应用存储使用 Retain PV `docmost-storage`，宿主路径为 `/var/lib/docmost/storage`。
应用 Secret 为集群内 `docmost-env`，不进入仓库。GitHub ARC Runner 使用独立的
`arc-systems/docmost-deployer` ServiceAccount，仅获得 `docmost` namespace 发布权限。

## Book identity

Book 仅使用 [新登录入口](https://book.dev.xenzify.com/login)。发布前核对 `docmost-env` 的以下公开参数。首次从 `.env` 建立 Secret 及灾后恢复时也使用同一组地址，禁止恢复旧域或增加兼容跳转。

| 配置 | 值 |
| --- | --- |
| `APP_URL` 和 `AGENT_OAUTH_ORIGIN` | `https://book.dev.xenzify.com` |
| `IDENTITY_CLIENT_ID` | `docmost-book` |
| `IDENTITY_ISSUER` | `https://idc-sg.dev.xenzify.com` |
| `IDENTITY_CALLBACK_URL` | `https://book.dev.xenzify.com/api/identity/callback` |

认证中心为 `app-docmost` 登记上表的业务回调和 `https://book.dev.xenzify.com/login` 重启入口。微信网站登录使用独立的 `https://idc.xenzify.com/callback`。更换 issuer 时按工作区、原 issuer 和主体标识核对既有账号绑定，保留原用户和空间权限，禁止按邮箱自动合并。

在同一浏览器从 Book 登录页发起统一登录，核对 `POST /api/identity/bootstrap` 成功、`GET /api/identity/start` 跳转到上述 issuer，确认微信实际显示二维码。本人扫码后确认回到新域，刷新后仍能打开原有受限文档及附件。公网健康检查通过不能替代上述登录验收。

## Delivery path

合并到 `main` 会触发 `.github/workflows/deploy.yml`：

1. ARC Runner 构建 `linux/amd64` 镜像并推送 GHCR。
2. 工作流取得构建产物 digest，先以同一镜像执行独立迁移 Job，成功后渲染 `runtime.yaml`；可变 tag 不进入 Deployment。
3. 通过 Kubernetes server-side dry-run 后更新 Service 和 Deployment。
4. 等待滚动发布，核对运行镜像，检查 Pod 内 `/api/health` 和公网健康状态。
5. apply 后任一步失败时恢复上一条 Deployment image，并保留集群诊断。

仓库门禁 `scripts/check-k8s-deployment.py` 禁止恢复 SSH、服务器源码构建和 Compose
应用发布路径。Release workflow 与生产 Deploy workflow 是不同入口：前者创建版本发布，
后者部署合并后的精确 SHA。

## 手动触发受保护的快速发布

合并到 `main` 且需要重新触发发布时，可在已安装并登录 `gh` 的开发机运行：

```bash
./scripts/release-production.sh <main 的完整 40 位提交 SHA>
```

脚本核对 GitHub 上的 `main`，触发对应的 `workflow_dispatch` 并跟踪该次运行；工作流也会检查提交 SHA，防止触发期间 `main` 变化导致发布错误版本。构建在隔离的 Runner Docker 中进行，优先复用镜像缓存；宿主机不需要安装 Node。备份回归、迁移、发布后真实备份和远端校验仍是发布条件。首次缓存未命中及真实备份所需时间无法保证。

先把脚本和工作流合并到 `main`，再使用该入口。运行失败或找不到已提交的运行时，先在 Actions 中按输出的 request ID 检查，避免重复触发。不要将一次性手动豁免视为常规发布方式。发布结果仍需按本页要求验收；界面改动需单独进行浏览器验证。

## Initial migration

首次迁移需要在合并后的服务器 checkout 上运行：

```bash
scripts/bootstrap-docmost-k8s.sh
```

它创建 Retain PV/PVC、最小 RBAC 和依赖 Service，复制现有应用存储，给 Postgres/Redis
增加节点私网映射，并从服务器 `.env` 生成集群 Secret。等新 Deployment Ready 且内部
健康检查通过后运行：

```bash
scripts/cutover-docmost-k8s.sh
```

切流脚本先验证 K8s upstream，再校验并 reload Nginx；公网健康后只停止旧 Docmost
应用容器。它不会重启宿主机、数据库、Redis 或整组 Compose。

## Verification and recovery

验收至少包括 source SHA 注解、image digest、Pod Ready、数据库与 Redis 健康、公网
`/api/health`、首页资源以及本次用户路径。UI 改动仍需浏览器真实交互，HTTP 200 不能
替代该证据。

普通发布失败由 workflow 恢复上一 digest。首次切流失败时，脚本自动恢复 Nginx 文件；
若需人工回到旧运行时，先启动旧 `docmost` 容器，确认 `127.0.0.1:3000/api/health`，
再把 Nginx upstream 恢复到 `127.0.0.1:3000`，执行 `nginx -t` 和 reload。不要重启服务器。

## MCP OAuth runtime configuration

`docmost-env` 是生产运行配置的唯一注入来源。MCP 设置页总开关存于工作区，
`AGENT_OAUTH_ENABLED` 与 `DOCUMENT_COMMAND_ENABLED` 则由服务器配置控制；
`GET /api/agent-capabilities` 在登录后分别返回这两个服务的开关状态，不返回秘密。

启用前保留数据库、附件、Secret 和 Deployment 的受限备份。为应用创建独立的
`docmost_runtime` LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE 账号，
仅授予 docmost 数据库连接、public schema 使用、现有表 SELECT/INSERT/UPDATE/DELETE、
序列 USAGE/SELECT；为原迁移所有者设置相同的后续默认授权。不要授予 superuser 角色成员资格，
也不要关闭 FORCE RLS。原管理员账号只用于受控迁移和备份，不再注入应用。

应用使用受限账号后，发布工作流使用同一镜像的独立 Job 执行
`node apps/server/dist/database/migrate.js latest`。迁移凭据仅由 `docmost-migration-env`
注入该 Job；Job 失败时不发布应用，完成后 24 小时自动清理。迁移所有者为原 `docmost`，
新增对象沿用上述默认授权。应用 Pod 不得引用该 Secret；部署 Role 只在 docmost namespace
增加 Job 管理权限。没有新增迁移时，应用启动仍会检查现有迁移记录。

在 `docmost-env` 中配置：

- `DATABASE_URL`：上述受限账号，现有数据库地址和数据库名保持不变。
- `AGENT_OAUTH_ENABLED=true`、`DOCUMENT_COMMAND_ENABLED=true`。
- `AGENT_OAUTH_ORIGIN=https://book.dev.xenzify.com`。
- `AGENT_OAUTH_ADMIN_USER_IDS`：允许登记客户端的明确账号 ID。
- `AGENT_OAUTH_RESPONSE_KEY`、`DOCUMENT_COMMAND_SIGNING_KEY`：分别生成的 32 字节 Base64 秘密；
  已配置时保留原值。仅保存在集群 Secret 和受限备份中。

配置先在恢复副本中验证，数据库、Redis、存储与生产隔离，禁止向外发送通知。
生产 Secret 更新后通过正常合并发布注入新 Pod；发布后检查 OAuth 发现、旧 API 密钥读取、
真实文档编辑及有授权的 MCP 创建/读回，再开启工作区试用范围的写入。

可在 Agent 策略中停用新增写入，保留已保存内容和读取。已产生文档 journal/gate 后，
不要通过恢复超级用户连接、关闭文档命令协议或切换到不兼容版本回退。
本次启用前备份位于 `/root/backups/docmost_mcp_oauth_20261021`，不纳入清理范围。

## Isolated backups

The HTTP application no longer consumes backup jobs. `docmost-backup` runs the same release image with a SELECT-only backup credential from `docmost-backup-env`; this Secret must never enter the application Pod. Provisioning, regression/restore tests, release smoke and recovery are described in [Backup operations](../backup/README.md). Deployment now waits for the reusable backup regression job and verifies a real queued backup plus matching local/COS checksums before recording the accepted source SHA.
