# 03 — TaskStore 七方法接口冻结（Phase 0 接口定义；生产实现未开始）

> 状态：**已冻结并完成 D1–D6 修订（2026-12-24）；Phase 0 已新增 `lib/task/task-store.js` 接口定义/JSDoc/常量/形状断言，不附生产实现；MemoryTaskStore 是测试夹具（见 04），FileTaskStore 在 Phase 1 实现**。  
> 位置：`download-router/lib/task/task-store.js`（Phase 0 已新增）。

## 1. 接口原则（规范契约 / normative）

1. 方法固定为七个，不增不减：`create / get / update / list / delete / recover / cleanup`。
2. **原子性/唯一性/CAS/租约语义是所有生产实现必须满足的规范契约，不是 best-effort**；任何驱动（FileTaskStore、SQLite、未来驱动）都须在并发调用方下提供相同可观察语义。
3. 所有方法返回 Promise；读方法返回记录深拷贝（不得写穿）；预期错误通过 `error`/rejection 返回（实现统一用带 `code` 的 Error 或结果对象，接口冻结为 **reject 带 `error.code` 的 Error**，成功 resolve 值；`TaskStoreError` 形状 `{code, message, details?}`）。
4. TaskStore 是任务状态唯一权威边界；TaskService/Worker 的所有状态变更都必须经 `create`/`update`（CAS）；`state.json` 等内部持久化不是公共接口，不冻结具体存储技术。
5. 任务 id 由 TaskService 用 `crypto.randomUUID()` 生成；store 拒绝重复；id 稳定跨重启。
6. 本接口不负责用户下载文件的最终发布/删除；`cleanup` 只清理任务记录与任务暂存目录，**绝不删除用户最终文件**。

## 2. 数据模型（契约）

```ts
/** @typedef {'queued'|'inspecting'|'probing'|'running'|'verifying'|'completed'|'failed'|'canceled'|'interrupted'|'recovering'} TaskState */

/** @typedef {Object} Lease
 *  @property {string} workerId
 *  @property {number} pid
 *  @property {string} host
 *  @property {number|string} leaseUntil   // epoch ms 或 ISO；实现内部统一比较（冻结：epoch ms 数字更便于 CAS 测试，返回同时保留 ISO 可选）
 *  @property {number|string} heartbeatAt
 */

/** @typedef {Object} TaskError { code: string, message?: string, retryable?: boolean, details?: object } */

/** @typedef {Object} TaskRecord
 *  @property {string} taskId
 *  @property {string} sessionId
 *  @property {TaskState} state
 *  @property {number} version            // 初始 0；每次成功 update +1
 *  @property {number|string} createdAt
 *  @property {number|string} updatedAt
 *  @property {(number|string|null)} completedAt
 *  @property {string|null} idempotencyKey
 *  @property {string|null} destinationClaim   // 规范化最终目标路径；目录产物同样适用；无目标产物为 null
 *  @property {TaskParams} params
 *  @property {object} request                 // 原始/规范化请求快照（敏感字段脱敏按日志策略，但内部完整字段需保留给执行器）
 *  @property {Lease|null} lease
 *  @property {string|null} parentTaskId
 *  @property {object|null} progress
 *  @property {object|null} prediction
 *  @property {object} artifact                // presence/identity/identityCheck/...（见 ARCHITECTURE `6）
 *  @property {object} verification            // status/algo/expected/actual/...（与 artifact 分离）
 *  @property {object|null} result
 *  @property {TaskError|null} error
 */

/** @typedef {Object} TaskParams
 *  @property {string} urlCanonical
 *  @property {string} destCanonical
 *  @property {'ytdlp'|'git'|null} special
 *  @property {{algo:'sha256'|'md5', value:string, weakAlgo:boolean}|null} checksum
 *  @property {boolean} mirrors
 *  @property {boolean} refreshBaseline
 *  @property {'on-demand'|'always'} verify
 *  @property {number} timeoutMs
 *  @property {'fail'|'rename'|'overwrite'} onConflict
 *  @property {'explicit'|'explicit-alias'|'config'|'default'} onConflictSource
 *  @property {'file'|'directory'|'multi_file'|'unknown'} artifactType
 *  @property {object} policySnapshot          // 权限/安全快照引用或字段（不得存明文凭据）
 */
