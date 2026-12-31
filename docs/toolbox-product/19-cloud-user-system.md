# 19 · 云端用户系统与认证授权方案

> 状态：认证、授权与账号生命周期已落地（`auth.ts`、`identity.ts`、`authorization.ts`、`email-adapter.ts`）。Better Auth 邮箱/密码注册与验证、allowlist 为空时公开注册（仍强制邮箱验证）、allowlist 外邮箱拒绝、登录/登出与 Session 失效、注册/登录/验证/密码重置限速规则、密码重置 token 过期与一次性消费及重置后撤销旧 Session、认证写入口同源 Origin 校验、删除待处理账号禁止签发新 Session、生产邮件 HTTP adapter（`CLOUD_EMAIL_API_KEY`/`CLOUD_EMAIL_FROM`/`CLOUD_EMAIL_API_URL`，开发仅写本地验证链接 outbox）、前端邮箱验证页与忘记/重置密码页、401 清理 UI 状态并跳转登录、403 Origin 提示均已接入。
>
> 账号删除已实现为持久 `deletion_operations` 操作：先置待删除阻止云端 API 继续使用，取消并清理活动 Run/Sandbox/Journal、删除 Project/Session 数据、执行不可达 Blob GC，最后删除认证账号并撤销 Session；任一阶段失败保留可重试状态，`GET /api/cloud/account/deletion/:operationId` 返回未完成资源状态，只有全部完成才报告 `completed`。前端账号设置提供密码确认、失败提示与同 `operationId` 重试。本文将账号、认证、Session 与账号删除作为可单独实施的云端基础能力；云端 Agent、Project/Draft、OpenSandbox 和运行恢复见 [18：云端 Agent 运行方案](18-cloud-agent-runtime-opensandbox.md)。

## 1. 范围与决策

用户系统负责证明“请求者是谁”及管理账号生命周期；它不执行 Agent、不拥有云端 Project/Draft，也不替代资源级授权。

1. 私有探针可以先使用受控 allowlist 身份，不开放注册；对外 Alpha 必须有正式账号与邮箱验证流程。是否开放注册是产品决策，不改变身份上下文契约。
2. 公开 Alpha 使用 Better Auth 的邮箱/密码、邮箱验证和服务端 Session。复用成熟认证流程，不自制密码哈希、Session token 或 Cookie 解析。
3. 用户系统从认证 Session 得到可信 `user.id`，交给业务服务；`AuthorizationService` 再判断其是否能访问 Project/Session/Run/Blob。认证通过不代表资源授权通过。
4. 首版按用户隔离：用户只能操作自己拥有的云端 Project。浏览器提供的 `userId`、`tenantId` 或资源 owner 字段都不能作为授权凭据。
5. Better Auth 管理自己的 `user`、`account`、`session`、`verification` 表；应用不手写或改造这些表。首版认证库 `auth.sqlite` 与产品 `product.sqlite` 分离，不依赖跨文件外键。
6. API Key、OpenSandbox 凭据及模型供应商密钥不是用户认证凭据，不进入浏览器持久存储或认证数据库。

## 2. 架构与职责

```mermaid
flowchart LR
  Browser[浏览器] -->|同源 HTTPS + HttpOnly Session Cookie| AuthAPI[认证 API]
  AuthAPI --> BetterAuth[Better Auth]
  BetterAuth --> AuthDB[(auth.sqlite)]
  Browser -->|同源请求| CloudAPI[云端业务 API]
  CloudAPI --> AuthContext[认证上下文]
  AuthContext --> Authorization[AuthorizationService]
  Authorization --> Product[(ProductStore / Project owner)]
  UserSystem[账号生命周期服务] -->|封锁 / 删除协调| Product
  UserSystem -->|撤销 Session / 删除账号| BetterAuth
  UserSystem -->|请求清理| Agent[Cloud Agent 清理能力]
```

| 组件 | 负责 | 不负责 |
| --- | --- | --- |
| Better Auth | 密码校验、验证流程、Session 创建/撤销、认证 Cookie、认证 Schema | Project 权限、Run 所有权、Sandbox 生命周期 |
| 认证上下文中间件 | 从服务端认证 API 解析 Session，形成可信 Principal；保护云端业务 API | 自行解析 Cookie、信任请求体身份、决定资源权限 |
| AuthorizationService | 对 Project 等业务资源执行 owner/permission 检查 | 注册、密码校验、Session token 管理 |
| AccountDeletionService | 禁止账号继续发起请求，协调 Session 撤销及产品数据清理，持久追踪部分失败 | 跨数据库假定 ACID、账号删除后仍报告所有副本已清除 |
| Agent/Project 服务 | 提供按用户授权的 Project/Session/Run/Blob 清理操作 | 删除 Better Auth 私有表或自行撤销认证 Session |

首版部署可以把 Fastify API、认证装配和 Agent Worker 放在同一 Node 进程，但模块职责仍分开。认证与产品库分离；SDK Journal 再单独使用 `sessions.sqlite`。Node SQLite 的单进程约束及 Agent 存储细节见 [18](18-cloud-agent-runtime-opensandbox.md)。

