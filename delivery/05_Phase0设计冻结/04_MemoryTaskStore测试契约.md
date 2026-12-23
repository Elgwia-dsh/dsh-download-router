# 04 — MemoryTaskStore 测试契约（Phase 0 测试夹具；非生产实现）

> 状态：**已冻结并完成 D1–D6 修订（2026-12-24）；Phase 0 已实现 MemoryTaskStore 测试夹具与 C01–C14 可执行契约测试；非生产实现**。  
> 范围：`download-router/test/fixtures/memory-task-store.mjs`（测试专用参考实现）+ `download-router/test/task-store-contract.mjs`（可执行契约测试套件）。  
> 重要：MemoryTaskStore 仅用于 Phase 0 验证七方法契约测试与纯语义（CAS/唯一键/原子 claim/lease 逻辑），**单进程、内存、注入时钟，不证明持久化、跨进程并发、崩溃恢复**；不代表 Phase 1 生产 FileTaskStore 验收。Phase 1 FileTaskStore 必须不改断言通过同一契约测试，并另行通过真实并发/跨进程/崩溃恢复测试（见 03 文档与 ARCHITECTURE `7.6）。

## 1. MemoryTaskStore 夹具要求（仅测试用）

- 位置：`test/fixtures/memory-task-store.mjs`；不进生产 `lib/`，不导出到包公共 API，不随 npm 发布为运行时代码（仅 tests，package.json files 不包含 test）。
- 依赖：仅 Node 内置（纯 JS Map/structuredClone/assert 等）；不依赖文件系统/网络/第三方库；零生产依赖。
- 构造：`createMemoryTaskStore({ now = () => Date.now() } = {})`；可注入时钟，所有时间戳/lease 过期判断用注入时钟；不调用真实 sleep。
- 数据：`Map<taskId, TaskRecord>`；内部所有读/写返回深拷贝（`structuredClone` 或等价），外部修改不写穿；内部串行化队列/mutex 模拟单写者（所有 mutating 方法串行执行），保证 `create`/`update` 的原子语义；**由于 JS 单线程，并发测试通过 Promise.all 与显式让出执行权（`await Promise.resolve()`）触发的交错来验证；这不能替代真实多进程/文件崩溃测试**。
- 必须实现七方法：`create/get/update/list/delete/recover/cleanup`，语义/错误码完全遵循 03_TaskStore接口冻结.md；额外可暴露测试辅助（不计入契约）：`snapshot()`、`advanceTime(ms)` 或测试外部改时钟。
- 状态机校验：store 内部使用与契约一致的允许迁移表；终态不可迁移；声明/实现遵循 03 文档 `4。
- 错误：所有契约错误以带 `code` 的 Error reject（或按 03 文档统一方式），code 必须在 `errors.js`/API-CONTRACT 注册。
- 生命周期：仅测试脚本 import；不写文件、不访问网络；测试结束不遗留 timer/句柄。
- 限制声明（代码注释+测试输出/文档必须写）：
  - 不验证磁盘持久化/临时文件+rename/fsync；
  - 不验证跨进程锁/多进程竞争/真正的 OS 进程崩溃；
  - 不验证磁盘满/权限拒绝/Windows 文件语义；
  - 不验证性能/数据规模；
  - 通过本契约测试仅是 Phase 1 的前置条件，不是生产就绪证明。

## 2. 可执行契约测试套件 `test/task-store-contract.mjs`

- 导出 `runTaskStoreContract({ storeFactory, tmpDir? })` 或通过命令行运行 MemoryTaskStore 夹具；Phase 1 可将同一套件运行在 FileTaskStore 上（**同一断言，不降低、不跳过**）。
- 基础测试数据 builder（统一生成 TaskRecord）：
  - 固定 `taskId`（测试生成）、`sessionId`（如 s1/s2）、`state='queued'`、`version=0`、`idempotencyKey`、`destinationClaim`、`params`（urlCanonical/destCanonical/special/checksum/mirrors/refreshBaseline/verify/timeoutMs/onConflict/onConflictSource）、`artifact`、`verification`、`lease:null` 等。
