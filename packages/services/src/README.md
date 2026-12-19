# 后端业务层

本目录由 Next.js API 路由和独立执行 worker 共用。业务代码按职责组织，测试与被测模块就近存放。

- `test-cases/repository.ts`：用例查询、保存和删除。
- `runs/submission.ts`：校验执行请求、冻结用例或重放快照，并在事务中入队。
- `runs/lifecycle.ts`：取消和终结执行，在完成事务中关联失败问题。
- `runs/repository.ts`：执行详情、步骤、事件、日志和附件的数据库读写。
- `runs/mappers.ts`：数据库行到公开执行数据的纯映射，供查询、提交和实时增量共用。
- `apps/worker/src/execution/executeRun.ts`、`apps/worker/src/execution/cancellation.ts`：执行编排和进程内取消控制。
- `apps/worker/src/execution/environment/web.ts`、`apps/worker/src/execution/environment/native.ts`：分别管理 Web 与原生环境的初始化、证据归档和清理；重放协议的纯转换位于 contracts 的 `runs/lib/replay.ts`。
- `runs/recordings.ts`：录制版本查询、解析校验和保存；其他录制与附件模块负责证据采集和归档。
- `issues/repository.ts`：问题查询、事务写入、执行证据快照与回归关联。
- `scheduling`：资源登记、任务领取、租约校验、续约和恢复。
- `realtime`：数据库事件发布、实时通知与画面预览；SSE HTTP 入口位于 Server 应用。
- `browser-providers`：浏览器服务注册、按用户隔离的配置和统一连接入口；目前支持本地浏览器与 Browserless。
- `infrastructure`：日志、Redis 连接与队列唤醒、模型装配、凭据加密和进程身份。
- `http`：HTTP 响应、错误转换和缓存条件。
- `shared`：业务错误、归属范围、分页和幂等规则。
- `testing`：隔离的 PGlite 测试数据库辅助代码，不用于生产运行。

`apps/server/src/app/api` 负责请求解析、响应和调用业务模块；`apps/worker/src/processes/worker.ts` 使用同一套执行与调度模块消费任务。`runs` 的提交和查询不依赖 `execution`；用户取消请求通过数据库传递，进程内取消由执行模块管理。数据库连接和表定义在 `packages/database/src`，执行逻辑在 `packages/runtime/src`，平台驱动在 `packages/drivers/src`，前后端共用的类型、校验和纯函数在 `packages/contracts/src/<功能>` 中。

浏览器组件、功能 hooks 和通用客户端代码不能直接导入本目录的运行时代码，边界由 ESLint 检查；共享类型从 `@testdog/contracts` 对应领域模块导入。后端代码使用普通模块，保留独立 worker 和测试直接运行的能力。

HTTP 路由必须调用 Server 应用中的 `requireUserId(request)`，并将返回的 `WorkspaceId` 传入查询、修改、执行创建和实时订阅。`null` 仅代表显式本地免登录模式的无归属数据，不表示所有用户。`getRun`、附件、录制、日志、取消及工作台查询都要求显式用户范围，创建和保存也不提供默认范围。漏传或传入 `undefined` 会失败；worker 使用 `getRunInternal` 等命名明确的内部入口。

执行模块的依赖方向为：生命周期 → 问题业务 → 任务提交／证据读写 → 数据映射。证据仓库不调用问题业务或调度器；任务续约与超时回收直接调用 `scheduling`，列表统一调用 `workspace/queries.ts`。`tests/moduleGraph.test.ts` 检查生产模块的静态与动态运行时依赖，阻止循环依赖。

构建登记与数据库校验在 `builds/repository.ts`；原生适配器通过运行时注入构建查询函数，执行引擎不导入本包。共享 HTTP 错误使用标准 `Response`，本包不依赖 Next.js。

用例、执行和录制保存的输入校验统一在业务入口完成。执行 HTTP 提交使用 `runs/submission.ts` 的 `submitRun`，以规范化后的参数计算幂等指纹；内部调用继续使用 `createRun`。

用例与执行的 URL 不单独存储，分别从必填的 `target` 和 `targetSnapshot` 派生；历史数据在迁移时补齐目标。重放执行只读取冻结快照，不在运行时回查源执行。

执行步骤、录制版本和重放快照统一使用带平台标记的 `action` 与 `platformAssertion`。Playwright 编辑语法仅在脚本解析／导出边界转换；历史步骤、快照、实时事件、问题证据和幂等响应由 `20261012144247_unify_recording_operations` 迁移，切换时先停止 API／worker 写入，迁移后以对应版本重启。
