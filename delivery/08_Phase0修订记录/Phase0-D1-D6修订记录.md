# Phase 0 D1–D6 冲突修订记录

> 日期：2026-12-24  
> 依据：舰长对验收审查报告 D1–D6 的处理方向，其中 D1（reverify 与 completed TTL）为最高优先级。  
> 范围：按决定修订冻结设计文档、Policy 实现与测试、TaskStore 契约测试与本地 HTTP 夹具；同步交付副本到 GitHub 测试仓库。**不进入前置修复或 Phase 1。**

## 1. 舰长决定与落地结果

| 编号 | 舰长决定 | 落地结果 | 代码/测试/文档位置 |
| --- | --- | --- | --- |
| D1 | TTL 不应阻止对现有文件重新校验；reverify:true 不得因 TTL 过期变成重新下载 | `decideReuse`：completed + `reverify:true` 即使 TTL 过期/`reuseCompleted:false`/`completedAt` 缺失也返回 `reuse_completed`（reason `reverify_candidate`），绝不 `create_new`；`force:true` 或 `refreshBaseline:true` 与 reverify 冲突 → action `reject`/errorCode `CONFLICTING_PARAMS`；参数不兼容 → `param_conflict`/`TASK_PARAMETER_CONFLICT`。`evaluateCompletedReuse`：reverify 返回 `eligible:false, requiresReverify:true`，TTL/复用关闭/已存 verification/历史 identity mismatch 均不阻断，除状态/参数/文件存在性/控制冲突外 reason 为 `reverify_requested`；不延长 TTL。冻结文档同步 TASK-LIFECYCLE §3.2/§4.2/§5.3/§11、API-CONTRACT §2/§5.2/§7、02 decideReuse/evaluateCompletedReuse、05 T03。 | `lib/policy/idempotency.js`；`test/policy-idempotency.mjs`；`docs/TASK-LIFECYCLE.md`、`docs/API-CONTRACT.md`；`05_Phase0设计冻结/02_Policy模块接口冻结.md`、`05_测试类别与测试目标.md` |
| D2 | 明确 recover 的跳过规则和合法迁移 | 文档明确：`queued`（无部分工作，由调度器重入队）与 `recovering`（已在恢复中，重复 recover 幂等）跳过并列入 `skipped`；`inspecting/probing/running/verifying` 过期/缺失 lease 以及 `interrupted` 无有效 lease 的任务在单个原子受控恢复操作中转入 `recovering`（语义等价于 interrupted→recovering；普通 update 仍遵守迁移表，不得跳过 interrupted）；本次迁移任务同时列入 `interrupted` 与 `recoverable`；不释放占用。C09 新增 queued/recovering 跳过、缺失 lease 执行态、canceled 释放测试。 | `docs/TASK-LIFECYCLE.md`、`docs/ARCHITECTURE.md`；`03_TaskStore接口冻结.md`、`04_MemoryTaskStore测试契约.md`、`05_测试类别与测试目标.md`；`test/task-store-contract.mjs`（C09） |
| D3 | 统一预测配置 schema | 统一为 `config.prediction.*`：`syncMaxSeconds`(默认15)、`asyncMinSeconds`(默认45)、`minConfidenceForSync`(默认0.7)、`safetyMarginSeconds`(默认0，非负有限秒，换算毫秒向上取整)；`waitBudgetMs`/`timeoutMs`/`limits`/`clampWaitBudget` 保持顶层；移除旧 `safetyMarginMs` 读取。实现只读取 `config.prediction`，并对非对象配置返回 `INVALID_ARGUMENT`。 | `lib/policy/timeouts.js`；`test/policy-timeouts.mjs`；`docs/PREDICTION-ENGINE.md`；`02_Policy模块接口冻结.md`、`05_测试类别与测试目标.md` |
| D4 | 统一终态字段白名单 | 所有文档统一为终态仅允许更新 `artifact`、`verification`、`result` 三个观测/结果元数据字段；`state`、`params`、`lease`、`progress`、`error` 等不可修改。文档与 `test/task-store-contract.mjs` 的 C04 白名单断言与此一致（C11 覆盖完整状态迁移矩阵，不单独断言白名单）；`lib/task/task-store.js` 仅定义字段 typedef，不含独立白名单注释。 | `docs/ARCHITECTURE.md`；`03_TaskStore接口冻结.md` §3.3/§4；`04_MemoryTaskStore测试契约.md` C04/C11；`lib/task/task-store.js` 字段 typedef；`test/task-store-contract.mjs` C04 |
| D5 | 补齐错误码注册表 | `02_Policy模块接口冻结.md` 的 `ERROR_CODES` 从 37 个补齐到 39 个，加入 `TASK_NOT_FOUND`、`TASK_NOT_TERMINAL`（category `task`，retryable `false`），与 `errors.js`、API-CONTRACT §9、03/04 一致；T01 断言 39 个且两码存在。 | `02_Policy模块接口冻结.md`；`lib/policy/errors.js`（已含 39 个）；`test/policy-conflict.mjs` |
| D6 | 明确 sync/auto 在 waitBudgetMs=0 的边界行为 | `resolveWaitBudgetMs` 仍允许 0；`planWaitPolicy`：`sync` 始终返回 `decision:'wait'`，预算 0 时 `effectiveWaitBudgetMs:0`（上层等待 0ms 返回 accepted 同一 task，不取消/不重启）；`auto` 当 `waitBudgetMs===0` 时直接返回 `decision:'background', reason:'zero_wait_budget'`（即使估计为 0 也不等待）；`background` 立即 accepted。 | `lib/policy/timeouts.js`；`test/policy-timeouts.mjs`；`docs/API-CONTRACT.md`、`docs/PREDICTION-ENGINE.md`；`02_Policy模块接口冻结.md`、`05_测试类别与测试目标.md` |

