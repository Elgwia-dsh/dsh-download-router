# Phase 0 验收审查报告

> 审查日期：2026-12-24  
> 审查对象：本地 Phase 0 实现（内核提交 `ede89dd`，基线 `8bc7356`；插件提交 `c75b7b0`，基线 `36df0e0`）与 `05_Phase0设计冻结` 文档。  
> 审查方式：冻结文档逐项对照、`lib/policy` 与 `lib/task` 源码审阅、边界探针验证、现有测试复核；**审查期间未修改源码、设计文档或提交**。  
> 后续修订状态（2026-12-24）：D1–D6 已按舰长决定完成修订，Policy 两处实现偏差与关键测试缺口已修复，冻结文档/代码/测试已同步更新；详见 [08_Phase0修订记录](../08_Phase0修订记录/Phase0-D1-D6修订记录.md)。以下保留原始审查发现作为记录。  
> 结论：**暂缓确认 Phase 0 全部符合**。发现 Policy 2 处明确实现偏差、`interrupted`/`recovering` 4 个边界风险/口径问题、TaskStore 契约测试若干覆盖缺口，以及设计文档 6 处冲突或口径不一致。建议修订并重跑测试后再确认进入 Phase 1。

## 1. 审查结论摘要

| 审查项 | 结论 | 说明 |
| --- | --- | --- |
| Policy 实现与冻结接口 | **部分符合，有 2 处明确偏差** | 导出函数、主要返回结构、纯函数约束基本一致；`canonicalizeUrl` 丢失路径点段；`evaluateCompletedReuse` 对 `verify:always` 错误接受 `computed`/空 `actual` |
| `interrupted` / `recovering` 状态处理 | **核心正确，边界需澄清** | 状态集合、占用语义、`decideReuse` 矩阵、终态释放均正确；`recover` 对 queued/recovering 的跳过、执行态直跳 recovering、`leaseOwner` 可选、reverify/TTL 交叉需明确 |
| TaskStore 契约测试 C01–C14 | **14 类均有真实执行，但非逐条严格覆盖** | 18 个测试块全部通过、无 skip；C09/C12/C13/C14 等存在具体覆盖缺口 |
| 设计文档一致性 | **存在 6 处冲突/不一致（D1–D6）** | 其中 reverify 与 completed TTL 的优先级冲突优先级最高 |
| 现有测试运行结果 | **全部通过，但未捕获上述问题** | 内核 142 项、插件 52 项通过（0 failed、0 skipped）；说明测试用例缺少对应边界 |

## 2. 审查基线与证据

- 内核仓库：`E:\dsh-home\plugins\download-router`，Phase 0 提交 `ede89dd`；回滚基线 `8bc7356`。
- 插件仓库：`E:\dsh-home\plugins\dsh-download-router`，Phase 0 提交 `c75b7b0`；回滚基线 `36df0e0`；测试仓库 `Elgwia-dsh/dsh-download-router-test` 当前 `main` 为文档提交 `1c99944`。
- 既有测试实际结果（提交后复核）：
  - 内核 `npm test`：`test.mjs` 64 passed、`test-e2e.mjs` 6 passed、T01 12、T02 12、T03 17、T04 7、T05 18、T06 6，合计 **142 passed, 0 failed, 0 skipped**。
  - 插件 `npm test`：35 + 5 + 12 = **52 passed, 0 failed**。
  - 插件内核缺失隔离测试：`FAIL 契约测试：找不到内核…`，`EXIT 1`。
- 审查探针（只读执行）：
  - `canonicalizeUrl('https://example.com/a/../b')` → `https://example.com/b`；`/a/./b` → `/a/b`。
  - completed + `verify:'always'` + `verification:{status:'computed',actual:null}` → `evaluateCompletedReuse` 返回 `eligible:true, verificationOk:true`。
  - completed TTL 过期 + `reverify:true` → `decideReuse` 返回 `action:'create_new', reason:'reuse_expired'`。
  - worker-1 持有有效 lease 后，不传 `leaseOwner` 的 `update` 仍成功推进到 `probing`。
- 代码行号对应本地内核仓库 `ede89dd`/插件仓库 `c75b7b0`；设计文档行号对应本目录 `05_Phase0设计冻结` 的冻结档案。

## 3. Policy 实际实现与冻结接口对照

### 3.1 已核对通过的部分