- 断言原则：不使用真实时间 sleep；用注入时钟/固定 `now`；失败必须抛出 assert（不得 catch 后 skip）；每个用例标明契约编号。

## 3. 十四类契约测试（与 Phase 0 计划的 14 类对应）

### C01 接口形状与基本约束
- 七个方法存在、为函数、调用返回 Promise；无多余必需方法；记录为副本；不依赖 DSH/网络/外部存储；非法输入返回约定错误码。

### C02 create：唯一 taskId、原子幂等键/目标声明唯一性
- 正常创建→get 可取、初始 version=0、state=queued、createdAt/updatedAt 合理；
- 重复 `taskId` → `DUPLICATE_TASK_ID`；
- 非终态（queued/inspecting/probing/running/verifying/interrupted/recovering）同 `idempotencyKey` 第二个 create → `DUPLICATE_ACTIVE_KEY`；特别验证 `interrupted`（非 active 执行态但属非终态）与 `recovering` 仍占用并阻止同键新任务；
- 非终态同 `destinationClaim` 第二个 create → `DESTINATION_CLAIM_CONFLICT`；特别验证 interrupted/recovering 仍占用 destinationClaim，不能绕过旧任务创建第二个；
- 已有终态（completed/failed/canceled）同 key/claim 允许创建新任务（新 id）；
- 并发 N 个 `create`（同活跃 key，或同 claim）→ 恰 1 成功，其余对应错误；不同 key/claim 全部成功且 taskId 无碰撞；
- 外部修改返回记录不影响 store（副本）。

### C03 get：会话隔离与副本
- 按 id 可取；不存在→null；传 sessionId 不匹配→null（不泄露存在性）；不传 sessionId 可取（内部管理路径）；返回深拷贝写穿测试。

### C04 update：CAS、状态机与字段保护
- 正确 expectedVersion 成功→version+1、updatedAt 更新；
- 旧 version→`STALE_VERSION`；
- patch 修改 taskId/sessionId/createdAt→拒绝 `INVALID_ARGUMENT`；
- 非法状态迁移（queued→completed、completed→running、failed→queued 等）→`ILLEGAL_TRANSITION`；
- expectedStates 不匹配→`STATE_CONFLICT`；
- 终态后仅允许白名单字段 `artifact`/`verification`/`result` 更新（D4 统一）；修改 state/params/lease/progress/error→拒绝；
- 并发 N 个同 expectedVersion update → 恰 1 成功其余 `STALE_VERSION`。

### C05 原子 claim（并发领取）
- 两个并发 Worker 对同一 queued 任务以 `update` 带 `patch.state='inspecting' + lease`、`expectedStates:['queued']` 领取 → 恰 1 成功，另一个失败（`STALE_VERSION`/`STATE_CONFLICT`，固定由实现按顺序返回可接受之一但只一个成功）；
- 成功记录 state=inspecting 且 lease 完整；后续另一 worker 更新被拒 `LEASE_OWNED_BY_OTHER`；
- 未领取的任务不能被运行中状态更新跳过状态机（`ILLEGAL_TRANSITION`/`STATE_CONFLICT`）。

### C06 lease 与心跳
- owner 续租延长 leaseUntil、更新 heartbeatAt、version+1；
- 非 owner 续租/更新运行中字段→`LEASE_OWNED_BY_OTHER`；
- 过期 lease（注入时钟推进）owner 再更新→`LEASE_EXPIRED`；
- 续租后过期时间按新 leaseUntil 判断；lease 缺失/损坏字段的处理按契约（非法→`INVALID_ARGUMENT`/`STATE_CONFLICT`）。

