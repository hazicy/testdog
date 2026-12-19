# Monorepo 结构与依赖方向

## 应用入口

| 目录          | 职责                                   | 入口                             |
| ------------- | -------------------------------------- | -------------------------------- |
| `apps/web`    | 页面、客户端和同源 API 转发            | `src/app`、`src/proxy.ts`        |
| `apps/server` | HTTP API、身份认证、工作区隔离、SSE    | `src/app/api`、`src/proxy.ts`    |
| `apps/worker` | 领取任务、管理资源、执行测试、归档证据 | `src/processes`、`src/execution` |

根目录运行 `pnpm dev` 同时启动 Web 和 Server，另开终端运行 `pnpm worker`。三个应用可独立构建和启动，部署参数见 [部署指南](deployment.md)。

浏览器请求同源 `/api`，Web 将请求转发到 Server。Server 直接校验登录状态和工作区权限。Web 通过 Server 获取页面访问权限和可用登录方式，不读取数据库和 OAuth 密钥。

## 共享包

| 包                   | 职责                                        | 可依赖的内部包                   |
| -------------------- | ------------------------------------------- | -------------------------------- |
| `@testdog/contracts` | 业务数据、执行协议、校验和录制解析          | 无                               |
| `@testdog/runtime`   | 计划执行、会话与决策接口、重规划信号        | contracts                        |
| `@testdog/drivers`   | Playwright 和 agent-device 会话、观察与动作 | contracts、runtime               |
| `@testdog/ai`        | 用例编译、动作规划、语义判定和模型适配      | contracts、runtime               |
| `@testdog/database`  | PostgreSQL 连接池、Drizzle 表定义           | contracts                        |
| `@testdog/services`  | API 和 Worker 共享的业务、调度、存储与集成  | contracts、database、drivers、ai |

共享包按子路径导出。生产代码不导入应用源码。涉及真实 HTTP 处理器的集成测试可使用测试配置中的 `@api/*`。依赖约束由 ESLint、`tests/architecture.test.ts` 和 `tests/moduleGraph.test.ts` 检查。

## 一次测试的执行路径

1. Server 的 `src/app/api/runs/route.ts` 校验身份，调用 services 的 `runs/submission.ts` 保存快照并入队。
2. Worker 的 `src/processes/worker.ts` 领取任务和租约，调用 `src/execution/executeRun.ts`。
3. `src/execution/environment` 按平台创建会话、规划器和评估器，注入 Runtime 的 `PlanRunner`。驱动和模型通过 `runtime/src/interfaces.ts` 中的契约接入。
4. Worker 的 `src/execution/recording` 采集证据，通过 services 归档。取消和运行状态通过数据库传递，Server 提供查询和实时更新。

## 数据库

`packages/database/src/schema/` 按业务组织表，`@testdog/database/schema` 统一导出。数据库迁移保留在根目录 `drizzle/`。表定义直接引用所属文件，避免通过统一入口循环导入。