```

- `state` 枚举与 `TASK-LIFECYCLE` 状态机一致；`interrupted` 可恢复、**是“非终态”但明确不是 `active` 执行态**；终态 = `completed / failed / canceled`（写入后不可再迁移）。
- **状态分类（与 02 `idempotency.js` 完全一致）**：active 执行/恢复态 = `queued / inspecting / probing / running / verifying / recovering`；`interrupted` 不属于 active，但属于 `non-terminal`；`non-terminal` = active ∪ `interrupted`（即除 completed/failed/canceled 之外的合法状态）。`isActiveState` 对 interrupted 返回 false；`isNonTerminalState` 对 interrupted 返回 true。
- **占用语义**：`idempotencyKey` 与 `destinationClaim` 的唯一占用以 `non-terminal` 为准（包含 interrupted）；只有迁移到终态（completed/failed/canceled）才原子释放占用。interrupted/recovering 期间的 key/claim 不得被释放或被新请求绕过。
- `verification` 与 `artifact` 必须独立（不得把身份检查结果写入 `verification.status`，也不得把哈希结果写为 `artifact.identityCheck`）。`artifact` 的 `identity` 包含 `changeTimeMs/changeTimeAvailable/changeTimeSource`（平台可靠支持的额外变更时间，如 ctime）及 `handleMatchesPath` 观测（供 reverify 前后身份稳定性检查；见 TASK-LIFECYCLE `4.2/`5.1）。
- `destinationClaim` 为规范化最终目标路径（由上层真实路径解析与规范化为准；store 只比较字符串规范化键，不解析文件系统）。

## 3. 七方法完整签名与语义

### 3.1 `create(record, opts?) → Promise<TaskRecord>`

- 参数：
  - `record`：完整初始 TaskRecord（必须含 `taskId/sessionId/state='queued'/version=0/idempotencyKey/destinationClaim/params/artifact/verification` 等；格式非法→`INVALID_ARGUMENT`/`STATE_CONFLICT`）。
  - `opts?`：保留，可为空对象。
- **原子性（规范）**：store 必须在同一原子操作中完成以下校验+持久化（对外不可观察到中间状态）：
  1. `taskId` 全局唯一；重复→`DUPLICATE_TASK_ID`。
  2. 若 `record.idempotencyKey !== null`：不得存在另一个**非终态**任务拥有相同 `idempotencyKey`；否则 `DUPLICATE_ACTIVE_KEY`。非终态明确包含 `queued/inspecting/probing/running/verifying/recovering/interrupted`（注意：`interrupted` 虽不是 active 执行态，但**仍占用 idempotencyKey**；错误码名 `DUPLICATE_ACTIVE_KEY` 保留表示活跃占用冲突，语义以 `non-terminal` 为准）。终态任务（completed/failed/canceled）不阻止新任务（`force`/重新下载场景）。
  3. 若 `record.destinationClaim !== null`：不得存在另一个**非终态**任务拥有相同 `destinationClaim`（按 store 规范化键比较；**包含 interrupted/recovering**）；否则 `DESTINATION_CLAIM_CONFLICT`。终态不阻止新任务。`destinationClaim` 的占用在任务进入终态时原子释放；interrupted/recovering 不释放。
  4. 写入成功后才 resolve；失败不得留下半条记录/部分文件。
  5. 初始 `version=0`；`createdAt/updatedAt` 由 store 用实现时间/注入时钟设置（若 record 已给可校验）。
  6. 返回记录副本。
- 错误：`INVALID_ARGUMENT`、`DUPLICATE_TASK_ID`、`DUPLICATE_ACTIVE_KEY`、`DESTINATION_CLAIM_CONFLICT`、`STORE_IO_ERROR`。
- 并发保证：N 个并发 `create` 同活跃 `idempotencyKey` 恰一个成功其余 `DUPLICATE_ACTIVE_KEY`；同 `destinationClaim` 恰一个成功；不同键全部成功且 id 无碰撞。

### 3.2 `get(taskId, opts?) → Promise<TaskRecord|null>`

- `opts?: { sessionId?: string }`：提供 `sessionId` 时，若记录不存在或 `sessionId` 不匹配 → 返回 `null`（不泄露存在性）；不传（仅内部管理/测试）返回任意会话记录。
- 返回深拷贝；不修改 store。
- 错误：`INVALID_ARGUMENT`（taskId 非字符串/空）、`STORE_IO_ERROR`。

### 3.3 `update(taskId, patch, opts) → Promise<TaskRecord>`

- `opts` 必填：
  `{ expectedVersion: number, sessionId?: string, expectedStates?: TaskState[], leaseOwner?: string, leaseTimeoutMs?: number }`
- **CAS 原子语义（规范）**：
  1. `expectedVersion` 必须等于当前 `version`，否则 `STALE_VERSION`（并发写仅一个成功）。
  2. 提供 `expectedStates` 时当前 `state` 必须在列表中，否则 `STATE_CONFLICT`。
  3. `patch.state` 若存在：必须是状态机合法迁移（`queued→inspecting→probing→running→verifying→completed`；非终态→`failed/canceled/interrupted`；`interrupted→recovering→running/queued/failed/canceled`；终态不可迁出）；非法→`ILLEGAL_TRANSITION`。patch 不得修改 `taskId/sessionId/createdAt`（尝试→`INVALID_ARGUMENT`）。
  4. 提供 `sessionId` 时记录必须属于该会话，否则按不存在返回 `TASK_NOT_FOUND`（不泄露存在性）。
  5. **原子领取**：Worker 以 `patch={ state:'inspecting', lease:{workerId,pid,host,leaseUntil,heartbeatAt} }`、`opts={expectedVersion, expectedStates:['queued'], leaseTimeoutMs}` 调用；store 必须在同一原子操作内验证版本/状态并写入 `state` + `lease` + 递增 `version`；并发多个 Worker 只能一个成功，其余得 `STALE_VERSION` 或 `STATE_CONFLICT`。
  6. **租约（lease）**：`lease` 结构见 `Lease`；若 `opts.leaseOwner` 提供：只有当记录当前 `lease.workerId===leaseOwner` 时允许续租/运行中更新（心跳通过 update 更新 `lease.heartbeatAt/leaseUntil`）；否则 `LEASE_OWNED_BY_OTHER`；租约已过期时普通 owner 更新被拒（`LEASE_EXPIRED`），接管只能通过 `recover`/受控路径。**对持有有效/过期 lease 的任务执行续租或运行中更新时，调用方（Worker/TaskService）必须传 `opts.leaseOwner`；未传的更新仅允许受控管理路径，不得被 Worker 用来绕过 owner 校验（Phase 1 由 TaskService 强制）。**
  7. 任何成功 `update` 自动 `version+1`、`updatedAt` 更新；返回更新后的记录副本；终态记录不可通过 update 修改状态。**D4 冻结：终态更新白名单固定为 `artifact`、`verification`、`result` 三个观测/结果元数据字段**；不允许改变 state/params/lease/progress/error 等；不在白名单→`ILLEGAL_TRANSITION`/`INVALID_ARGUMENT`。
  8. 版本检查/状态检查/写入必须原子（不可读-改-写分离产生丢失更新）。
- 错误：`STALE_VERSION`、`STATE_CONFLICT`、`ILLEGAL_TRANSITION`、`LEASE_OWNED_BY_OTHER`、`LEASE_EXPIRED`、`TASK_NOT_FOUND`、`INVALID_ARGUMENT`、`STORE_IO_ERROR`。
- 返回：更新后的 `TaskRecord` 深拷贝。

### 3.4 `list(query?) → Promise<{ items: TaskRecord[], nextCursor?: string }>`

- `query?: { sessionId?: string, states?: TaskState[], idempotencyKey?: string, destinationClaim?: string, leaseExpiredBefore?: number, limit?: number, cursor?: string }`。
- 默认调用必须带 `sessionId`（不传仅允许内部管理/测试路径；契约测试可显式传）；按 `sessionId` 过滤，不泄露跨会话记录。
- `states` 过滤精确匹配集合；`idempotencyKey`/`destinationClaim` 精确过滤；`leaseExpiredBefore` 用于查找 `lease.leaseUntil < now`（或 <= 视实现一致定义，冻结：`leaseUntil < leaseExpiredBefore`）的非终态任务（供恢复器扫描）。
- 稳定排序 `(createdAt, taskId)`；`limit` 正整数（默认 100，最大 1000）；`cursor` 分页不重不漏；返回 `nextCursor` 可为空。
- 错误：`INVALID_ARGUMENT`、`STORE_IO_ERROR`。

### 3.5 `delete(taskId, opts?) → Promise<void>`

- `opts?: { sessionId?: string, expectedVersion?: number }`。
- 仅允许删除终态任务（`completed`/`failed`/`canceled`）；非终态→`TASK_NOT_TERMINAL`；`expectedVersion` 给定时不符→`STALE_VERSION`；会话不符→`TASK_NOT_FOUND`。
- 只删除任务记录/元数据（不含用户最终文件；不含仍被活跃任务引用的资源）；删除不存在→`TASK_NOT_FOUND`（或幂等？冻结：不存在→`TASK_NOT_FOUND`，重复删除需由上层幂等处理）。
- 错误：`TASK_NOT_TERMINAL`、`STALE_VERSION`、`TASK_NOT_FOUND`、`INVALID_ARGUMENT`、`STORE_IO_ERROR`。

### 3.6 `recover(opts) → Promise<{ interrupted:string[], recoverable:string[], skipped:string[], corrupt:string[] }>`

- `opts: { now: number, leaseTimeoutMs?: number, workerId?: string }`（`now` epoch ms；`leaseTimeoutMs` 本轮用于判定/计算；实现可结合记录 lease 过期时间）。
- 语义（规范，**D2 明确**）：
  1. **跳过规则**：`queued`（从未持有 Worker/部分工作，由调度器重新入队）与所有 `recovering`（已在恢复中，重复 recover 必须幂等，不重复迁移/接管）直接列入 `skipped`，状态不变；仍持有有效未过期 lease（`lease.leaseUntil > now`）的非终态任务也列入 `skipped`，不抢占；
  2. **执行态过期/缺失 lease 接管**：`inspecting/probing/running/verifying` 中 lease 过期或缺失 owner 的任务，以及 `interrupted` 且无有效 lease 的任务，在**单个原子受控恢复操作**内迁移到 `recovering`。该迁移语义上等价于合法的 `interrupted → recovering`（执行态先被判定中断再恢复接管），是迁移表中唯一允许执行态直接进入 `recovering` 的受控例外；普通 `update` 仍不得跳过 `interrupted`。本次成功迁移的任务 ID 同时返回在 `interrupted`（检测到/被接管的原执行态或 interrupted 任务）与 `recoverable`（已进入 recovering、可被接管的同一任务）数组中；**每个任务只迁移/接管一次**（CAS + 并发 recover 仅一个成功）；
  3. 终态任务不动；损坏/无法解析记录进入 `corrupt` 并隔离（例如重命名 `.corrupt` 副本），不得静默丢弃/伪造 completed；`corrupt` 列表独立于 skipped/recoverable；
  4. `leaseTimeoutMs` 用于判定过期（记录 leaseUntil 缺失时按 `now - updatedAt > leaseTimeoutMs` 等实现规则需在实现文档明确并测试；契约测试冻结：有效 lease 以 `lease.leaseUntil > now` 为未过期；过期未完成→可恢复）；
  5. 返回结构字段齐全（无内容为空数组）：`{ interrupted:string[], recoverable:string[], skipped:string[], corrupt:string[] }`。
  6. **占用语义**：`recover` 不释放 `interrupted`/`recovering` 的 `idempotencyKey` 与 `destinationClaim`；仅当任务迁移到终态 `failed`/`canceled` 时才原子释放占用；恢复成功迁移到 `queued`/`running` 同一 `taskId` 继续占用；恢复器不得把 interrupted 任务当作可新建状态；新请求在 interrupted/recovering 期间不得绕过旧任务创建第二个任务。
- 错误：`INVALID_ARGUMENT`、`STORE_IO_ERROR`、`STORE_BUSY`、`TASK_RECOVERY_PENDING`（供上层映射，store 本身不创建任务）。

### 3.7 `cleanup(opts) → Promise<{ removedTasks:string[], removedTempDirs:string[], skippedActive:string[], errors:Array<{taskId?:string,path?:string,message:string}> }>`

- `opts: { now: number, retentionDays?: number, retentionMs?: number, dryRun?: boolean }`（`retentionDays`/`retentionMs` 至少/默认 `config??` 由调用方传；默认 30 天；以终态完成/更新时间计算）。
- 语义：
  1. 仅清理超过保留期的**终态**任务记录（含事件/元数据；不含用户最终文件）；非终态/活跃任务列入 `skippedActive`，无论多旧都不清理；
  2. 清理属于已删除/过期终态任务的任务暂存目录（如 `.dsh-dl-staging/<task_id>`）；**绝不删除用户下载的最终文件**；不得清理仍被活跃任务引用的暂存目录；
  3. `dryRun:true` 只返回将要清理的列表，不做任何删除；
  4. 幂等；部分失败记入 `errors` 但不静默成功；completed 复用 TTL（默认 30 天）仅影响复用资格，不是 cleanup 删除文件的依据。
- 错误：`INVALID_ARGUMENT`、`STORE_IO_ERROR`、`STORE_BUSY`。

## 4. 状态迁移表（store 与状态机一致）

| from | 允许 to |
| --- | --- |
| queued | inspecting, failed, canceled |
| inspecting | probing, failed, canceled, interrupted |
| probing | running, failed, canceled, interrupted |
| running | verifying, failed, canceled, interrupted |
| verifying | completed, failed, canceled, interrupted |
| interrupted | recovering, failed, canceled |
| recovering | running, queued, failed, canceled |
| completed / failed / canceled | 无（终态不可迁移；仅 `artifact`/`verification`/`result` 白名单字段可更新，见 D4） |

- 非法迁移 → `ILLEGAL_TRANSITION`；`expectedStates` 不符 → `STATE_CONFLICT`；版本不符 → `STALE_VERSION`。
- **受控恢复例外（D2）**：`recover` 可对 `inspecting/probing/running/verifying`（lease 过期/缺失）或 `interrupted`（无有效 lease）任务执行“中断检测 + 接管”的原子迁移，最终状态为 `recovering`（语义等价于执行态 → interrupted → recovering）；`queued` 与 `recovering` 跳过；普通 `update` 仍须遵守上表。

## 5. TaskStore 错误集合（接口冻结）

`INVALID_ARGUMENT`、`DUPLICATE_TASK_ID`、`DUPLICATE_ACTIVE_KEY`、`DESTINATION_CLAIM_CONFLICT`、`STALE_VERSION`、`STATE_CONFLICT`、`ILLEGAL_TRANSITION`、`LEASE_OWNED_BY_OTHER`、`LEASE_EXPIRED`、`TASK_NOT_FOUND`、`TASK_NOT_TERMINAL`、`TASK_ALREADY_ACTIVE`、`TASK_RECOVERY_PENDING`、`STORE_BUSY`、`STORE_CORRUPT`、`STORE_IO_ERROR`（语义见 API-CONTRACT 第 9 节与 errors.js）。

## 6. Phase 0 / Phase 1 验证边界（规范）

- Phase 0 只提供此接口文件 `lib/task/task-store.js`（常量/typedef/`assertTaskStoreShape`）与测试夹具 `MemoryTaskStore`；用其执行 `test/task-store-contract.mjs` 14 类契约。MemoryTaskStore 仅在内存/单进程/注入时钟下工作，**不证明持久化、跨进程、崩溃恢复**，不代表生产验收。
- Phase 1 生产 FileTaskStore（Node>=18 内置模块、临时文件+rename、单写者队列/跨进程锁等）必须：
  1. 不改断言通过同一套 `test/task-store-contract.mjs`（含新增 interrupted/recovering 占用语义测试）；
  2. 额外通过真实并发（多 Worker/并发请求）、跨进程（多个真实 OS 进程共享同 dataDir）、崩溃恢复（强杀/断电式半写/损坏隔离/孤儿暂存/发布后终态前崩溃补齐/重启重入队，包含 interrupted/recovering 占用不释放、仅终态释放的验证）、磁盘满/权限错误、Windows rename/锁行为专项测试；
  3. 不得用 MemoryTaskStore 或单进程测试替代；未完成这些验证不得宣称生产实现满足契约。
- 可选 SQLite 实现同样通过同一契约测试与自身事务/并发/崩溃测试；Node 版本策略按 D6 与默认 Node>=18 承诺处理。