### C07 list：会话/状态/键/分页/租约过滤
- `sessionId` 过滤不泄露其他会话；
- `states` 过滤准确；
- `idempotencyKey`/`destinationClaim` 精确匹配；
- `leaseExpiredBefore` 返回非终态且 `leaseUntil < now` 的任务（无 lease 不匹配该过滤，按契约）；
- `limit`/`cursor` 稳定排序不重不漏；空结果 shape 正确；非法 limit/cursor → `INVALID_ARGUMENT`。

### C08 delete：终态约束与不删用户文件
- 删除 completed/failed/canceled→成功、get=null、list 不出现；
- 删除非终态→`TASK_NOT_TERMINAL`；
- expectedVersion 不符→`STALE_VERSION`；session 不匹配→`TASK_NOT_FOUND`；
- 不存在→`TASK_NOT_FOUND`；
- 测试在 tmpDir 放“用户最终文件”哨兵（若传递路径配置）验证 delete 不触碰；Memory 无文件操作，外部哨兵不变。

### C09 recover：过期租约接管、幂等、不双接管（D2 明确）
- 空库→空结果结构；`queued` 与已 `recovering` 任务 → 列入 `skipped`，状态不变（queued 由调度器重入队；recovering 重复 recover 幂等）；
- 有效未过期 lease（`leaseUntil > now`）→列入 `skipped`，状态不变、owner 不变；
- 过期 lease 的执行态任务（inspecting/probing/running/verifying），以及**缺失 lease 的执行态任务**、无有效 lease 的 interrupted 任务 → 在受控原子恢复操作中迁移到 `recovering`，同时返回在 `interrupted` 与 `recoverable` 数组（语义等价于 interrupted→recovering；普通 update 仍遵守迁移表）；原 owner 不能再通过 `update` 写（`LEASE_EXPIRED`/`LEASE_OWNED_BY_OTHER`）；
- **占用语义验证**：recover 过程中产生的 `interrupted`/`recovering` 任务仍占用 `idempotencyKey` 与 `destinationClaim`（同 key/claim 的 create 仍返回 `DUPLICATE_ACTIVE_KEY`/`DESTINATION_CLAIM_CONFLICT`）；recover 成功转为 queued/running 同一 taskId 继续占用；仅当恢复失败迁移到终态 `failed`（或 `canceled`）后才释放占用，之后同 key/claim 允许 create 新任务（两种终态均须测试）；
- 并发/重复 `recover` → 同一任务只被接管/迁移一次（第二次不再重复迁移，已 recovering 列入 skipped，幂等）；
- 终态任务不动；
- 损坏记录（Memory 夹具可通过测试辅助注入非法内部记录模拟）→进入 `corrupt`，不静默丢弃、不伪造 completed；
- 返回 `interrupted/recoverable/skipped/corrupt` 四数组结构完整；C09 必须覆盖 queued/recovering 跳过、缺失 lease 执行态、failed 与 canceled 释放。

### C10 cleanup：保留期、活跃保护、不删用户文件
- 超过 retention 的终态记录被清理；未过期终态保留；
- 活跃/非终态任务无论多旧都进 `skippedActive`，不删；
- 任务暂存目录（Memory 夹具可用注入路径/测试辅助记录）按规则清理；**用户最终文件哨兵绝不删除**；
- `dryRun:true` 结果列表相同但存储无任何变化；
- 重复 cleanup 幂等；部分失败记录 `errors` 不静默成功（Memory 可用注入失败钩子测试）；
- completed TTL/复用关闭配置不影响 cleanup 的用户文件边界（TTL/reuse 仅属复用层配置，不是 cleanup 参数；cleanup 只按 retention 清理终态记录/暂存，永不删用户最终文件）。