## 2. 同时修复的验收发现问题

- **Policy：`canonicalizeUrl` 保留原始 path/query**：不再用 WHATWG URL 的 `.pathname`（避免把 `/a/../b` 解析成 `/b`、改写反斜杠）；从原始输入截取 path 与 query，`new URL` 仅用于校验及 scheme/host/default-port/userinfo 归一。T03 增加点段、重复斜杠、编码、query/signature 保留用例。
- **Policy：`evaluateCompletedReuse` 的 `verify:'always'` 判定**：仅接受可信来源、`expected`/`actual` 有效且一致的 `verified` 记录；拒绝 `computed`、`not_requested`、`unverified`、`size_only` 及空 `actual`。T03 增加对应反例与可信 verified 正例。
- **`formatVerification` 文档同步**：明确输入 `status:'verified'` 但 expected/actual 不一致时必须输出 `mismatch`、`verified:false`，不能只信任传入 status。
- **TaskStore 契约测试补强**：C09 增加缺失 lease 执行态与 canceled 释放；C12 增加真实并发 heartbeat+recover、delete+cleanup+list（非 dryRun）测试；C13 `expectReject` 断言 `err instanceof Error`；C14 文档明确 `runTaskStoreContract({ storeFactory, tmpDir?, hooks? })` 与故障注入钩子约定。
- **T06 本地夹具**：`test/fixtures/local-http-server.mjs` 支持配置 `etag`（可禁用）与 `lastModified`（Date/毫秒/字符串），200/206 均返回；`test/local-fixture.mjs` 增加对应自检（由 6 项增至 7 项）。
- **最终验收文档收尾（2026-12-24）**：修正 01–06 冻结文档的状态头/标题、06 的提交与实际测试数量表述，重新生成合并全集并同步交付副本；不修改内核 `8e10851` 对应源码/测试，不进入 Phase 1。

## 3. 修改文件清单

### 内核仓库（提交 `8e10851`，基线 `ede89dd`）