- 导出清单齐全：`errors.js`（`ERROR_CODES`、`makeError`、`isErrorCode`）、`conflict.js` 7 个函数、`checksum.js` 7 个导出、`idempotency.js` 12 个核心函数、`timeouts.js` 3 个函数，均在冻结接口范围内。
- 纯函数约束满足：`lib/policy` 未引用 `node:fs`、`node:crypto`、`node:net`、`node:http`、`child_process`，无 `Date.now`/`new Date`/`Math.random`/定时器。
- 已与冻结规则一致的主要行为：
  - 冲突优先级/来源（显式、别名、配置、默认）、矛盾拒绝、目录/多文件/unknown 禁止 overwrite、rename 候选与耗尽；
  - 校验算法仅 sha256/md5、严格 hex、弱算法标注、可信上游白名单/TLS/绑定字段判定、自报 official/trustLevel 忽略；
  - `verify:always` 无预期时仅计算摘要且 `verified:false`；`formatVerification` 不会把 `computed/not_requested/size_only/unverified/mismatch` 置为 `verified:true`；
  - URL 查询顺序/重复键/编码/签名保留、主机小写/默认端口移除/fragment 移除（但路径点段问题见 3.2）；
  - `normalizeTaskParams` 指纹不含 `executionMode/waitBudgetMs/force/reverify`；`timeoutMs/onConflict` 在 active 比较、completed 不比较；
  - `decideReuse` 的 interrupted/recovering 矩阵、身份三项与 `reliable/fileIdAvailable`、reverify 前后 `changeTimeMs/handleMatchesPath` fail-closed 判定。
- 错误处理约定满足：预期失败返回 `{ok:false,error:{code,message,retryable,category,details?}}` 而非抛异常；输入不 mutate（测试含 deep freeze）。

### 3.2 明确偏差 1：`canonicalizeUrl` 使用 `new URL` 的 `pathname`，丢失原始路径点段