### C11 状态机遍历与终态不可逆
- 逐一验证 03 文档允许迁移成功；不允许迁移全部拒绝（`ILLEGAL_TRANSITION`）；
- 终态（completed/failed/canceled）任何迁移/`update` 改 state/params/lease 被拒；仅 `artifact`/`verification`/`result` 观测/结果白名单可更新（D4 统一）；
- 并发迁移竞争（如 running→verifying vs running→failed）→仅一个成功（CAS）。

### C12 并发组合与唯一性压力（内存语义，必须真实并发调用）
- 并发 create 同 key + claim 混合：恰一成功，错误码正确；
- 并发 claim + heartbeat + recover 组合：必须实际并发执行 heartbeat 与 recover，不出现两个有效 owner；要么 heartbeat 续租成功且 recover 跳过，要么 recover 接管且原 owner 更新失败；过期后原 owner 写失败；新 recover 后仅一个接管者；
- 并发 cleanup（实际删除，非仅 dryRun）/delete/list/get 不产生异常/不出现半记录；被清理或删除的旧任务只由 cleanup/delete 其中之一移除，delete 另一路看到 TASK_NOT_FOUND；列表读取到的记录始终是完整版本（旧或新）；活跃任务不受影响；
- (重复强调) 本类只验证 Memory 的原子语义；真实多进程/崩溃在 Phase 1。

### C13 错误码/参数校验/不可变性
- 每个方法的非法入参（空/错类型、缺 expectedVersion、非法 limit/状态、不存在 taskId 等）返回 03 文档规定 error code；
- 方法不 mutate 调用方传入的 record/patch/query（deep freeze 测试）；返回值深拷贝；
- 未知/多余错误的情况不抛出未定义异常；所有契约错误必须以 `Error` 实例 reject，带已注册的 `code`（测试必须断言 `err instanceof Error`）。

### C14 契约套件可复用性（实现无关）
- `runTaskStoreContract({ storeFactory, tmpDir?, hooks? })` 不依赖具体存储技术/路径布局/内部字段；接受任意 `storeFactory({ now })` 与注入时钟；Memory 夹具提供测试辅助（`__injectCorrupt`/`__setTempDir`/`__failCleanup`），Phase 1 生产实现通过 `hooks` 注入等价故障；无法提供故障注入时对应测试必须明确失败，不得 skip；
- 测试全部断言来自契约文档（非 Readme）；不得 contain 特定实现的跳过分支（除非平台特定由 Phase 1 专项测试负责，不进入本契约核心）；
- 测试脚本退出码：全通过 0，任何断言失败非 0；禁止 `skip` 计数为通过；测试输出打印通过/失败数与失败详情。

## 4. Phase 1 生产实现必须额外执行的测试（不属于 Phase 0 的 Memory 契约夹具）

- FileTaskStore 用同一 `runTaskStoreContract` 不改断言运行；
- 真实并发/跨进程：多个 OS 进程同 dataDir 抢锁/claim/update CAS/lease，仅一个赢家；无锁/锁过期/心跳失败恢复；
- 崩溃恢复：强制杀进程、断电式半写 state.json、写临时文件后崩溃、rename 前后崩溃、孤儿暂存清理、重启 queued 重入队、发布后终态前崩溃补齐；
- 持久化/错误：磁盘满、权限拒绝、Windows rename/覆盖/锁/共享冲突、损坏 JSON 隔离、跨重启 id/version/观测保持；
- 未通过这些真实测试不得宣称生产 TaskStore 满足契约；不得用 MemoryTaskStore 结果替代。

## 5. 冻结结论

- 本文件定义 MemoryTaskStore 为**测试夹具**而非实现；Phase 0 的契约验证以 14 类（C01–C14）可执行测试为目标；C02/C09 必须包含 interrupted/recovering 占用与终态释放断言的用例；
- 所有断言必须真实执行、不得静默跳过、不得削弱断言；失败即非 0 退出并报告；
- Phase 1 的 FileTaskStore 必须通过同一套测试（不降低断言）并完成真实并发/跨进程/崩溃恢复验证。