- 实现：`lib/policy/idempotency.js`、`lib/policy/timeouts.js`
- 测试：`test/policy-conflict.mjs`、`test/policy-idempotency.mjs`、`test/policy-timeouts.mjs`、`test/task-store-contract.mjs`、`test/local-fixture.mjs`、`test/fixtures/local-http-server.mjs`
- 文档：`docs/ARCHITECTURE.md`、`docs/TASK-LIFECYCLE.md`、`docs/API-CONTRACT.md`、`docs/PREDICTION-ENGINE.md`、`CHANGELOG.md`
- 未修改生产运行时（`router.js`/`transport.js`/`special.js`/`guard.js`/`permission.js`/`config.js`/`bin/dl.js`/`lib/index.js`）；未进入 Phase 1。

### 工作区与交付文档

- `05_Phase0设计冻结/`：`00_冻结说明与规则对照.md`（新增 D1–D6 修订表）、`01_Phase0设计冻结档案.md`、`02_Policy模块接口冻结.md`、`03_TaskStore接口冻结.md`、`04_MemoryTaskStore测试契约.md`、`05_测试类别与测试目标.md`、`Phase0-设计冻结全集.md`（重新生成）。
- `07_Phase0验收审查报告/Phase0-验收审查报告.md`：顶部标注 D1–D6 已修订及 Policy 问题已修复，保留原始审查记录。
- 本记录 `08_Phase0修订记录/Phase0-D1-D6修订记录.md`。

## 4. 实际测试输出（提交前）

内核 `npm test`（工作目录 `E:\dsh-home\plugins\download-router`）：

```text
test.mjs                  64 passed, 0 failed
test-e2e.mjs               6 passed, 0 failed
test/policy-conflict.mjs  12 passed, 0 failed
test/policy-checksum.mjs  12 passed, 0 failed
test/policy-idempotency   18 passed, 0 failed（原 17，新增 reverify/TTL/force 冲突与 verify always 用例）
test/policy-timeouts.mjs   7 passed, 0 failed（更新统一配置/零预算用例）
test/task-store-contract  18 passed, 0 failed（C09/C12/C13/C14 补强）
test/local-fixture.mjs     7 passed, 0 failed（原 6，新增 ETag/Last-Modified 可配置用例）
EXIT 0
```

合计 **144 passed, 0 failed, 0 skipped**（原 142；内核生产运行时未变）。

插件 `npm test`（工作目录 `E:\dsh-home\plugins\dsh-download-router`）：35 + 5 + 12 = **52 passed, 0 failed**（仅文档添加，运行时代码未变；最终以交付前复核为准）。

## 5. 仍未关闭 / 留给 Phase 1 的边界

- `leaseOwner` 仍为可选参数：当前 TaskStore 只在传入 `leaseOwner` 时校验租约归属；文档已明确 Worker/TaskService 执行态更新必须传 `leaseOwner`（未传仅允许受控管理路径）。Phase 1 必须在 TaskService 强制并增加越权测试，或进一步收紧 TaskStore 契约。
- reverify 的真实只读句柄/`fstat`/路径 `lstat`/changeTime/流式哈希链路与身份稳定性实现仍属 Phase 1；Phase 0 只验证纯策略与 `decideReuse`/`evaluateCompletedReuse` 决策（reverify 必须走单独 reverify 流程，绝不以 `decideReuse` 的 `create_new` 作为下载指令）。
- `trustPolicy` 只能由核心内部可信配置/内置默认加载；Phase 1 仍需在工具/API schema 层拒绝请求/适配器传入 `trustPolicy`/`trustLevel`/`official`，并补集成测试（Phase 0 只验证自报字段忽略）。
- FileTaskStore 的持久化/跨进程/崩溃恢复/磁盘满/Windows 文件语义测试仍未实现/未验证；MemoryTaskStore 仅测试夹具，Phase 1 生产实现必须不改断言通过同一 `runTaskStoreContract` 并另行完成专项测试。
- 当前仍停在等待舰长确认，**不自动进入前置修复或 Phase 1**。