- 冻结要求：`new URL()` 只用于校验和协议/主机/默认端口/fragment 归一；**pathname 原样保留，不规范化重复斜杠/路径点段**。见 [TASK-LIFECYCLE](<../05_Phase0设计冻结/01_Phase0设计冻结档案.md#L338-L339>)、[ARCHITECTURE:695](<../05_Phase0设计冻结/01_Phase0设计冻结档案.md#L695>)、[02_Policy模块接口冻结.md:181](<../05_Phase0设计冻结/02_Policy模块接口冻结.md#L181>)。
- 实际实现：`lib/policy/idempotency.js:61` 使用 `u.protocol + '//' + auth + u.host + u.pathname + u.search`，而 WHATWG `URL.pathname` 会规范化路径点段与部分反斜杠。
- 复现：`https://example.com/a/../b` → `https://example.com/b`；`https://example.com/a/./b` → `https://example.com/a/b`。
- 影响：不同原始路径可能被折叠成同一个 canonical URL / 幂等键；对路径参与签名或路由的 URL 属于契约违背。
- 现有测试缺口：`test/policy-idempotency.mjs:66-78` 只测了路径大小写与尾斜杠，未测点段。
- 修复建议：仅用 `new URL` 校验并获取归一后的协议/主机/默认端口/userinfo；从原始输入截取原始 path/query 重新拼接 canonical URL。补充 `a/../b`、`a/./b`、编码与点段混合、反斜杠等 T03 用例。

### 3.3 明确偏差 2：`evaluateCompletedReuse` 对 `verify:'always'` 错误接受 `computed` 或空 `actual`

- 冻结要求：请求要求 `checksum/verify` 而原记录为 `not_requested/computed/unverified/size_only` 时，不满足复用要求（[TASK-LIFECYCLE 5.3:456-458](<../05_Phase0设计冻结/01_Phase0设计冻结档案.md#L456-L458>)）；`verificationOk` 必须判断请求的校验要求是否被原任务校验记录满足（[02:221-224](<../05_Phase0设计冻结/02_Policy模块接口冻结.md#L221-L224>)）。
- 实际实现：`lib/policy/idempotency.js:447-449` 在 `incoming.verify === 'always'` 时仅判断 `stored.status === 'verified' || stored.status === 'computed'`，未要求 `actual` 存在、可信来源或摘要匹配。
- 复现：completed 任务、`incoming.verify='always'`、`verification={status:'computed', actual:null}` 时，返回 `eligible:true, identityCheck:'match', verificationOk:true`。
- 影响：没有实际摘要校验结果的记录可被当作满足复用的校验要求，违反“不能因为身份一致就忽略校验要求”的原则。
- 现有测试缺口：`test/policy-idempotency.mjs:493-503` 只测了 `not_requested`，未测 `computed` 或 `actual:null`。
- 修复建议：`verify:'always'` 时拒绝 `computed/not_requested/unverified/size_only`；只接受可信来源且 `expected/actual` 有效一致的 `verified` 记录（至少要求 `actual` 非空字符串并与预期一致）；补充对应反例测试。

### 3.4 其他次要观察

- `lib/policy/checksum.js:280-291`：`formatVerification` 在输入 `status:'verified'` 但 `expected` 与 `actual` 不一致时，将输出状态改为 `mismatch` 且 `verified:false`。该行为比冻结文档更严格、方向安全，但属于实现额外处理，建议设计文档同步说明。
- `lib/policy/errors.js` 注册 39 个错误码；[02 错误码清单](<../05_Phase0设计冻结/02_Policy模块接口冻结.md#L12-L55>) 仅列 37 个，缺少 `TASK_NOT_FOUND`、`TASK_NOT_TERMINAL`，而 03/04/API §9 都需要它们；代码补注册是正确的，但 02 文档需同步（见 D5）。
- `trustPolicy` 的“只能由核心可信本地配置/代码内置默认值加载，不能由请求/适配器提供”在纯函数签名层无法验证；现有 T02 只验证了自报 `official/trustLevel/trustPolicy` 被忽略，**没有请求/适配器 schema 拒绝这些字段的测试**；这是 Phase 1 TaskService 必须补齐的边界。
- `trustPolicy` 校验允许 `requiredBindingFields` 缺省并按 `[]` 处理，比接口类型更宽松；建议要求该字段显式存在（可为空数组），避免配置拼写错误静默放宽绑定要求。

## 4. `interrupted` / `recovering` 状态处理核对

### 4.1 正确的部分

- 状态分类一致：`isActiveState(interrupted)=false`、`isNonTerminalState(interrupted)=true`、`isActiveState(recovering)=true`；`lib/task/task-store.js` 中 `ACTIVE_TASK_STATES`、`NON_TERMINAL_TASK_STATES`、`TERMINAL_TASK_STATES` 与 `idempotency.js` 一致。
- `TaskStore.create` 使用 non-terminal（含 interrupted/recovering）检查重复 `idempotencyKey` / `destinationClaim`；仅终态释放占用。C02 覆盖 queued/inspecting/probing/running/verifying/interrupted/recovering 全部占用状态，以及 completed/failed/canceled 释放。
- `decideReuse` 矩阵正确：active 执行态与 recovering/interrupted 均不会在冲突/恢复场景 `create_new`；`force` 对 interrupted 返回 `TASK_RECOVERY_PENDING/task_recovery_pending`，对 recovering 返回 `TASK_ALREADY_ACTIVE`。
- 迁移表正确：`interrupted → recovering/failed/canceled`；`recovering → running/queued/failed/canceled`；终态无迁出；C11 的 10×10 状态矩阵测试通过。
- `recover` 不释放占用；恢复失败迁移 `failed` 后 C09 验证新任务可创建；终态任务不被 recover 改动。
- 行为探针与 C09 断言一致：恢复期间 recovering + 无 lease 的状态不会被同 key/claim 的新 `create` 绕过；原 owner 持旧版本更新被拒（`LEASE_EXPIRED` 或 `LEASE_OWNED_BY_OTHER`）。

### 4.2 边界问题与风险

1. **`recover` 跳过 queued / recovering，与 04 文档字面不一致**
   - 实现：`test/fixtures/memory-task-store.mjs:387-390` 将 `queued` 或 `recovering` 直接加入 `skipped`。
   - 文档：[04 C09:85](<../05_Phase0设计冻结/04_MemoryTaskStore测试契约.md#L85>) 写明“过期 lease / 无 lease 的非终态任务→迁移 interrupted→recovering 并返回 recoverable”；[03 recover:133](<../05_Phase0设计冻结/03_TaskStore接口冻结.md#L133>) 同样未排除 queued/recovering。
   - 判断：跳过 queued（等待调度器重入队）与已 recovering（保证幂等）在语义上合理，且迁移表不允许 queued→interrupted；但文档必须明确排除并补测缺失 lease 的执行态任务。
2. **`recover` 将过期租约执行态直接写为 recovering**
   - 实现：`test/fixtures/memory-task-store.mjs:410-411` 对 inspecting/probing/running/verifying 的过期/缺失 lease 直接设置 `state='recovering'`，版本只递增一次。
   - 文档：[03 迁移表](<../05_Phase0设计冻结/03_TaskStore接口冻结.md#L150-L160>) 只有 `执行态 → interrupted → recovering` 的合法路径。可解释为“原子两步”，但记录中看不到 interrupted 中间态且版本只 +1；建议明确 recover 是否作为迁移表例外，或按两步记录。
3. **`leaseOwner` 为可选，租约所有权仅在传入时校验**
   - 实现：`test/fixtures/memory-task-store.mjs:250-274` 只在 `opts.leaseOwner !== undefined` 时校验 owner 与过期；其余更新路径不阻止对已租约任务的写入。
   - 探针：worker-1 持有效 lease 后，调用 `update(taskId,{state:'probing'},{expectedVersion})` 不传 `leaseOwner` 成功进入 `probing`。
   - 关系：这符合 [03 update:107](<../05_Phase0设计冻结/03_TaskStore接口冻结.md#L107>) “若 `opts.leaseOwner` 提供”的字面条件，但与“同一时刻最多一个有效执行者”不变量存在张力。Phase 1 TaskService 必须保证执行态更新始终传 `leaseOwner`，或收紧 TaskStore 契约并补无 `leaseOwner` 的越权测试。
4. **`reverify` 与 completed TTL 交叉（与 D1 相关）**
   - 探针：completed 任务 TTL 过期 + `reverify:true` 时，`decideReuse` 返回 `action:'create_new', reason:'reuse_expired'`；而 [TASK-LIFECYCLE §4.2](<../05_Phase0设计冻结/01_Phase0设计冻结档案.md#L400-L419>) 要求 reverify 只验证已有文件、不得下载/新建任务。
   - 若 Phase 1 将 `decideReuse` 结果直接用于下载，将违反 reverify 语义；必须明确 reverify 优先分支及 TTL 是否阻断 reverify。

## 5. TaskStore 契约测试对 C01–C14 的真实覆盖

`test/task-store-contract.mjs` 实际包含 18 个测试块（C01–C14 每类均至少 1 个），在 MemoryTaskStore 上全部通过，0 failed、0 skipped；不是仅有标题的空壳。但逐条对照 [04_MemoryTaskStore测试契约.md](<../05_Phase0设计冻结/04_MemoryTaskStore测试契约.md>)，覆盖并不完全：

| 类别 | 已覆盖内容 | 缺口/偏差 |
| --- | --- | --- |
| C01 接口形状 | 七方法存在、Promise、深拷贝、部分非法入参 | “不依赖 DSH/网络/外部存储”为隐含条件，未显式断言；低风险 |
| C02 create | 正常创建/重复 taskId/全部非终态占用（含 interrupted/recovering）/终态释放/并发同 key、claim、混合、不同 key | 并发不同 key 的 taskId 无碰撞未显式断言（目前按构造隐含）；低风险 |
| C03 get | 会话隔离、null、内部无 session 路径、深拷贝、非法参数 | 无明显缺口 |
| C04 update | CAS/字段保护/非法迁移/终态白名单/并发同 version | 终态白名单是否含 `result` 存在文档冲突（D4）；实现与测试按 03 §3.3 含 `result` |
| C05 原子 claim | 并发领取恰一成功、lease 字段完整、后续不同 owner 被拒、未领取不能跳状态 | 未测不传 `leaseOwner` 的越权更新（见 4.2 第 3 点） |
| C06 lease/心跳 | owner 续租/原租约过期后仍有效/过期拒绝/非 owner/非法 lease | 未测省略 `leaseOwner` 的路径；已由探针证明可绕过 |
| C07 list | 会话/状态/key/claim/leaseExpiredBefore 严格小于/无 lease 排除/终态排除/分页/tie/空结果/非法参数 | 无明显缺口 |
| C08 delete | 三类终态删除、非终态拒绝、version/session/不存在、用户哨兵文件不触碰 | 无明显缺口 |
| C09 recover | 空库/有效 lease 跳过/过期接管/原 owner 写入失败/interrupted 与 recovering 占用/二次 recover 幂等/并发 recover 只迁移一次/恢复成功继续占用/恢复失败 failed 后释放/终态不动/corrupt 隔离 | 缺“执行态 + 缺失 lease”直接测试；queued/recovering 跳过与 04 字面冲突；canceled 释放未在 C09 路径直接测试（C02 覆盖普通 canceled） |
| C10 cleanup | 旧终态清理/新终态保留/active 跳过/暂存目录列表/用户哨兵文件/dryRun/幂等/注入失败 errors | “completed TTL/复用关闭不影响 cleanup”未直接测试（cleanup 不接收 TTL 配置，属上层边界）；Memory 不做真实 fs 删除 |
| C11 状态机 | 10×10 全迁移矩阵、终态不可逆、并发竞争一胜者 | 无明显缺口（实际覆盖最完整的一类） |
| C12 并发组合 | 同 key/claim 并发 create、recover 后两 worker 并发 takeover、dryRun cleanup + list + get 并发 | **标题声称 heartbeat/delete，但实际没有并发 heartbeat + recover、没有并发 delete、没有非 dryRun cleanup 并发**；仅 dryRun cleanup |
| C13 错误码/不可变 | 深冻结 record/patch/query、非法参数、返回值深拷贝、错误码已注册 | `test/task-store-contract.mjs:45-52` 的 `expectReject` 未断言 `err instanceof Error`；接口要求 reject Error，普通对象 `{code,message}` 仍会通过 |
| C14 可复用 | runner 导出、factory/clock 注入、七方法最小形状、输出计数/退出码 | C09/C10 的 corrupt、暂存目录、清理失败依赖 `__injectCorrupt`/`__setTempDir`/`__failCleanup` 或 `hooks`（`test/task-store-contract.mjs:549/564/601`）；非纯七方法即可运行；未实际在第二个实现上验证 |

### 5.1 Policy 与 fixture 测试的补充缺口

- T03 URL 用例未覆盖路径点段，因此未捕获 3.2 的偏差；
- T03 复用用例未覆盖 `verify:'always'` + `computed`/空 `actual`，因此未捕获 3.3 的偏差；
- T03 未直接测试稳定快照失败与“绝不 verified”的整合路径（Phase 0 只有纯策略函数；需 Phase 1 TaskService reverify 集成测试）；
- [05 T06:15](<../05_Phase0设计冻结/05_测试类别与测试目标.md#L15>) 要求 `ETag/Last-Modified 可配置`；`test/fixtures/local-http-server.mjs:9-39` 的 ETag 是硬编码，没有 Last-Modified 选项，也没有对应自检；
- [05 T09:18](<../05_Phase0设计冻结/05_测试类别与测试目标.md#L18>) 要求设计文档一致性检查（脚本或人工清单）；当前无自动脚本，且本次审查发现的 D1–D6 未被之前的人工检查捕获。

## 6. 设计文档之间的冲突与口径不一致

| 编号 | 冲突内容 | 位置 | 影响与建议 |
| --- | --- | --- | --- |
| D1 | **reverify 与 completed TTL 顺序冲突**：§4.2 说 reverify 只校验已有文件、不下载、不新建；§5.3 第 1 步先要求 TTL 未过期；02 的 `decideReuse` 说 completed TTL 过期 → `create_new` | [TASK-LIFECYCLE §4.2](<../05_Phase0设计冻结/01_Phase0设计冻结档案.md#L400-L419>)、[§5.3:449-451](<../05_Phase0设计冻结/01_Phase0设计冻结档案.md#L449-L451>)、[02:214/221-224](<../05_Phase0设计冻结/02_Policy模块接口冻结.md#L214>) | **高优先级**。明确 reverify 是否绕过 TTL；建议 TTL 只限制快速复用，不阻止对仍存在的 completed 记录执行 reverify，且 reverify 不延长 TTL（§4.2 已声明不延长）。 |
| D2 | **recover 对“无 lease 非终态”的表述与迁移表冲突**：03/04 字面说无 lease 非终态都应 interrupted→recovering/recoverable；迁移表没有 queued→interrupted，recovering→recovering | [03:133](<../05_Phase0设计冻结/03_TaskStore接口冻结.md#L133>)、[04:85](<../05_Phase0设计冻结/04_MemoryTaskStore测试契约.md#L85>)、[03:150-160](<../05_Phase0设计冻结/03_TaskStore接口冻结.md#L150-L160>) | 明确 queued 由调度器重入队、已 recovering 跳过；同步修订 C09 文档与测试，避免实现与字面契约不一致。 |
| D3 | **预测配置命名冲突**：02 使用 `config.prediction.*` 与 `safetyMarginMs`；PREDICTION-ENGINE §6 列出 `syncMaxSeconds` / `asyncMinSeconds` / `minConfidenceForSync`（未带 `prediction.` 前缀）及 `safetyMarginSeconds` | [02:232](<../05_Phase0设计冻结/02_Policy模块接口冻结.md#L232>)、[PREDICTION-ENGINE:885-895](<../05_Phase0设计冻结/01_Phase0设计冻结档案.md#L885-L895>) | 实现只读取 `config.prediction.*`，同时接受 `safetyMarginMs` 与 `safetyMarginSeconds`（Ms 优先）；若按 PREDICTION 表直接放顶层键会被静默忽略。需统一配置 schema 与优先级。 |
| D4 | **终态白名单是否包含 `result` 不一致**：03 §3.3 允许 `artifact/verification/result`；03 §4 与 04 C04 只写 `artifact/verification` | [03:108](<../05_Phase0设计冻结/03_TaskStore接口冻结.md#L108>)、[03:161](<../05_Phase0设计冻结/03_TaskStore接口冻结.md#L161>)、[04:54](<../05_Phase0设计冻结/04_MemoryTaskStore测试契约.md#L54>) | 实现按 03 §3.3 允许 `result` 并测试通过；需统一文档（建议明确保留 `result` 观测字段，或从白名单移除并改测试）。 |
| D5 | **错误码注册表数量不一致**：02 注册块 37 个，缺 `TASK_NOT_FOUND`、`TASK_NOT_TERMINAL`；03/04/API §9 使用这两个码 | [02:12-55](<../05_Phase0设计冻结/02_Policy模块接口冻结.md#L12-L55>)、[03:124-126](<../05_Phase0设计冻结/03_TaskStore接口冻结.md#L124-L126>) | 实现已注册 39 个且正确；补全 02 文档清单。传输/调度未来错误码未注册是有意分阶段，可继续注明。 |
| D6 | **`waitBudgetMs=0` 语义冲突**：05 T04 目标写“预算 0 直接后台”；02 写 `sync` → decision wait、effectiveWaitBudgetMs=0；API 说 0 允许=不等待直接 accepted | [05:25](<../05_Phase0设计冻结/05_测试类别与测试目标.md#L25>)、[02:232](<../05_Phase0设计冻结/02_Policy模块接口冻结.md#L232>) | 实现实测：`sync` + 预算 0 → wait；auto + 正估计 + 预算 0 → background；auto + 估计 0 + 预算 0 → wait。需明确 `auto` 估计 0 和 `sync` 预算 0 的期望决策并补测试。 |

## 7. 修复建议与处理顺序

1. **P0 实现修正**：
   - 修复 `canonicalizeUrl` 保留原始 path（3.2），补 T03 点段/编码/反斜杠用例；
   - 修复 `evaluateCompletedReuse` 对 `verify:'always'` 的要求（3.3），补 `computed`/空 `actual`/不可信来源反例。
2. **P0 契约测试补强**：
   - C09 补执行态缺失 lease、canceled 释放路径；
   - C12 补真并发 heartbeat+recover、delete、非 dryRun cleanup 或调整标题/文档明确边界；
   - C13 断言 `err instanceof Error`；C14 明确 hooks 约定或提供第二实现验证；
   - C10 补 TTL/复用关闭为上层职责的说明或集成测试；T06 补 Last-Modified/可配置 ETag；T09 增加文档一致性检查脚本或清单。
3. **文档一致性修订**：先解决 D1（reverify/TTL）与 D2（recover/queued/recovering），再处理 D3–D6；同步 02/03/04/05/PREDICTION-ENGINE 与交付副本；不要只改代码不改契约。
4. **租约所有权明确**：决定 `leaseOwner` 是否在 TaskStore 层强制，或明确由 TaskService 始终传入；Phase 1 增加无 `leaseOwner` 越权测试。

## 8. 本轮审查声明

- 本轮只读审查，未修改任何源码、测试、设计文档、提交或 GitHub 内容。
- 现有测试通过不改变上述结论：需要通过新增边界测试证明修复，再谈 Phase 0 最终确认与 Phase 1 准入。