## 3. 注册、登录与 Session

### 3.1 注册和邮箱验证

- 使用邮箱 + 密码注册，邮箱验证完成前不允许创建云端 Project 或 Run。
- Better Auth 负责验证 token 和状态；发送邮件通过 `EmailSender` Port。开发环境可输出仅供本地使用的验证链接；生产环境接 SMTP/邮件服务。
- 注册、登录、验证邮件、密码重置均设置 IP 与规范化邮箱维度的速率限制。对外错误和响应时间策略不得泄漏邮箱是否已注册。
- 登录名和邮件地址仅作为账号属性；业务授权始终使用认证服务返回的不透明 `user.id`。

### 3.2 登录、登出和密码重置

- 浏览器仅持有 `HttpOnly; Secure; SameSite=Lax` Session Cookie；Cookie 不放 localStorage，不接受 URL 中的 Session token。
- Session 的字段及 token 存储形态由锁定版本的 Better Auth adapter 决定；不在方案中假定认证库仅持久化 token hash。
- 登出撤销当前 Session。密码重置 token 应短期、一次性；重置成功后撤销该用户的既有 Session。
- 具体 token 生命周期、一次性消费、Session 撤销 API 与 Cookie 配置项须在锁定 Better Auth 版本上核实并通过集成测试；不能只凭配置片段宣称安全。
- 认证数据库文件限制操作系统访问权限，并纳入备份加密与密钥管理。反向代理配置可信来源与正确的公开 Base URL；生产强制 HTTPS。

Better Auth 的 SQLite adapter / 官方 schema generator 管理其认证表。示意配置如下，具体 option 名称须按锁定版本验证；这不是已完成安全审查的生产配置：

```ts
import { betterAuth } from 'better-auth'
import { DatabaseSync } from 'node:sqlite'

const authDb = new DatabaseSync(config.authSqlitePath)
authDb.exec(
  'PRAGMA foreign_keys = ON; PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 2000;',
)

export const auth = betterAuth({
  database: authDb,
  secret: config.authSecret,
  baseURL: config.publicBaseUrl,
  emailAndPassword: {
    enabled: true,
    requireEmailVerification: true,
    sendResetPassword: ({ user, url }) =>
      emailSender.sendPasswordReset({ to: user.email, url }),
  },
  emailVerification: {
    sendOnSignUp: true,
    sendVerificationEmail: ({ user, url }) =>
      emailSender.sendVerification({ to: user.email, url }),
  },
  session: { expiresIn: 60 * 60 * 24 * 7, updateAge: 60 * 60 * 12 },
})
```

## 4. 认证上下文与资源授权

Fastify/HTTP 层只通过 Better Auth 服务端 API 解析请求 Session，不自己拆 Cookie。对写请求校验同源 Origin/CSRF；Better Auth 自己处理的注册、登录、回调、验证等路由也必须按锁定版本配置和测试 CSRF/Origin 规则，不能因路由前缀而绕过检查。

受保护请求只向下游传递服务端构造的 Principal：

```ts
type AuthenticatedPrincipal = {
  userId: string
  emailVerified: true
}

const session = await auth.api.getSession({ headers: request.headers })
if (!session?.user || !session.user.emailVerified) {
  return reply.code(401).send({ code: 'AUTH_REQUIRED' })
}

request.auth = {
  userId: session.user.id,
  emailVerified: true,
} satisfies AuthenticatedPrincipal
```

随后由业务授权层按资源校验，例如 `AuthorizationService.requireProjectAccess({ userId, projectId, permission })`。Project 创建时记录 `ownerUserId`；每次读取/修改/运行/取消/删除都必须复核 owner。URL 中不存在或非本人资源统一返回 404，避免枚举。输入中的 `userId` / `tenantId` 只能视为普通数据。

对 `auth.sqlite` 与 `product.sqlite`，SQLite 不提供跨文件外键。产品表保存 Better Auth `user.id` 的 opaque ID，应用层校验身份与归属；账号删除由下文的协调流程处理。未来组织/协作作为新增 Membership policy 实现，不把首版简单 owner 规则误写成组织权限。

### HTTP 边界

| 路由 | 所属 | 规则 |
| --- | --- | --- |
| `/api/auth/**` | Better Auth handler | 注册、登录、登出、Session、邮箱验证、密码重置；按库的 CSRF/Origin 能力保护写操作 |
| `/api/cloud/**` | 云端业务 API | 必须有已验证用户身份；再由 Project/资源授权层检查 permission |
| `DELETE /api/cloud/account` | AccountDeletionService | 认证后启动账号删除协调；不能直接删除认证表后丢失清理关联 |

认证错误不包含邮箱存在性、密码是否正确、Session token、SQL 错误或内部执行 endpoint。验证码、密码重置链接和 Cookie 值不得写普通访问日志。生产还需可信 Origin 白名单、安全响应头、CSP、滥用检测及审计事件。

## 5. 账号删除与数据清理

认证库、产品库、SDK Journal 和 Blob 存储是不同持久化边界，不存在跨系统原子事务。账号删除必须是可重试的协调流程，不得返回“已完全删除”而仍有未处理资源。

1. 建立可持久查询的 deletion operation，立即阻止该用户的新云端业务请求；认证入口也必须检查该记录，清理完成前不签发新 Session。
2. 通过 Better Auth API 撤销该用户现有 Session，并持续拒绝该账号的新登录/Session。如何在锁定版本接入认证钩子或 handler guard 必须有集成测试；认证库的私有表由 Better Auth 管理，不直接 SQL 删除。
3. 请求 Agent/Project 服务取消活动 Run、清理 Sandbox，并删除 Journal、Project/Draft/附件引用等产品数据；操作按资源幂等，失败项保留可重试状态。
4. 安排不可达 Blob 回收。备份副本依公开保留政策延迟淘汰；明确说明删除不清除用户已下载或导出的副本。
5. 全部必需步骤成功后，使用 Better Auth 支持的 API 删除用户记录并结案。部分失败时账号保持封锁，向运维暴露失败步骤与重试能力，不复活 Session。

删除 operation ledger 属于应用服务管理的数据，不得通过改写 Better Auth 的 `user/session` 表实现。用户系统与云端 Agent 的清理契约、Sandbox 失败恢复和 Blob GC 验收见 [18](18-cloud-agent-runtime-opensandbox.md)。

## 6. 与云端 Agent 的实现分工

| 用户系统独立交付 | 云端 Agent 独立交付 | 集成契约 |
| --- | --- | --- |
| Better Auth 配置、Schema 管理、邮件流程、Cookie/Session 生命周期 | SDK Session/Journal、Run 接纳、Draft、Blob、Sandbox 和清理操作 | 通过认证 middleware 提供 `AuthenticatedPrincipal.userId` |
| 注册/登录/登出/验证/重置 API 与浏览器交互 | Project/Session/Run/Blob API 和每次资源授权 | `userId` 只从已验证 Principal 注入，不从 body/path/query 推导 |
| AccountDeletionService 的持久流程和认证 Session 撤销 | 暴露可重复、可对账的用户资源清理能力 | 删除阶段、部分失败、重试与最终完成状态有明确契约 |
| 用户资料及认证库备份/安全策略 | 产品 DB、SDK Journal 与对象存储的各自备份/删除策略 | 使用不同数据库；不假设跨库事务或跨服务 ACID |

允许私有 Alpha 用 allowlist 替代公开注册，但其身份适配器仍须产生相同的服务端 Principal，并运行相同的 Project 授权测试。切换认证方式不能改变 Agent 层的资源 owner 语义。

## 7. 实施顺序与验收

| 阶段 | 交付 | 退出条件 |
| --- | --- | --- |
| U0：产品策略 | 决定 allowlist 私有探针或公开注册；确定邮箱验证、密码重置、删除/备份保留与隐私说明 | 产品、安全及数据保留策略确认 |
| U1：认证基础 | Better Auth SQLite adapter、认证 Schema、EmailSender、注册/验证/登录/登出/重置 | 锁定版本集成测试通过；Cookie 不进 localStorage；邮件链接不进普通日志 |
| U2：HTTP 身份 | 认证上下文、CSRF/Origin、未验证用户限制、限速与错误映射 | 未验证/已撤销 Session 请求被拒；跨站写请求测试通过 |
| U3：授权对接 | Principal 到 `AuthorizationService` 的注入及 Project owner 检查 | 修改他人 project/session/run/blob ID 全部拒绝；不存在和无权资源响应一致 |
| U4：账号删除 | 持久删除协调、Agent 清理接口、Session 撤销和失败重试 | 故障注入可恢复；未完成资源不被报告为完全删除 |

必测用例：

- 错误密码、未验证邮箱、已撤销/过期 Session 无法访问 Project/Run API。
- 密码重置 token 过期后失效、只能消费一次；重置后旧 Session 失效。
- Origin/CSRF 校验覆盖所有改变认证状态的端点，包括 Better Auth handler。
- 用户 A 不能通过篡改路径、查询、请求体或 Blob URL 访问用户 B 的资源。
- 认证库和产品库分离时，不依赖跨 SQLite 外键；用户身份只作为 opaque owner ID。
- 重复触发账号删除不产生重复副作用；Session 撤销后任一步失败，账号仍不可继续发起新请求且能恢复清理。
- 日志、错误和审计信息不包含密码、Session/Cookie token、验证/重置 URL、API Key 或邮件正文。

## 8. 官方参考

- [Better Auth 安装](https://www.better-auth.com/docs/installation)：配置、认证方法和服务端 handler。
- [Better Auth SQLite adapter](https://www.better-auth.com/docs/adapters/sqlite)：SQLite 连接支持；生产按锁定 Node/Better Auth 版本验证。
