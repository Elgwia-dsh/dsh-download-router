# Phase 0 设计冻结档案（四份完整设计文档合并本）

> 版本：D1–D6 修订版（2026-12-24；含 interrupted 占用、reverify changeTime 边界、trustPolicy 内部可信边界）  
> 状态：**已冻结并完成 D1–D6 修订（2026-12-24）；Phase 0 已按本稿实现纯策略/接口/测试；生产 TaskService/FileTaskStore/Worker 尚未实现，未进入 Phase 1**。  
> 档案包含：文档一 ARCHITECTURE、文档二 TASK-LIFECYCLE、文档三 API-CONTRACT、文档四 PREDICTION-ENGINE。  
> 已纳入 D1–D8、R1–R8 及全部补充规则与最终冻结规则。  
> 配套文档（同目录）：`00_冻结说明与规则对照.md`、`02_Policy模块接口冻结.md`、`03_TaskStore接口冻结.md`、`04_MemoryTaskStore测试契约.md`、`05_测试类别与测试目标.md`、`06_Phase0文件清单.md`。

---
# 文档一：ARCHITECTURE
# ARCHITECTURE — dsh-download-router / multiroute-dl 架构设计（Phase 0 修订稿）

> 版本：Phase 0 设计修订稿（2026-12-24）  
> 状态：**已冻结并完成 D1–D6 修订（2026-12-24）；Phase 0 已按本稿实现纯策略/接口/测试；生产 TaskService/FileTaskStore/Worker 尚未实现**。  
> 口径：本文与 `TASK-LIFECYCLE.md`、`API-CONTRACT.md`、`PREDICTION-ENGINE.md` 配套；已纳入 R1–R8 决策与舰长第 1–8 条补充规则。

## 1. 目标与边界

1. **Host-agnostic 方向（D1）**：项目未来脱离 DSH，成为任何 AI Agent / MCP Host / 自动化系统可复用的下载工具。不再区分“DSH 版 / 普适版”两套实现；DSH 只是当前的一个适配器。核心层不得出现 DSH 类型/服务名/MCP 协议语义。
2. **仓库归属（已确认）**：
   - 内核/核心仓库 `download-router`（npm 包 `multiroute-dl`）：未来 host-agnostic 核心（传输执行、来源适配、调度、任务模型/存储接口、公共 API/CLI）、四份设计文档 `docs/`。
   - DSH 适配仓库 `dsh-download-router`（npm 包 `dsh-multiroute-dl`）：只保留 DSH 适配层（工具注册、sandboxPolicy 权限接入、webServer 端点、client 面板）与 `market/index.json` 市场索引。
   - 本阶段**不新建包、不移动现有文件、不改包名/发布结构/市场索引注册方式**。新增模块先放在核心仓库 `lib/policy/`、`lib/task/`，不提前拆包；未来需要独立发布时再迁移。
3. **职责边界**：

| 层 | 职责 | 不负责 |
| --- | --- | --- |
| AI Agent / Host 适配层（DSH 插件、未来 MCP/CLI 适配器） | 接收调用、传递会话/调用者身份、权限上限来源、等待预算、结果呈现/面板 | 选线路、算速、重试、校验、文件冲突决策 |
| TaskService（Phase 1 实现） | 统一入口、参数校验/规范化、幂等/冲突/校验策略编排、任务生命周期、等待/后台等待编排、取消/状态/结果、会话隔离 | 传输实现、线路测速、哈希计算实现细节 |
| TaskStore（接口；Phase 0 定义） | 任务记录持久化、CAS 状态变更、原子领取/lease、幂等键与目标声明唯一性、恢复/清理 | 网络/下载、调度、用户文件删除 |
| Worker / 执行器（Phase 1 实现；D3 同宿主） | 持 lease 驱动任务，调用内核执行、进度/事件、取消、校验/发布前收尾 | 跨宿主常驻；决定业务目标 |
| 内核 multiroute-dl | 来源识别/适配、线路探测/调度（legacy 默认，smart Phase 2 可选）、传输栈、下载续传/重试、校验、原子发布原语 | 宿主/MCP 语义；AI 选线路 |

4. **进程模型（D3）**：后台 Worker 仅允许同一宿主生命周期内运行，不允许 detached 独立进程跨 DSH 宿主重启继续下载。工具调用返回 accepted 后任务可在宿主仍存活期间继续；宿主退出/插件 dispose 时 Worker 终止并持久化中断状态；下次宿主启动由恢复流程扫描接管（可安全续传则继续，否则明确失败/重来）。不设计跨宿主守护进程/跨宿主锁。

## 2. 目标架构与调用流程

```mermaid
flowchart TB
  subgraph Host[AI Agent / Host 适配层]
    DSH[DSH 插件：tools / panel / sandboxPolicy]
    FUT[未来 MCP / CLI / SDK 适配器]
  end
  subgraph Core[核心：download-router (multiroute-dl)]
    API[统一任务入口 API / CLI]
    TS[TaskService（Phase 1）]
    POL[policy 纯函数（Phase 0）]
    STORE[(TaskStore 接口；Phase 1 FileTaskStore)]
    W[同宿主 Worker（Phase 1）]
    K[内核：router / transport / scheduler / adapters]
  end
  DSH --> API
  FUT --> API
  API --> TS
  TS --> POL
  TS --> STORE
  TS --> W
  W --> STORE
  W --> K
  K --> FS[(允许写入根/暂存/最终文件)]
  STORE --> DATA[(dataDir 任务记录/事件/基线)]
```

**请求流程（目标；Phase 0 不实现运行代码）**：
1. 适配层收集请求与会话/权限上限/等待预算；
2. 参数校验与规范化（URL、dest、冲突参数、校验、超时）；
3. TaskStore 单写者/事务语义下幂等复用检查（active/completed/failed/canceled）、参数兼容性比较、冲突策略（fail/rename/overwrite）与目标声明；必要时创建任务并持久化 `queued`；
4. Worker 领取任务（CAS + lease）→ inspecting（来源/产物类型/资源探测）→ probing → running（所有传输只写任务暂存路径）→ verifying（按策略校验/大小检查）→ 发布（原子、按冲突策略）→ completed；
5. 同步等待者只等待任务状态（`waitBudgetMs` 内），到期返回 accepted + 同一 `task_id`，不重启下载；后台任务由 Worker 继续到终态；结果可后续查询。

## 3. 模块划分（核心仓库）

```text
lib/
  policy/
    conflict.js      # 产物类型/冲突参数归一、文件vs目录策略校验、rename候选、冲突错误（纯函数）
    checksum.js      # 算法注册(SHA-256/MD5)、输入严格校验、校验计划/信任等级、摘要比较、结果格式化（纯函数）
    idempotency.js   # URL/dest规范化、参数指纹/兼容矩阵、复用决策、completed复用评估（纯函数）
    timeouts.js      # 任务执行超时 vs 调用等待预算的规范化/分离（纯函数）
    errors.js        # 错误码常量与元数据（纯函数/常量）
  task/
    task-store.js    # TaskStore 七方法接口定义 + JSDoc typedef + 形状断言（Phase 0 无生产实现）
  router.js / transport.js / routes.js / special.js / guard.js / permission.js / ...
  # Phase 0 不修改这些生产执行文件
```

- **Phase 0 只实现** `lib/policy/*` 纯函数 + `lib/task/task-store.js` 接口定义 + 契约测试（测试专用 MemoryTaskStore）与本地 fixture；**不实现 TaskService/Worker/FileTaskStore/EWMA/新 MCP 工具/生产执行链路改造**。
- 依赖方向：适配器 → 核心公共 API → TaskService → policy/TaskStore/Worker → 内核传输；内核不反向依赖 DSH/TaskService 业务类型。

## 4. 数据与文件布局（目标）

```text
<dataDir>/
  tasks/<task_id>/
    state.json          # TaskRecord（原子替换；唯一权威状态）
    events.jsonl        # 追加式审计事件（脱敏，本地，不默认进模型上下文）
    progress.json       # 节流进度快照（可选）
    request.json        # 原始规范化请求 + 权限/策略快照（可选）
    lease.lock          # 或由 state.owner 表示；见 TaskStore 接口
  baselines/            # baseline.<mode>.json 兼容读取
  stats/                # Phase 2 路由统计（Phase 0/1 不实现）
  locks/                # store/recovery/baseline-refresh 锁（Phase 1）
<destParent>/.dsh-dl-staging/<task_id>/   # 任务专属暂存（与目标同卷、允许根内）
  单文件：暂存文件；目录/多文件：暂存目录
最终目标（用户可见）：由 conflict 策略确定并写入 TaskRecord，不放在 dataDir 清理范围内
```

- **注意**：`dataDir` 可能与目标目录不同卷；暂存目录必须建在目标父目录下（同卷、允许根内），以确保最终发布可用 rename/link 原子完成；Phase 1 实现时验证权限与磁盘空间。Phase 0 只写设计。
- 数据目录、临时目录、暂存目录都必须位于宿主最终允许写入根内（或位于宿主会话私有受控目录并经权限判定）；只读会话不得写。
- `cleanup` **绝不删除用户下载的最终文件**，只清理过期任务记录/事件与任务暂存目录。

## 5. 策略纯函数边界（Phase 0 范围）

| 模块 | 负责 | 不负责 |
| --- | --- | --- |
| conflict.js | 冲突参数归一与矛盾检测、产物类型分类（按实际输出集合，不看工具名）、文件/目录策略合法性、rename 候选名生成、目标冲突错误结构 | 真正读写文件系统、原子发布、目标声明持久化 |
| checksum.js | 算法注册（SHA-256/SHA-512 未来预留，首批仅 SHA-256、MD5）、算法/长度/hex 严格校验、校验计划（是否必须校验、可信预期来源/信任等级）、摘要比较与结果结构、MD5 弱算法标注 | 文件读取/流式哈希实现（Phase 1）、上游元数据抓取（适配器/Phase 2） |
| idempotency.js | URL/路径规范化规则（纯词法部分；symlink realpath 由 Phase 1 注入）、幂等键、参数指纹与 active/completed 兼容矩阵、reuse 决策、completed 复用评估（身份/校验/TTL/force/reverify 输入） | 文件 stat/identity 获取、哈希计算、目标声明、存储锁 |
| timeouts.js | `timeoutMs`（任务执行超时）与 `waitBudgetMs`（调用等待预算）规范化与分离、自动等待策略的纯决策入参 | 计时器、取消真实执行、预测器实现 |
| errors.js | 错误码/分类/retryable/建议映射常量 | 错误抛出/记录实现 |

> 纯函数必须零 I/O、零网络、零真实时钟/随机依赖；存在性、文件身份、时钟、平台 path 行为通过入参/回调注入。详细函数/测试清单见 Phase 0 计划文档（本文件不重复逐条签名）。

## 6. 双状态分离：artifact 身份观测 vs verification 完整性校验

两者是独立事实，不得互相替代、不得用一个 `valid` 概括：

```json
{
  "artifact": {
    "presence": "regular_file | missing | not_regular | symlink | unknown",
    "path": "<finalPath>",
    "identity": {
      "size": 123,
      "mtimeMs": 1700000000000,
      "fileId": "dev:ino 或平台可靠文件标识或缺失",
      "reliable": true,
      "fileIdAvailable": true,
      "changeTimeMs": 1700000000000,
      "changeTimeAvailable": true,
      "changeTimeSource": "ctimeMs | platform-change-time | unavailable",
      "handleMatchesPath": true,
      "source": "posix:dev+ino | win-fileid | unavailable"
    },
    "identityCheck": "match | mismatch | unavailable | not_checked",
    "identityReason": "ok | missing | not_regular | symlink | size_mismatch | mtime_mismatch | fileId_mismatch | fileId_unavailable | ctime_mismatch | change_time_unavailable | path_handle_mismatch | error",
    "checkedAt": "ISO8601"
  },
  "verification": {
    "status": "not_requested | computed | verified | mismatch | size_only | unverified",
    "algo": "sha256 | md5 | null",
    "expected": "hex | null",
    "actual": "hex | null",
    "expectedSource": "request | upstream_official | upstream_unverified | null",
    "trustLevel": "request | upstream_official | upstream_unverified | none",
    "weakAlgo": false,
    "verifiedAt": "ISO8601 | null"
  }
}
```

- `artifact.identityCheck` 仅回答“当前文件是否仍是原任务完成时那个文件的快速身份判断”；通过≠内容完整，不得称为 `valid`；不能替代 SHA-256。
- `verification` 仅回答“是否与可信预期哈希比对通过”；只有 `verification.status="verified"` 且 `expectedSource/trustLevel` 为可信（用户请求或官方可信上游）时才可 `verified:true`。
- `size_only` 仅表示传输字节数一致；永远不算密码学校验通过。
- 历史 `state:"completed"` 仅记录任务执行生命周期；当前文件缺失/被改时，`artifact.presence/identityCheck` 或 `verification` 如实反映当前观测，复用与查询不得被旧 `completed` 误导。
- `reverify:true` 必须在校验前后各检查文件身份（同只读句柄 fstat + 路径 lstat；size/mtimeMs/fileId/`changeTimeMs` 全部可靠且前后一致，另记录平台可靠支持的变更时间如 ctime；同一句柄身份需与路径 lstat 身份一致）。校验期间任一变化返回 `ARTIFACT_CHANGED_DURING_VERIFICATION` 且绝不 `verified:true`；无法可靠确认未变化（含 fileId/changeTime 不可得、句柄与路径不一致）必须 fail closed（`unverified` + `ARTIFACT_IDENTITY_UNAVAILABLE`/相应错误），绝不声称 verified。该检查是 Phase 1 实现要求；Phase 0 不实现文件锁或真实文件校验链路。
- `upstream_official` 的官方信任白名单只能来自可信配置（trustPolicy）：**仅由核心从可信本地配置或代码内置受信默认值加载；不是外部请求参数，不是适配器可以自行提供/覆盖的配置**；下载请求、远端响应/元数据、适配器/下载来源不能自行声明或覆盖官方身份/信任等级；适配器只提供 provenance 事实，由核心 policy 纯函数对照内部可信 trustPolicy 判定；测试覆盖拒绝请求/适配器自证或提供 trustPolicy。

## 7. TaskStore 接口设计（七方法，Phase 0 只定义接口与契约测试）

### 7.1 设计原则

- 接口固定为 D2 的七个方法：`create / get / update / list / delete / recover / cleanup`；不增加/删减方法。并发能力通过各方法的原子语义实现（如需内部辅助方法属实现细节，不进入公共接口）。
- TaskStore 是**唯一权威状态边界**：TaskService/Worker 读取到的 TaskRecord 为副本；所有变更通过 CAS `update` 或原子 `create`；`state.json` 写入采用“临时文件 + rename”原子替换（Phase 1 FileTaskStore 细节）。
- **TaskStore 的原子性/唯一性/CAS/租约语义是生产实现的强制性契约**（所有生产驱动都必须满足，不是 best-effort）：`create` 对非终态幂等键与 destinationClaim 原子唯一、`update` 的 CAS/原子领取/lease owner 唯一、状态迁移合法、`recover` 幂等不双接管、`cleanup` 不删用户文件。
- **Phase 0 的 MemoryTaskStore 仅测试夹具**：用于验证契约测试套件与纯语义（注入时钟、单进程内存），不能证明持久化/并发/崩溃恢复；**Phase 1 生产 FileTaskStore** 必须通过同一套契约测试（不改断言），并另外通过**真实并发、跨进程、崩溃恢复**等存储专项测试（见 7.6）；没有这些真实测试不得宣称生产实现满足契约。Phase 0 不交付生产 TaskStore 实现。

### 7.2 TaskRecord 关键字段（契约）

| 字段 | 说明 |
| --- | --- |
| `taskId` | 全局唯一稳定 id（TaskService 用 `crypto.randomUUID()` 生成；跨重启不变；store 拒绝重复） |
| `sessionId` | 宿主/调用方会话身份；会话隔离过滤 |
| `state` | 生命周期枚举（见 TASK-LIFECYCLE；全小写固定枚举） |
| `version` | 单调递增整数；每次成功 update +1；CAS 依据 |
| `createdAt` / `updatedAt` / `completedAt` | ISO 时间；store 在注入时钟/实现中维护 |
| `idempotencyKey` | `(sessionId, urlCanonical, destCanonical)` 的稳定键（由 policy 纯函数生成；可为 null 仅内部测试） |
| `destinationClaim` | 最终目标规范化路径（用于活跃任务唯一占位）；无目标产物时为 null |
| `request` / `params` | 规范化请求与内容/执行参数指纹/策略快照（含 timeoutMs/onConflict/checksum/mirrors/special/refreshBaseline/verify） |
| `progress` / `prediction` / `attempts` | 运行观测（不参与 CAS 关键契约以外） |
| `verification` / `artifact` | 分离的校验与身份观测（结构见第 6 节） |
| `owner` / `lease` | Worker 归属：`{workerId, pid, host, leaseUntil, heartbeatAt}`；或 null |
| `result` | 终态结果摘要（path/size/verified 等，与 API-CONTRACT 一致；不含用户文件本体） |
| `error` | `{code, message?, retryable?}` |

### 7.3 七方法签名与语义

```ts
create(record, opts?) → Promise<TaskRecord>

// 原子性（对并发调用可见）：一次原子操作内校验并写入；
// 1) taskId 必须唯一，否则 DUPLICATE_TASK_ID；
// 2) 若 record.idempotencyKey != null：不允许存在另一个**非终态**任务拥有相同 idempotencyKey，否则 DUPLICATE_ACTIVE_KEY；非终态包含 queued/inspecting/probing/running/verifying/recovering/interrupted（interrupted 非 active 执行态但仍是 non-terminal，继续占用）；
// 3) 若 record.destinationClaim != null：不允许存在另一个**非终态**任务拥有相同 destinationClaim（按存储规范化键比较；包含 interrupted/recovering），否则 DESTINATION_CLAIM_CONFLICT；
//    已完成/失败/取消（终态）的旧任务不阻止新任务；只有进入终态才原子释放 key/claim 占用；
// 4) 落盘成功后才返回；初始 version=0；返回副本。
get(taskId, opts?) → Promise<TaskRecord | null>
// opts: { sessionId? }；提供 sessionId 时跨会话记录按不存在返回 null（不泄露存在性）；
// 返回深拷贝，外部修改不影响 store。
update(taskId, patch, opts) → Promise<TaskRecord>
// opts: { expectedVersion: number, sessionId?, expectedStates?: string[], leaseOwner?: string, leaseTimeoutMs?: number }
// —— CAS 原子领取/更新语义（必须由 store 原子实现，不得读-改-写分离）：
//   a) 期望版本必须等于当前 version，否则 STALE_VERSION；
//   b) 若提供 expectedStates，当前 state 必须在其中，否则 STATE_CONFLICT；
//   c) state 迁移必须符合状态机合法迁移表，否则 ILLEGAL_TRANSITION；终态不可迁移；
//   d) patch 不得修改 taskId/sessionId/createdAt；version 自动 +1、updatedAt 更新；
//   e) 原子领取：Worker 以 patch {state:"inspecting", owner/lease{workerId,pid,host,leaseUntil,heartbeatAt}}、
//      expectedStates:["queued"]、expectedVersion 调用；并发多个 Worker 只能一个成功，失败者得 STALE_VERSION 或 STATE_CONFLICT；
//   f) 租约续期：patch 更新 lease/heartbeatAt；若 leaseOwner 提供，必须等于当前 owner（否则 LEASE_OWNED_BY_OTHER）；
//      租约过期判定/接管由 recover 或受控 update 在 store 原子操作内完成，不允许两个有效 owner；
//   g) 提供 leaseOwner 时只有当前 owner 可更新运行中任务（除 recover 专用的受控接管路径）；
//   h) 版本检查/状态检查/写入必须原子，保证并发 update 仅一个成功；
//   i) 终态（completed/failed/canceled）仅允许 artifact/verification/result 白名单字段更新（D4 统一）；state/params/lease/progress/error 等不可变。
list(query?) → Promise<{ items: TaskRecord[], nextCursor?: string }>
// query: { sessionId?, states?, idempotencyKey?, destinationClaim?, leaseExpiredBefore?, limit?, cursor? }
// 默认调用必须带 sessionId（跨会话只允许显式授权的内部管理/测试路径）；按 (createdAt, taskId) 稳定排序分页。
delete(taskId, opts?) → Promise<void>
// opts: { sessionId?, expectedVersion? }；仅允许终态任务（非终态 → TASK_NOT_TERMINAL）；版本不符 → STALE_VERSION；
// 只删任务记录/元数据，不删除用户最终文件；不删除仍被活跃任务占用的暂存目录（由 cleanup 负责）。
recover(opts) → Promise<{ interrupted: string[], recoverable: string[], skipped: string[], corrupt: string[] }>
// opts: { now: number, leaseTimeoutMs: number, workerId? }
// 扫描非终态任务：queued（等待调度器重入队）与 recovering（已在恢复中）跳过（skipped）；有效未过期 lease → skipped（不抢占）；
// 执行态（inspecting/probing/running/verifying）lease 过期/缺失 owner 或 interrupted 无有效 lease → 单个原子受控恢复操作转为 recovering（语义等价于 interrupted→recovering；普通 update 不跳过 interrupted）；
// 本次迁移任务同时列入 interrupted 与 recoverable；CAS 保证并发/多次 recover 只迁移一次、幂等；损坏记录进入 corrupt 并隔离，不得静默当成功/完成；
// recover 不释放 interrupted/recovering 的 idempotencyKey/destinationClaim；仅任务进入终态（failed/canceled/completed）才原子释放占用；
// 恢复中/中断任务的新请求不得绕过旧任务创建第二个任务。
cleanup(opts) → Promise<{ removedTasks: string[], removedTempDirs: string[], skippedActive: string[], errors: Array<{taskId?, path?, message}> }>
// opts: { now: number, retentionDays?: number, dryRun?: boolean }
// 只清理超过保留期的终态任务记录与任务暂存目录；活跃任务不清理；**绝不删除用户最终下载文件**；
// dryRun 只报告不修改；幂等。completed 复用 TTL（默认 30 天）只影响快速复用资格，不阻断 reverify，不触发删除用户文件。
```

- `create`/`update` 的原子唯一性/ CAS 是接口契约的一部分，**任何实现（内存/文件/SQLite）都必须满足**；纯函数与契约测试在 Phase 0 验证这些语义，FileTaskStore 在 Phase 1 验证持久化实现满足同一契约。
- `recover` 委托状态机迁移：`queued` 与 `recovering` 跳过；执行态过期/缺失 lease 或 interrupted 无有效 lease 的任务在受控原子恢复操作中转入 `recovering`（语义等价于 interrupted→recovering；普通 update 仍遵守迁移表）；本次迁移任务同时列入 `interrupted` 与 `recoverable`；是否续传由 Worker 在 recovering 阶段检查资源身份/暂存文件决定（见 TASK-LIFECYCLE）。**interrupted/recovering 继续占用 `idempotencyKey` 与 `destinationClaim`**；只有最终进入终态才释放占用（成功 completed 或恢复失败 failed/取消 canceled）。新请求遇到 interrupted（尚未恢复）或 recovering 时不得创建第二任务/第二执行器；恢复失败进入 failed 后才允许创建新任务（受 `onConflict` 约束）。
- 错误码：`DUPLICATE_TASK_ID`、`DUPLICATE_ACTIVE_KEY`、`DESTINATION_CLAIM_CONFLICT`、`STALE_VERSION`、`STATE_CONFLICT`、`ILLEGAL_TRANSITION`、`LEASE_OWNED_BY_OTHER`、`TASK_NOT_TERMINAL`、`TASK_ALREADY_ACTIVE`、`TASK_RECOVERY_PENDING`、`STORE_CORRUPT`、`STORE_IO_ERROR` 等（API-CONTRACT 统一表）。

### 7.4 状态机（存储在 TaskStore 中强制执行合法迁移）

`queued → inspecting → probing → running → verifying → completed`；任意非终态 → `failed / canceled / interrupted`；`interrupted → recovering → running（续传）| queued（安全重来）| failed / canceled`；终态（`completed/failed/canceled`）不可再迁移（新尝试/强制重下创建新任务或由明确 API 处理）；终态仅允许 `artifact`/`verification`/`result` 白名单字段更新。受控 `recover` 对执行态过期/缺失 lease 的接管等价于原子 `执行态→interrupted→recovering`（最终 `recovering`；`queued`/`recovering` 跳过），普通 `update` 不得跳过 `interrupted`。`publishing` 是 verifying 内的终末子步骤，不新增持久状态。详见 `TASK-LIFECYCLE.md`。

### 7.5 存储与并发边界

- **FileTaskStore（Phase 1，默认实现）**：仅 Node>=18 内置模块；`state.json` 写入采用临时文件 + rename（同目录、同卷）；`create`/`update` 在 store 内单写者队列串行执行以保证原子性；跨进程共享 dataDir 需 `locks/store.lock` 独占锁/心跳（同机）；不满足则 fail closed `STORE_BUSY`。仅同宿主/同机承诺；多机共享不在范围。
- **SQLite（可选，后续）**：配置切换；事务 + 唯一约束/部分唯一索引实现同一七方法契约；需 Node 版本满足（D6 允许提升，但默认实现仍保 Node>=18）。Phase 0 不实现。
- **TaskStore 与 TaskService 关系**：TaskService 是唯一业务调用者；TaskService 可直接持有 store 队列语义，但接口层也必须原子（以便未来 SQLite/多进程）。

### 7.6 Phase 0 契约验证 vs Phase 1 生产 FileTaskStore 验证（规则 8）

| 维度 | Phase 0：MemoryTaskStore（测试夹具） | Phase 1：FileTaskStore（生产实现） |
| --- | --- | --- |
| 目的 | 验证七方法契约测试套件与纯语义正确（CAS、唯一键、claim、lease 逻辑、状态合法性、幂等/恢复决策的 store 语义） | 交付生产持久化实现，满足同一契约并保证真实持久化/并发/崩溃恢复 |
| 范围 | 内存 Map、单进程、注入时钟；仅 `test/fixtures/` | dataDir 文件布局、原子临时+rename、fsync/替换、单写者队列、跨进程锁 |
| 必须通过 | `test/task-store-contract.mjs`（14 类契约，见 Phase 0 计划） | **同一套契约测试不改断言** + 存储专项测试 |
| 专项测试/验证 | 无（不代表持久化） | **必须真实执行**：真实并发（多 Worker/多线程/并发请求）下 create 唯一/update CAS 单赢家/claim 单赢家；**跨进程**（多个真实 OS 进程共享同一 dataDir）的独占锁 `STORE_BUSY`、唯一性、lease 心跳/过期接管；**崩溃恢复**（强杀进程/断电式半写 state.json/损坏隔离/孤儿暂存清理/发布后终态前崩溃补齐/重启重入队）；磁盘满/权限拒绝；Windows rename/覆盖/锁行为；不得用 MemoryTaskStore 或单进程测试替代 |
| 不承诺 | 持久化、崩溃安全、多进程并发、性能 | 跨宿主常驻（D3）；多机分布式锁 |

> 若把 MemoryTaskStore 的测试通过当作生产持久化验证属于误用；Phase 0 文档与测试必须显式标注它为测试夹具。生产驱动的原子性约束是必须满足的契约，Phase 1 必须用真实并发、跨进程、崩溃恢复测试验证。

## 8. 版本与兼容

- 插件与内核独立 semver；插件 `engines.dsh` 与内核 `engines.node`（默认 Node>=18，D6 允许未来按需提升）；保留 `market/index.json` 市场索引在插件仓库。
- 对外接口采用“只增不改 + 显式弃用周期”；CLI 旧 `--status/--baseline/--probe/--timeout/--dest/--sha256` 语义保留；新增 `contractVersion` / capability 查询在后续阶段实现并在 API-CONTRACT 冻结。
- 默认安全行为：`onConflict` 默认 `fail`、校验默认 `on-demand`、调度默认 `legacy`（Phase 2 smart 可选）；不提供全局 `compat.legacyDefaults`；显式旧参数（`overwrite:true` 单文件、`verify:"always"` 等）保留。
- 文档/接口在 Phase 0 冻结，但**内部存储技术（FileTaskStore 细节/SQLite）不提前冻结**；只冻结 `TaskStore` 七方法契约与外部行为。

## 9. Phase 0 范围（再次声明）

- 交付：四份设计文档、五 个 policy 纯函数模块（`conflict/checksum/idempotency/timeouts/errors`）、`lib/task/task-store.js` 接口定义（JSDoc/常量/形状断言，无生产实现）、纯函数单测、可执行的 TaskStore 契约测试（MemoryTaskStore 夹具）、本地 fixture 测试环境、修正测试基础设施（缺内核明确失败、移除不必要 skip）。Phase 0 的生产运行文件（`router.js`/`transport.js`/`special.js`/`guard.js`/`dsh/index.js`/`client/client.js`）不改。
- 不做：TaskService/Worker/FileTaskStore/SQLite 生产实现、真实下载链路改造、EWMA/调度/熔断、新 MCP 工具、任何 Phase 1+ 业务功能。

---

---

# 文档二：TASK-LIFECYCLE

# TASK-LIFECYCLE — 任务生命周期、幂等、冲突与恢复设计（Phase 0 修订稿）

> 版本：Phase 0 设计修订稿（2026-12-24）  
> 状态：**已冻结并完成 D1–D6 修订（2026-12-24）；Phase 0 已按本稿实现纯策略/接口/测试；生产 TaskService/FileTaskStore/Worker 尚未实现**。  
> 配套：`ARCHITECTURE.md` / `API-CONTRACT.md` / `PREDICTION-ENGINE.md`。本文已纳入 R1–R8 及舰长第 1–8 条补充规则。

## 1. 术语与不变量

- **任务（Task）**：一次下载语义的持久化执行实体，具有唯一稳定 `taskId`。任务生命周期（`state`）与当前文件的观测（`artifact` 身份观测 / `verification` 完整性校验）是**三个独立维度**，互不覆盖：
  - `state`：执行进度（queued…completed/failed/canceled/interrupted/recovering）；
  - `artifact`：当前文件存在性/快速身份检查（`identityCheck: match|mismatch|unavailable|not_checked`；`presence: regular_file|missing|not_regular|symlink|unknown`），不使用 `valid`，不代表完整性；
  - `verification`：是否对可信预期哈希比对通过（`status: not_requested|computed|verified|mismatch|size_only|unverified`），仅 `verified` 时表示密码学校验通过。
- **不变量**：
  1. 同一时刻一个任务最多一个有效执行者（有效 lease 的 owner）；
  2. 非终态任务中，`(sessionId, urlCanonical, destCanonical)` 的 `idempotencyKey` 唯一，且非终态 `destinationClaim` 唯一（由 TaskStore 原子保证）；**非终态包含 interrupted 与 recovering**；只有进入终态（completed/failed/canceled）才释放占用；
  3. 终态不可迁移；重试/强制重下是新任务（保留 `parentTaskId` 可选）或由明确 API 表达；
  4. 用户已有最终文件绝不被静默覆盖、追加、删除；失败/取消只清理任务暂存，不触碰用户目标；
  5. 同步/异步只是同一任务的两种等待方式，不是两个任务/执行器/临时文件；
  6. `state:"completed"` 不代表当前文件仍存在或被改——当前观测写入 `artifact`/`verification`，复用必须重新检查。

## 2. 状态机

| 状态 | 含义 | 允许迁移（目标） |
| --- | --- | --- |
| `queued` | 已受理持久化，等待 Worker | `inspecting`、`canceled`、`failed`（如目标/资源限制前置失败） |
| `inspecting` | 来源识别、产物类型与资源探测（大小/Range/ETag/冲突策略校验） | `probing`、`failed`、`canceled` |
| `probing` | 线路评估/（如需）基准刷新 | `running`、`failed`、`canceled` |
| `running` | 正在下载（所有栈写任务暂存） | `verifying`、`failed`、`canceled`、`interrupted` |
| `verifying` | 大小一致性/按策略校验，随后执行冲突发布（内部子步骤 `publishing`，不新增持久状态） | `completed`、`failed`、`canceled`、`interrupted` |
| `completed` | 执行终态：下载+校验策略+发布完成 | 无（终态不可迁移；`artifact`/`verification` 当前观测可更新） |
| `failed` | 执行失败终态 | 无（重新下载=新任务） |
| `canceled` | 取消终态 | 无 |
| `interrupted` | 意外中断（租约失效/宿主消失/重启后发现） | `recovering`、`failed`、`canceled` |
| `recovering` | 恢复检查中（持锁/租约） | `running`（安全续传）、`queued`（安全重头）、`failed`、`canceled` |

- **状态分类（全案统一）**：`active` 执行/恢复态 = `queued / inspecting / probing / running / verifying / recovering`；`interrupted` **不是 active 执行态，但仍是 `non-terminal`**；`non-terminal` = active ∪ `interrupted`（即所有非终态，除 completed/failed/canceled 外）；`terminal` = completed/failed/canceled。`isActiveState(interrupted)=false`、`isNonTerminalState(interrupted)=true`；占用/唯一性判定一律用 `non-terminal`（`isNonTerminalState`），不要用 `isActiveState` 判断是否占用。
- 非法迁移由 TaskStore `update` 拒绝（`ILLEGAL_TRANSITION`）；并发 `update` 由 `expectedVersion` 保证仅一个成功。
- 发布结果：
  - `completed` 仅在发布成功且校验策略通过（或明确无需校验/仅 computed）时写；`verification.status="mismatch"`/`SIZE_MISMATCH` 时不得 completed，必须 `failed`；
  - 发布冲突（外部抢占/目标出现）按冲突策略处理，`fail` 时 `failed`（`DESTINATION_EXISTS`/`DESTINATION_CREATED_CONCURRENTLY`），不删除用户文件。
- 取消：设置取消标志/调用 `cancel` → Worker 在检查点协作取消并终止传输子进程树 → `canceled`；若租约过期，恢复器/取消请求可在确认无有效 lease 后接管并终止进程树。取消不删除用户最终文件。

## 3. 幂等键与参数兼容矩阵（R2）

### 3.1 幂等键

```text
idempotencyKey = (sessionId, urlCanonical, destCanonical)
```

- `sessionId`：宿主/调用方会话身份；工具侧取会话 id；HTTP/面板隔离所需会话识别是 R7 前置待验证项（见第 9 节）。核心接口的调用方身份由适配器传入，核心不依赖 DSH 类型。
- `urlCanonical`：**只做不改变语义的最小规范化**：
  - 协议/主机大小写归一、默认端口归一、移除 fragment（fragment 不发送到服务器）；
  - **完整保留 path 原样（大小写/编码/尾斜杠）与查询串的原始顺序、重复键、编码、签名/过期/token 等参数**；
  - 不排序查询参数、不删除“跟踪参数”、不解码/重编码签名相关串、不规范化重复斜杠/路径点段；不修改 userinfo；
  - 非法 URL 拒绝 `INVALID_URL`；签名 URL 换序视为不同 key。
- `destCanonical`：
  - 请求 `dest` 缺省时按有效 `destDir` + URL 文件名推导；
  - Phase 0 纯函数只做词法规范化（可注入 platform/path 实现）；**Phase 1 在调用前必须完成真实路径解析**：从最深存在祖先做 `realpath`（解析符号链接/junction/重解析点），拼接不存在尾段，再按平台规范化（Windows 路径分隔符/盘符/UNC/长路径前缀/大小写不敏感；POSIX 大小写敏感；不假设 macOS 一定不区分）；
  - 存在符号链接/无法解析祖先/权限错误 → fail closed（`DESTINATION_DENIED`），不得用未解析路径做幂等键/目标声明；
  - 最终组件本身是符号链接/非普通文件时，按冲突/目标策略拒绝，绝不能跟随符号链接写入；
  - 键比较使用解析后的规范形式；展示字段保留 requestedDest。

### 3.2 参数规范化与矩阵

规范化在比较前完成：`special` null/空串归一 null；`checksum` 统一 `{algo: 小写, value: 小写 hex}`（`sha256` 别名先校验一致性）；`mirrors` 取请求显式值否则配置默认（有效布尔值）；`refreshBaseline` 布尔；`verify` 有效 `on-demand|always`；`timeoutMs` 有效正整数；`onConflict` 按第 3.3 节解析后的策略+来源。

| 字段 | 规范化 | 进 active 复用比较 | 进 completed 复用比较 | 运行中/重复请求 |
| --- | --- | --- | --- | --- |
| `sessionId` | 精确匹配 | 是（键） | 是（键） | 不可跨会话复用/查询 |
| `urlCanonical` | 第 3.1 节 | 是（键） | 是（键） | 不可变 |
| `destCanonical` | 第 3.1 节 | 是（键） | 是（键） | 不可变 |
| `special` | null/空串→null | 是 | 是 | 不一致→冲突/不复用 |
| `checksum`（含 `sha256` 别名） | algo+lowercase hex 严格校验 | 是 | 是；且需与已存 `verification` 兼容（见第 5 节） | 不一致→active `TASK_PARAMETER_CONFLICT`；completed 不复用 |
| `mirrors` | 生效布尔值 | 是 | 是 | 不一致→冲突/不复用 |
| `refreshBaseline` | 布尔 | 是 | 是；新请求 true 时不得复用 completed（见第 8 节） | 不一致→active 冲突；不得修改原任务 |
| `verify` | `on-demand|always` | 是 | 是；新请求的校验要求必须被已完成校验结果满足，不能忽略 | 不一致→冲突/不复用 |
| `timeoutMs` | 有效正整数（默认配置 600000） | 是（执行执行超时是任务语义；不一致→`TASK_PARAMETER_CONFLICT`） | 否（已完成无执行动作；不复用则新任务用新值） | **active 冻结，不允许修改** |
| `onConflict`（归一后） | 策略+来源（第 3.3） | 是（active 发布策略一致；不一致→冲突） | 否（已完成复用无发布；不复用则新任务用新请求策略） | active 冻结 |
| `executionMode` | auto/sync/background | 否（等待偏好） | 否 | 每次调用可不同；同一任务 |
| `waitBudgetMs` | 正整数（≤上限） | 否（本次等待预算） | 否 | 每次调用自己的预算 |
| `force` | 布尔 | 否（控制动作） | 特殊：true 跳过 completed 复用并创建新任务 | 见第 4 节 |
| `reverify` | 布尔 | 不适用 | 特殊：只重新验证已有文件，不重新下载 | 见第 5 节 |

**决策规则**（与 `02` `idempotency.js` 一致；参数比较 scope='active' 覆盖所有非终态，含 interrupted/recovering）：
- queued/inspecting/probing/running/verifying（active 执行态）同键：参数兼容 → 复用同一 `taskId`（按本次 `executionMode/waitBudgetMs` 等待/返回 accepted）；不一致 → `TASK_PARAMETER_CONFLICT`（携带 `taskId` 与差异字段），不新建第二任务、不修改原任务、不忽略新参数；
- **recovering** 同键：兼容 → `await_recovery`（返回既有 `taskId`，status recovering；可等待/查询）；不一致 → `TASK_PARAMETER_CONFLICT`；绝不新建第二任务；force true → `reject` + `TASK_ALREADY_ACTIVE`；
- **interrupted（尚未恢复）** 同键：兼容 → `await_recovery`（返回既有 `taskId`，status interrupted；TaskService 触发/加入恢复流程，不新建任务）；不一致 → `TASK_PARAMETER_CONFLICT`；force true → `reject` + `TASK_RECOVERY_PENDING`；绝不新建第二任务；
- completed 同键：常规快速复用需参数兼容、TTL 内、未 `force`、`refreshBaseline` 兼容（非 true）、复用条件通过 → 复用原 `taskId` 与结果；不满足 → 不复用；若创建新任务受 `onConflict` 约束（默认 fail 提示已存在及建议）。**`reverify:true` 例外（D1）：只重新校验已有文件，不受复用 TTL/复用关闭阻止，绝不得因 TTL 过期变成新任务/重新下载；`force:true` 或 `refreshBaseline:true` 与 `reverify:true` 同时出现 → `CONFLICTING_PARAMS` 拒绝；参数不兼容 → `TASK_PARAMETER_CONFLICT`（param_conflict），不新建任务（详见 `4.2/`5.3）。**
- failed/canceled（终态）：原 key/claim 占用已释放 → 新建任务；
- 并发：TaskStore `create` 对全部 `non-terminal` 做原子唯一约束（含 interrupted/recovering）+ 单写者队列；N 并发相同请求仅一个任务成功创建，其余看到非终态任务后复用/进入恢复/冲突；不可出现两个执行器写同一目标；
- 旧 `tasks.json`（缺 session/key）仅历史展示，不参与复用；旧数据不删除。

### 3.3 interrupted / recovering 的幂等与目标占用语义

| 已有同键任务状态 | 新请求（参数兼容） | 新请求（参数不兼容） | force:true | 占用 key / destinationClaim |
| --- | --- | --- | --- | --- |
| interrupted（尚未恢复） | `await_recovery`：返回既有 `taskId`/status interrupted；触发/加入恢复；不新建任务；可等待或 accepted | `TASK_PARAMETER_CONFLICT`（既有 taskId、差异字段） | `reject` / `TASK_RECOVERY_PENDING`（不得创建并行新任务） | **继续占用**（非终态；`create` 拒绝同 key/claim 新任务） |
| recovering（正在恢复） | `await_recovery`：返回既有 `taskId`/status recovering；不新建任务；可等待或 accepted | `TASK_PARAMETER_CONFLICT` | `reject` / `TASK_ALREADY_ACTIVE` | **继续占用** |
| 恢复失败 → failed（终态） | 允许新建任务（按新请求规则；受 `onConflict` 约束） | 同上（按新请求） | 同左 | 终态原子释放 key/claim |
| 恢复成功 → queued/running（同一 taskId） | 按活跃执行态规则复用同一 taskId | `TASK_PARAMETER_CONFLICT` | `TASK_ALREADY_ACTIVE` | 继续占用 |

- **一致性要求**：`isActiveState(interrupted)=false` 但 `isNonTerminalState(interrupted)=true`；`TaskStore.create` 的唯一性检查必须用 `isNonTerminalState`（包含 interrupted）；`decideReuse` 必须将 interrupted/recovering 映射为 `await_recovery`（不兼容→param_conflict，force→reject），绝不把 interrupted/recovering 当 create_new；`recover` 仅迁移状态/接管 lease，不释放 key/claim 占用；只有终态迁移（failed/canceled/completed）原子释放占用。

## 4. force 与 reverify 的精确语义（补充规则 2）

### 4.1 `force:true`

- 含义：跳过对 **completed** 结果的复用，**创建新任务（新 `taskId`）**。**`force:true` 不绕过冲突策略**：即使未传 `onConflict`（系统默认 `fail`），目标已存在时新任务仍必须返回 `DESTINATION_EXISTS`（含路径与 `rename` 建议；仅文件可另建议 `overwrite`），不得自动改名/覆盖。要重下到同路径必须另行显式 `overwrite:true`（仅单文件）或 `onConflict:"overwrite"`（仅单文件）/`onConflict:"rename"`（文件或目录）；`force:true` + `onConflict:"overwrite"` / `overwrite:true` 对目录/多文件/unknown 仍被拒绝 `OVERWRITE_NOT_ALLOWED_FOR_DIRECTORY`。`force` 与 `onConflict` 的解析相互独立，默认 fail 不因 force 改变。
- 若已有同幂等键的**非终态**任务（含 queued/inspecting/probing/running/verifying/recovering/**interrupted**）：不得创建并行执行器/第二任务；`force` 不能绕过旧任务的 key/claim 占用，也不静默改为复用（`force` 明确要求新任务）。
  - queued/inspecting/probing/running/verifying/recovering：`reject` + 既有 `taskId` + `TASK_ALREADY_ACTIVE`（提示可先取消/查询/等待）；
  - interrupted（尚未恢复，非 active 但非终态）：`reject` + 既有 `taskId` + `TASK_RECOVERY_PENDING`（须先恢复/等待恢复失败进入终态后另提）；
- failed/canceled（终态）本来就允许新任务；`force` 不会改变该语义，也不清理用户文件；失败/取消任务的暂存清理仍由正常策略执行。
- `force` 不在任务参数指纹中；不修改原 completed 记录；新任务可记录 `parentTaskId` 便于追溯（可选）。

### 4.2 `reverify:true`

- 含义：**只对已有完成任务的当前最终文件做重新校验，不下载、不重新发布、不创建新任务**。
- 前置：
  - 按 `sessionId + URL + dest`（内容参数与 completed 兼容；`refreshBaseline:true` 不适用）找到目标 completed 任务；若找不到/活跃任务未完成/文件缺失/非普通文件/符号链接 → 返回明确错误（`TASK_NOT_FOUND` / `TASK_ALREADY_ACTIVE` / `ARTIFACT_MISSING` / `ARTIFACT_NOT_REGULAR`），**不得触发下载**；
  - 可信预期哈希来源：请求提供 `checksum/sha256`（须严格校验），或沿用该任务记录的已可信预期（`verification.expected/algo/expectedSource`）；二者都没有 → `CHECKSUM_REQUIRED`（不计算后自称通过）；若请求提供的预期与该任务原记录的预期不同 → `TASK_PARAMETER_CONFLICT`（不静默改期望）；
- **身份检查（必须，校验前后各一次）**：
  - 打开最终文件（仅只读，不写/不改 mtime）并取得可读句柄；在任何哈希读取前记录 `identityBefore`，在哈希读完/流关闭后记录 `identityAfter`：均须包含 `presence`、`size`、`mtimeMs`、`fileId`、`reliable`、`fileIdAvailable`、`changeTimeMs`、`changeTimeAvailable`、`changeTimeSource`（如 ctime 或平台等价可靠变更时间）；身份须来自同一文件句柄的 `fstat` 与路径 `lstat` 的一致性观测（`handleMatchesPath`），Phase 1 实现、Phase 0 仅冻结语义；
  - `identityBefore`/`identityAfter` 都必须满足 `presence=regular_file`、`reliable=true`、`fileIdAvailable=true`、`changeTimeAvailable=true`、`handleMatchesPath=true`；任一项无法可靠获取（含 Windows fileId/可靠 changeTime 不可得）→ **fail closed**：返回 `ARTIFACT_IDENTITY_UNAVAILABLE`、`verification.status="unverified"`，不得给出 `verified:true`；符号链接/非普通文件 → `ARTIFACT_NOT_REGULAR`；
  - 校验期间文件必须保持不变：`identityAfter` 的 `size + mtimeMs + fileId + changeTimeMs` 必须与 `identityBefore` 完全一致，且路径 `lstat` 身份与文件句柄身份一致（防止路径被替换）。任一变化（尺寸/修改时间/fileId/changeTime(ctime)/路径身份不一致）→ 返回 `ARTIFACT_CHANGED_DURING_VERIFICATION`，`verification.status="unverified"`、`reason="changed_during_verification"`，**绝不返回 `verified:true`**；已计算的部分结果不得写为 verified；
  - 身份与任务完成时记录的 `artifact.identity` 比较结果写入 `artifact.identityCheck`（`match`/`mismatch`/`unavailable`，附原因）；校验前后身份稳定且哈希匹配时，即使与历史完成身份不再一致（如被外部 touch 修改 mtime），`verification` 仍可如实为 `verified`，但 `artifact.identityCheck` 必须如实反映 `mismatch`，不得声称文件身份未变；
  - **无法可靠确认校验期间文件未变化时（包括 changeTime/ctime 不可得或不稳定、fileId 不可得、句柄与路径身份不一致、读取中途异常）必须 fail closed，不得宣称校验成功/`verified:true`**；文件变化后用户可重新提交 `reverify:true` 或新任务；
  - 该身份稳定性/变更时间检查是 **Phase 1 实现要求**；Phase 0 不实现文件锁或真实文件校验链路（不依赖 advisory lock 作为证明；不宣称能阻止校验完成后的外部修改，检测边界仅覆盖校验窗口）。
- 执行：对同一只读句柄/同一文件流式计算摘要（sha256 或请求算法；MD5 显式时标注弱算法），不将整个文件读入内存；与可信预期比对；
- 结果：
  - 匹配且前后身份稳定可靠（含 changeTime/ctime 可靠且一致、路径身份一致）：更新 `verification` 当前观测为 `verified`（记录 actual/verifiedAt/reverifiedAt），`artifact` 更新为当前身份观测与 `identityCheck`；返回 `status:"completed", reused:true, reverified:true`；`taskId` 不变；事件记录 `REUSE_REVERIFY_PASS`；
  - 哈希不匹配：更新 `verification` 当前观测为 `mismatch`（保留 expected/actual），不把 `artifact.identityCheck` 借用来表示哈希结果；返回错误 `CHECKSUM_MISMATCH`（携带 `taskId`），**不得成功、不得删除/覆盖文件、不得下载**；历史 `state:"completed"` 保留但结果查询/复用不得再报告成功；
  - 校验期间文件变化：见上，`ARTIFACT_CHANGED_DURING_VERIFICATION`，不返回 verified，不覆盖文件、不下载；
  - 无法可靠确认未变化/身份不可得：`ARTIFACT_IDENTITY_UNAVAILABLE`（status unverified，fail closed，不 verified）；无法读取/计算失败：`VERIFICATION_UNAVAILABLE`，不成功；
- `reverify` 不改 `timeoutMs`/`onConflict` 等任务参数；只更新观测与事件；复用有效期 TTL 不因 reverify 自动延长（除非另行定义，本阶段不延长）。
- **与 completed 复用 TTL 的关系（D1）**：`reverify:true` 只重新校验已经存在的最终文件，**不因复用 TTL 过期、`reuseCompleted:false` 或 `completedAt` 缺失而转为新任务或重新下载**；TTL 只限制快速复用，绝不阻断或改变 reverify。`reverify` 不删除/覆盖文件，也不延长 TTL。`reverify:true` 与 `force:true` 或 `refreshBaseline:true` 同时出现属于控制参数冲突，返回 `CONFLICTING_PARAMS`，不得转为下载/新任务。

## 5. completed 复用：文件身份、校验结果与 TTL（R5/R6 + 补充规则 3/4/7）

### 5.1 三项分离

1. **文件身份（快速、非完整性）** `artifact`：
   - 观测 `presence`（regular_file/missing/not_regular/symlink/unknown）与 `identity`：
     - `size`（字节）
     - `mtimeMs`（精确到毫秒，比较统一精度/时区）
     - `fileId`：POSIX `dev + ino` 组合字符串（可含平台前缀）；Windows 只有通过可靠平台接口/运行时能稳定取得文件标识（如 volume serial + file index）时才提供；**不能用恒为 0/不可靠字段或 birthtime/其他属性伪造 fileId**；
     - `changeTimeMs/changeTimeAvailable/changeTimeSource`：记录平台可靠支持的额外变更时间（如 ctime 或平台等价可靠 change time）；平台无法可靠提供时 `changeTimeAvailable=false`（不得伪造；reverify 稳定性检查将 fail closed）；
   - `identityCheck`：仅当 `presence=regular_file`、`reliable=true`、`fileIdAvailable=true` 且 `size/mtimeMs/fileId` **三项全部匹配**时为 `match`；任一项不符→`mismatch`（附原因）；fileId 不可得或无法可靠获取→`unavailable`（**不得快速复用**）；若双方 `changeTimeAvailable=true` 且 `changeTimeMs` 不同也判 `mismatch`（`ctime_mismatch`）；未检查→`not_checked`；
   - **reverify 的额外边界**：校验前后必须各自取得可靠的 `size/mtimeMs/fileId/changeTimeMs` 与 `handleMatchesPath`；changeTime（含 ctime）或 fileId 不可得、或任一属性/路径身份前后不一致，必须 fail closed（`unverified`/`ARTIFACT_CHANGED_DURING_VERIFICATION` 或 `ARTIFACT_IDENTITY_UNAVAILABLE`，绝不 `verified:true`）；Phase 0 不实现文件锁/真实校验链路；
   - 身份检查通过仅用于“是否可能是同一文件”的快速判定，**不得称为 valid，不得替代 SHA-256**；文件不存在/符号链接/非常规文件直接不通过/不得复用。
2. **完整性校验** `verification`（密码学）：仅可信预期哈希比对通过时为 `verified`；结果字段 `algo/expected/actual/status/expectedSource/trustLevel/weakAlgo/verifiedAt`；默认 `on-demand` 无预期不计算；`computed`/`size_only`/`not_requested`/`unverified` 均非 verified。
3. **复用有效期（TTL）**：默认 30 天（`idempotency.completedTtlDays` 可配；`<=0` 或 `reuseCompleted:false` 关闭完成后复用）；按 `now - completedAt < ttl`；过期只影响复用（按新任务处理），**不删除实际下载文件**；任务记录清理按独立 retention/`cleanup` 执行，cleanup 也永不删用户最终文件。

### 5.2 可信哈希来源与信任等级（补充规则 4）

- **信任等级**：
  - `request`（可信预期：用户通过 `checksum/sha256` 显式提供经严格校验的摘要；用于本任务的比对）；
  - `upstream_official`（官方可信上游）：**官方身份与信任白名单必须来自核心内部可信配置（trustPolicy）**——只能由核心从可信本地配置或代码内置受信默认值加载；**它不是外部请求参数，不是适配器可以自行提供/覆盖的配置**，**不能来自下载请求、远端响应头/HTML/元数据、适配器或下载来源自行声明**。`trustPolicy` 白名单列出受信来源 id、官方域名/API endpoint 模式、要求绑定的产物字段（repo/revision/asset/version/文件名等）与必需的 TLS 校验事实。适配器只能提交可审计的 `provenance` 事实（来源 id、主机/API、TLS 证书校验结果、精确产物绑定信息、获取时间、摘要字段位置），不得直接写入/设置 `trustLevel`/`official`/`trustPolicy`；由核心 `checksum.js` 用内部可信 `trustPolicy` 判定是否达到 `upstream_official`；**下载来源不能自证官方身份**。除白名单外还须正确 TLS 校验（不跳过、不接受降级/重定向到非白名单主机）+ 精确产物对应；
  - `upstream_unverified`（普通网页/任意 URL 返回的 hash、非官方镜像、HTTPS 但来源不在可信配置白名单/无法绑定精确产物/适配器自报）：**不可用来声明 verified**，只可作元数据展示/诊断；
  - `none`：无预期。
- 规则：**HTTPS 本身不等于可信**；不能仅因连接安全就把上游 hash 当预期。无法判定信任等级的上游 hash 一律按 `upstream_unverified` 处理，不进入 `verified` 比对；本机计算文件自身哈希只能得到 `computed`，不能声称校验成功。
- 本阶段（Phase 0）纯函数接口为：`checksum.js` 接收上游 `digest.provenance` 与 `trustPolicy`（纯函数参数仅为可注入测试；实际由核心内部从可信本地配置/代码内置默认值加载，**绝不接受外部请求/适配器提供或覆盖**）；`checksum.js` 自行判定 `upstream_official`/`upstream_unverified`；只把 `request` 与判定为 `upstream_official` 的预期当作可信预期；测试覆盖“仅 HTTPS/未验证来源/下载来源或适配器自报官方/适配器提供 trustPolicy/请求携带 trustPolicy 参数”均不算可信或应被拒绝。

### 5.3 completed 复用判定顺序（TaskStore 单写者锁内；仅快照输入由上层取）

1. 状态 `completed` 且内容参数（url/dest/special/checksum/mirrors）兼容。**若 `reverify:true`（D1）：TTL/复用开关、已存校验状态与历史身份 mismatch 均不得把请求转为新建/下载；`force:true` 或 `refreshBaseline:true` 同时出现 → `CONFLICTING_PARAMS` 拒绝；参数不兼容 → `TASK_PARAMETER_CONFLICT`；其余直接走第 4.2 节（reverify 候选，`evaluateCompletedReuse` 返回 `requiresReverify:true`）；TTL 不阻断、不延长。以下第 2–6 步仅适用于非 reverify 的快速复用。**
2. 读取当前文件观测：不存在/非常规/符号链接 → 不复用（`ARTIFACT_MISSING`/`ARTIFACT_NOT_REGULAR`；绝不因此把历史 completed 当有效文件返回成功）；
3. TTL 未过期（默认 30 天可配；`<=0` 或 `reuseCompleted:false` 关闭快速复用）、未 `force`、`refreshBaseline` 非 true；否则不复用/按新任务处理（TTL 仅影响快速复用，不删文件）；
4. 快速身份检查：三项全匹配且 reliable → `identityCheck=match`；否则不得复用（mismatch/unavailable 均不通过；不可退化为仅 size/mtime 匹配）；
5. 校验要求兼容（见下）：请求的 `checksum/verify` 要求未被原任务校验记录满足 → 不复用（`REUSE_VERIFY_REQUIRED`；可提示显式 `reverify:true` 或新任务）；
6. 全部通过 → 复用原 `taskId` 与结果（`reused:true`，`reuse` 详情；不重新下载）；否则不复用，按规则新建任务（受冲突策略约束）。

**校验要求兼容判定**：
- 原任务 `verification.status="verified"` 且 algo/expected 与当前请求规范化后一致 → 可满足请求的校验要求（`verify:"on-demand"` 与请求带同 checksum；或请求无 checksum 时原校验记录如实保留，不影响复用）；
- 请求要求 checksum/verify 而原记录 `not_requested/computed/unverified/size_only` 或 algo/expected 不同 → 不满足（不复用，除非 `reverify:true` 显式重验且预期合法一致）；不能因为身份一致就忽略；
- 原任务有校验记录而新请求无校验要求：复用可保留原 `verification` 状态展示，但不得把原 `computed` 当 `verified`；
- 只有可信预期（request/upstream_official）的比对才可为 `verified`。请求要求 `verify:"always"` 且无 checksum 时，已存 `computed`/`not_requested`/`unverified`/`size_only` 均不满足快速复用要求，必须为可信来源且 matched 的 `verified` 记录；否则不复用（需 `reverify:true` 或新任务）。

## 6. 冲突策略流水线（R1/R3/R4 + 补充规则 1）

### 6.1 overwrite 与 onConflict 优先级（显式 vs 默认）

输入可为：`onConflict?` 显式三态（undefined / fail / rename / overwrite）；`overwrite?` 显式布尔（undefined / true / false）；配置默认 `download.conflictPolicy`（可选，默认 fail）。**解析规则（必须按此实现，来源写入 `onConflictSource` 供诊断）**：

| onConflict（显式） | overwrite（显式） | 结果 | 来源 `onConflictSource` |
| --- | --- | --- | --- |
| 未传 | 未传 | 取配置 `download.conflictPolicy`；配置也未设则 `fail` | `"config"` 或 `"default"`（**系统默认 fail ≠ 用户显式 fail**） |
| `"fail"` | 未传 | `fail` | `"explicit"` |
| `"rename"` | 未传 | `rename` | `"explicit"` |
| `"overwrite"` | 未传 | `overwrite` | `"explicit"` |
| 未传 | `true` | `overwrite`（仅单文件；目录/多文件后续校验拒绝） | `"explicit-alias"` |
| 未传 | `false` | `fail`（显式非覆盖，覆盖配置默认 rename/overwrite） | `"explicit-alias"` |
| `"overwrite"` | `true` | `overwrite`（一致） | `"explicit"` |
| `"fail"` | `false` | `fail`（一致） | `"explicit"` |
| `"rename"` | `false` | `rename`（一致：不覆盖） | `"explicit"` |
| `"fail"` | `true` | **拒绝 `CONFLICTING_PARAMS`** | — |
| `"rename"` | `true` | **拒绝 `CONFLICTING_PARAMS`** | — |
| `"overwrite"` | `false` | **拒绝 `CONFLICTING_PARAMS`** | — |
| 任意 | 任意非法类型/枚举 | `INVALID_ARGUMENT` | — |

- 关键点：**显式 `onConflict` 拥有最高优先级（配置不可覆盖它）；`overwrite` 只是显式旧别名；显式传入 `fail` 与未传（系统默认 fail）必须可区分**（`onConflictSource` 记录；显式 fail 会与 `overwrite:true` 冲突拒绝，而默认 fail 不会——因为此时只有 `overwrite:true` 一个显式选择）。不提供全局 `compat.legacyDefaults`。
- 解析后的策略（含来源）写入规范化的 TaskRecord/结果，幂等 active 比较比较解析后的有效策略；`onConflict` 解析失败在参数校验阶段直接拒绝，不创建任务、不碰文件。

### 6.2 产物类型与策略校验（按实际输出，不按工具名）

- 产物类型枚举：`file`（单个普通文件）、`directory`（整目录，如 git clone）、`multi_file`（多个独立输出文件）、`unknown`（尚不能确定）；由适配器 inspect/实际输出集合判定（输出含任何目录→directory；多个文件→multi_file；单文件→file；空/不可判断→unknown）；**不能仅根据工具名（git/yt-dlp）判断**（yt-dlp 可能产出单文件或多文件/目录）。
- 允许策略：
  - `file`：`fail | rename | overwrite`；
  - `directory` / `multi_file`：`fail | rename`；`overwrite` **一律拒绝**（`OVERWRITE_NOT_ALLOWED_FOR_DIRECTORY`），即使用户显式 `overwrite:true` 或 `onConflict:"overwrite"` 也不执行、不静默降级；
  - `unknown`：只允许 `fail | rename`；若请求 `overwrite`，在参数校验阶段即拒绝（除非适配器明确保证单文件；否则错误明确说明无法确认产物类型不允许 overwrite）。运行后发现实际为目录/多文件而请求 overwrite → 在写入前/发布前失败，绝不覆盖目标。
- 目录 `rename`：**必须在任务开始写入之前确定最终目标路径**并登记 `destinationClaim`（见 6.3）；并发任务不得分到同名（单写者队列 + 唯一 claim）；重试沿用同一 `finalPath`/暂存目录，不生成新名。

### 6.3 目标预确定、声明与并发（R3 + R1 第 5 点）

1. **先幂等检查，后冲突检查**（顺序）：
   - 参数校验/规范化 → TaskStore 队列内查同 `idempotencyKey` 任务：活跃兼容→复用；活跃不兼容→`TASK_PARAMETER_CONFLICT`；completed 可复用→复用（不把重复提交误报成文件冲突）；否则进入冲突处理；
   - 新建任务时：解析策略 → 校验产物类型/策略 → 检查目标存在性：
     - `fail` + 目标已存在 → `DESTINATION_EXISTS`（错误信息：目标路径、已存在、建议 `rename`；仅单文件可另建议 `overwrite`；目录只建议 `rename`）；
     - `rename` → 选第一个空闲候选名（规则见 API-CONTRACT）作为 `finalPath`，任务开始写入前写入 TaskRecord（`requestedDest`、`finalPath`、`renamed:true`）；
     - `overwrite`（仅 file）→ `finalPath`=目标；已有其他活跃任务的 `destinationClaim` → `DESTINATION_BUSY`；
   - 登记 `destinationClaim`（规范化最终路径；非终态唯一）；TaskStore `create` 原子校验唯一性，并发请求第二个得到 `DESTINATION_CLAIM_CONFLICT`/`DESTINATION_BUSY`（同会话可返回已有 `taskId` 便于排查；不泄露其他会话细节）。
2. **暂存与重试**：任务暂存目录固定为 `<destParent>/.dsh-dl-staging/<task_id>/`（同卷、允许根内；目录/多文件产物在此目录内构建）；重试复用同一暂存目录/`finalPath`/`destinationClaim`，不重新分配 rename 名；失败/取消/终态清理暂存并释放 claim（终态释放后路径可被后续任务使用），绝不删除用户原目标。
3. **发布**：
   - `fail`：独占发布（同卷硬链接/独占创建等原子原语；目标存在即失败 `DESTINATION_EXISTS`，绝不覆盖）；
   - `rename`：向已预确定的 `finalPath` 发布；若该路径被外部进程在下载期间抢占 → `DESTINATION_CREATED_CONCURRENTLY`（不静默改用新名字；任务失败、释放 claim；用户可重新提交）；
   - `overwrite`（仅单文件）：再次 lstat 拒绝符号链接/目录/重解析点；原子替换（同卷 rename/等效）；不触碰目录产物；
   - 目录/多文件：从暂存目录发布到不存在的 `finalPath`（rename）；目标存在时按 `fail`/外部抢占失败；无法原子发布则失败，不降级覆盖。
4. 符号链接/TOCTOU：解析最终父目录真实路径，拒绝最终组件为符号链接/junction/重解析点；发布前再次校验；残余外部竞争按平台能力加固并记录为已知风险（不宣称零风险）。

## 7. 超时与等待（R2 第 5 点）

- `timeoutMs`：**任务执行超时**（Worker 从开始执行到下载+校验+发布的总预算，默认 600000ms，可配置）；创建时冻结进 TaskRecord；后续重复请求不同值：active → `TASK_PARAMETER_CONFLICT`；completed 不参与内容复用比较（复用无需执行）；不复用则新任务使用新值。运行中任务任何参数不得修改。
- `waitBudgetMs`：**调用方等待结果的预算**（默认建议 30000ms 可配置；仅本次调用）；`sync` 等待不超过该预算；到期返回 `accepted` + 同一 `task_id`，Worker 继续，不取消/不重启/不改任务参数；不同调用可各有预算。
- `executionMode`：`auto|sync|background`；`sync` 等（受等待预算/工具上限）；`background` 立即返回 accepted；`auto` 由预测/置信度/预算决定（PREDICTION-ENGINE.md；Phase 0 只设计）。
- 工具静态超时/宿主调用超时上限必须 ≥ 最大允许 `waitBudgetMs` + 收尾余量，不再与任务执行超时混用；工具侧不接受超过上限的 `waitBudgetMs`（`INVALID_ARGUMENT`/`WAIT_BUDGET_TOO_LARGE`）；任务执行可长于等待预算（D3：宿主存活期间 Worker 继续）。
- 现有代码的 `timeoutMs` 混用（插件工具静态 15min + budget+90s + 内核共享截止）为待修复的前置/后续阶段内容；Phase 0 仅冻结契约，不改生产代码。

## 8. refreshBaseline：触发型操作分析（R2）

- 性质：对基准测量动作的触发（当前内核在 `download()` 内触发 `runBaseline`），不改变下载内容但改变基线/调度；属于任务语义，不能静默忽略。
- 规则：纳入参数兼容比较（规范化布尔）；active 同键不一致 → `TASK_PARAMETER_CONFLICT`；completed 同键且新请求 `refreshBaseline:true` → **不复用 completed**，按新任务执行刷新+下载（若目标已存在按 `onConflict` 处理；用户可显式 `rename`/`overwrite`（单文件）等）；原任务 completed 且 `refreshBaseline:false`/匹配时可正常复用；不得静默跳过触发。
- 并发：多个任务同时要求刷新基准时，Phase 1 设计“基准刷新单飞/锁”：同一时刻一次全量测量，其余等待/复用本次结果（`locks/baseline-refresh.lock`），避免并发写 `baseline.*.json` 损坏；Phase 0 只写契约，不实现。
- `refreshBaseline` 不改变幂等键本身，但影响复用/冲突决策。

## 9. 会话隔离与面板（D4 / R7 前置）

- 工具/核心 API：所有 `get/list/cancel/status/reverify` 等按调用方 `sessionId` 过滤；跨会话访问按不存在/拒绝（不泄露存在性）；幂等复用仅同会话。
- 面板：需按当前会话过滤任务，并在切换会话时自动收起；当前 `/api/download-router/tasks` 仅同源无会话身份（审计发现）；实现前必须先核对 DSH HTTP 请求与 client 槽位的会话身份/切换事件 API（R7 前置未验证）。若宿主无法提供请求级会话身份，面板方案需改为宿主授权通道或明确受限；在验证前不宣称面板隔离/自动收起已完成。不进入 Phase 0 代码。
- 核心 TaskService 的 `sessionId` 由适配器传入（DSH 工具用 `exec.agent.session.id`；未来 MCP/其他宿主用其等价身份），核心不依赖 DSH 类型。

## 10. Worker / lease / 恢复（D2/D3/R8）

- Worker 仅同宿主（D3）；TaskStore `update` 以 CAS 原子领取：`expectedVersion` + `expectedStates:["queued"]`，patch 写入 `state:"inspecting"` 与 `owner/lease`；只有成功者执行。lease 包含 `workerId/pid/host/leaseUntil/heartbeatAt`；心跳定期用 `update` 续期（`leaseOwner` 必须匹配，否则 `LEASE_OWNED_BY_OTHER`）。
- 心跳间隔/租约 TTL 可配置（初始建议如 TTL 15s/心跳 5s，需压测校准；Phase 1 实现）；过期判定基于注入时钟/ISO 时间，不依赖墙钟漂移假设。
- 恢复扫描（启动/定期）：
  1. 扫描 `tasks/*/state.json` 非终态；**`queued`（从未持有 Worker/无部分工作，由调度器重新入队）与 `recovering`（已在恢复中，重复 recover 幂等）直接跳过（skipped）**；有有效未过期 lease 且 Worker 可确认存活 → 不接管（skipped）；
  2. `inspecting/probing/running/verifying` 中 lease 过期/缺失 owner，以及 `interrupted` 且无有效 lease 的任务 → 在单个原子受控恢复操作中转入 `recovering`（语义等价于 interrupted→recovering；普通 update 仍须遵守迁移表，不得跳过 interrupted）；先取得任务所有权、单恢复者；本次迁移任务同时列入 `interrupted` 与 `recoverable` 返回；
  3. 校验暂存文件/最终路径/资源身份（ETag/Last-Modified/Content-Length/Content-Range 一致性）；可安全续传 → `running` 续跑同一 `taskId`（不重下、不改路径/claim）；不可安全续传 → `queued` 安全重头（同 taskId，新 attempt，记录原因）或 `failed`；绝不把不一致字节拼接；恢复失败明确 `failed`，不得假报 running/completed；
  4. 已完成发布但未写终态 → 依据 `finalPath`/暂存/结果校验补齐 `completed`（幂等，不重复下载）；外部文件已存在/身份不符 → 不覆盖，按状态处理；
  5. 并发恢复/重复 `recover` 幂等（CAS）；损坏状态文件隔离 `corrupt` 并保留副本，不静默成功；
  6. D3 边界：宿主重启后由新宿主/恢复器扫描；旧 Worker 已终止；不设计跨宿主常驻。
  7. **占用语义**：interrupted 尚未恢复、recovering 正在恢复期间，旧任务的 `idempotencyKey` 与 `destinationClaim` 继续占用，不得释放或被新请求绕过；相同幂等键的新请求不得创建第二个任务（兼容→`await_recovery`/返回既有 taskId；不兼容→`TASK_PARAMETER_CONFLICT`；force→`TASK_RECOVERY_PENDING`(interrupted) / `TASK_ALREADY_ACTIVE`(recovering)）；恢复成功→queued/running 同一 taskId 继续占用；恢复失败→failed（或 canceled）终态时才原子释放占用，之后新请求才可创建新任务。
- Phase 0 仅定义契约（MemoryTaskStore 验证 CAS/claim/lease 语义）；Phase 1 FileTaskStore 需额外验证持久化/崩溃/跨进程（见 ARCHITECTURE 7.6）。
- 进程树终止/取消通道、BITS/子进程清理等属后续阶段（Phase 1）；Phase 0 不实现。

## 11. 清理、保留期与数据

- `cleanup` 只清理超过 retention 的终态任务记录/事件/任务暂存目录；不清理活跃任务；**不删除用户下载的最终文件**；completed 复用 TTL（默认 30 天）与任务记录 retention 独立配置（默认均 30 天）。
- TTL 过期仅使 completed 不可**快速复用**（普通新请求按新任务处理），**绝不阻断或改写 `reverify:true`**（reverify 只重验现有文件，不下载/不新建）；不删文件、不自动改用户文件；记录清理后同 key 请求变为新任务；旧 `tasks.json`/`history.jsonl`/`baseline.*.json` 只读兼容，不删除；`shards` 等无效键保留 deprecated（D7）。
- 发布后崩溃一致性、暂存目录归属、`finalPath` 固定、重试路径一致性等详见第 6、10 节。

## 12. Phase 0 验证 vs Phase 1 生产验证（补充规则 8 + 冻结规则 4）

- **TaskStore 的原子性/唯一性/CAS/租约/占用语义是生产实现必须满足的规范契约（normative contract），不是最佳努力**：任何生产实现（FileTaskStore、SQLite 或未来驱动）必须对并发调用方保持 `create` 非终态幂等键/目标声明原子唯一（含 interrupted/recovering）、`update` CAS/原子领取/租约只一个 owner、状态合法迁移、`recover` 幂等不双接管、`cleanup` 不删用户文件；占用仅在终态原子释放。
- Phase 0 仅用 **MemoryTaskStore 测试夹具** 跑 `test/task-store-contract.mjs` 14 类契约（CAS、create 原子唯一性、原子 claim、lease/心跳/过期、并发去重、recover、cleanup 等；含 interrupted/recovering 占用不释放、终态才释放断言）与纯函数单测；Memory 实现单进程、注入时钟，**不能证明持久化/崩溃恢复/跨进程并发**。Memory 测试通过只是进入 Phase 1 的前置条件，不构成生产验收。
- Phase 1 才实现生产 **FileTaskStore**（Node>=18 内置模块、临时文件+rename、单写者队列/跨进程锁、错误处理），必须不改断言通过同一套契约测试，并**新增并真实执行**持久化/并发/崩溃恢复专项测试：**真实并发**（多 Worker/多线程/并发请求）与**跨进程**（多个真实 OS 进程同 dataDir：独占锁 `STORE_BUSY`、claim 仅一个成功、update CAS 仅一个成功、租约心跳/过期接管）、**崩溃恢复**（强制杀 Worker/进程、模拟断电式截断/写一半的 state.json、启动扫描恢复、损坏隔离、孤儿暂存清理、发布后终态前崩溃补齐、重启 queued 重入队）、磁盘满/权限错误、Windows rename/锁行为；并验证 interrupted/recovering 占用语义在重启/崩溃/并发下的表现（仅终态释放）。SQLite 可选实现同样通过契约 + 自身事务/并发/崩溃测试。不得用 MemoryTaskStore 结果代替这些验证，也不得在缺少真实并发/跨进程/崩溃测试时宣称生产 TaskStore 已满足契约。


---

# 文档三：API-CONTRACT

# API-CONTRACT — 对外行为、参数、错误码与内部接口契约（Phase 0 修订稿）

> 版本：Phase 0 设计修订稿（2026-12-24）  
> 状态：**已冻结并完成 D1–D6 修订（2026-12-24）；Phase 0 已按本稿实现纯策略/接口/测试；生产 TaskService/FileTaskStore/Worker 尚未实现**。  
> 配套：`ARCHITECTURE.md` / `TASK-LIFECYCLE.md` / `PREDICTION-ENGINE.md`。Phase 0 只冻结对外行为/接口契约，不冻结内部存储技术实现细节。

## 1. 接口层次

1. **核心公共入口（未来公共 API/CLI；Phase 1 实现）**：统一接收下载请求与任务查询/取消/校验；host-agnostic，不依赖 DSH/MCP 类型。
2. **DSH 适配层工具（当前已存在）**：`download / download_status / download_baseline / download_probe`，后续新增取消/任务查询/校验操作时保持旧工具/旧字段兼容（不在 Phase 0 实现新工具）。工具参数映射为核心请求（`sessionId` 由宿主会话提供，不作为模型参数）。
3. **插件 ↔ 内核 CLI/JSON**：复用/版本化现有 `bin/dl.js` JSON 契约，后续增加 `contractVersion`/`--capabilities`；Phase 0 只写契约文档，不改 CLI/插件代码。
4. **TaskStore 七方法接口**：内部契约，详细签名/语义见 `ARCHITECTURE.md` 第 7 节；接口定义文件 `lib/task/task-store.js`（Phase 0 新增，不含生产实现）。

## 2. 请求参数、默认值与规范化

| 参数 | 类型/取值 | 默认 | 校验/规范化要点 |
| --- | --- | --- | --- |
| `url` | string，http/https | 必填 | `canonicalizeUrl`：协议/主机小写、默认端口、去 fragment；**保留 path 原样与查询串原始顺序/重复键/编码/签名/过期/token 等所有参数**；不排序、不删参数、不重编码签名；非法 URL → `INVALID_URL` |
| `dest` | string（绝对/相对由策略解析） | 缺省：`destDir` + URL 文件名 | `canonicalizeDest`：跨平台路径规范化；Phase 1 在调用前对最深存在祖先做 `realpath` 解析符号链接/junction/重解析点并拼接不存在尾段；无法解析/权限错误 fail closed；Windows 分隔符/盘符/UNC/长路径/大小写不敏感；POSIX 大小写敏感；不假设 macOS 同 POSIX；最终组件符号链接/非普通文件按冲突策略拒绝 |
| `onConflict` | `"fail" | "rename" | "overwrite"` | 见第 3 节（缺省按配置/内置 fail，来源可区分） | 显式与 `overwrite` 矛盾拒绝 `CONFLICTING_PARAMS`；目录/多文件/unknown 不允许 overwrite |
| `overwrite` | boolean 旧别名 | 未传 | `true` → 显式 overwrite（仅单文件）；`false` → 显式 fail（阻止配置默认 overwrite/rename）；与显式 `onConflict` 矛盾拒绝（一致组合允许） |
| `checksum` | string（默认 algo=sha256）或 `{algo, value}`；algo `sha256`/`md5` | 无 | 严格算法/长度/hex 校验；hex 统一小写；未知算法 `UNSUPPORTED_CHECKSUM_ALGO`；非法值 `INVALID_CHECKSUM`；与 `sha256` 别名冲突拒绝 |
| `sha256` | string（旧字段） | 无 | 等价 `{algo:"sha256", value}`；与 `checksum` 同给须规范化后一致，否则 `CONFLICTING_PARAMS` |
| `verify` | `"on-demand" | "always"` | `"on-demand"` | 默认按需；有 checksum/可信上游 hash 时必校验（不被 on-demand 取消）；always 无预期时计算摘要但 `verified:false` 并说明缺少可信预期；非法值 `INVALID_ARGUMENT` |
| `executionMode` | `"auto" | "sync" | "background"` | `"auto"` | 等待策略，不入任务参数指纹；sync 等待不超过 `waitBudgetMs` |
| `waitBudgetMs` | 非负整数毫秒 | 配置默认建议 30000（可调） | **调用方等待预算**；≤工具上限（超限 `INVALID_ARGUMENT`/`WAIT_BUDGET_TOO_LARGE`）；0 允许；**D6：sync 仍为 decision wait（effectiveWaitBudgetMs=0，上层不等待直接返回 accepted），auto 在 waitBudgetMs=0 时直接 decision background（reason zero_wait_budget）**；不修改任务执行参数 |
| `timeoutMs` | 正整数毫秒 | 配置默认 600000 | **任务执行超时**（Worker 全程预算）；创建时冻结；active 参数不一致冲突；运行中不可改 |
| `special` | `"ytdlp" | "git"` 或 null | null | null/空串归一 null；非法值 `INVALID_ARGUMENT` |
| `mirrors` | boolean | 配置 `mirrors`（默认 true） | 有效值参与兼容判断 |
| `refreshBaseline` | boolean | false | 触发型（见 TASK-LIFECYCLE 第 8 节）；纳入兼容判断；completed 新请求 true 不复用 |
| `force` | boolean | false | 跳过 completed 快速复用并创建新任务（**与 `reverify:true` 同时出现 → `CONFLICTING_PARAMS`，不得转为新建/下载**）；**不绕过默认 `onConflict:"fail"`**（目标存在仍按冲突策略返回 `DESTINATION_EXISTS`/建议或按显式 rename/overwrite 处理）；同键非终态任务不得绕过：queued/inspecting/probing/running/verifying/recovering → `TASK_ALREADY_ACTIVE`；**interrupted（尚未恢复，非 active 但非终态）→ `TASK_RECOVERY_PENDING`**；绝不创建第二个任务 |
| `reverify` | boolean | false | 只重新验证已有 completed 文件，不下载/不建新任务；**D1：复用 TTL 过期/关闭不阻断、绝不转为新建/下载；与 `force:true` 或 `refreshBaseline:true` 同时出现 → `CONFLICTING_PARAMS` 拒绝**；需可信预期（否则 `CHECKSUM_REQUIRED`）；校验前后必须检查文件身份（同只读句柄 fstat + 路径 lstat；presence=regular_file、reliable、size/mtimeMs/fileId/changeTimeMs(如 ctime) 前后可靠一致、handleMatchesPath；保留平台可靠支持的额外变更时间）；期间变化返回 `ARTIFACT_CHANGED_DURING_VERIFICATION` 且绝不 `verified:true`；无法可靠确认未变化/身份或 changeTime 不可得必须 fail closed（`ARTIFACT_IDENTITY_UNAVAILABLE`/`unverified`）；Phase 1 实现要求，Phase 0 不实现文件锁/真实校验链路 |
| `sessionId`（非模型参数） | 宿主/调用方身份 | 由适配器传入 | 会话隔离/幂等键组成部分；核心不依赖 DSH 类型 |
| `parentTaskId`（可选内部） | string | null | 仅追溯（force/重试等），不参与键 |

**通用规则**：未知参数按现有工具 schema 拒绝（additionalProperties:false）；类型错误 → `INVALID_ARGUMENT`；数值必须为正整数（按各自字段定义）；规范化/校验在任务创建前完成，失败不创建任务、不写文件。

## 3. onConflict / overwrite 显式参数优先级（补充规则 1）

```text
effective = resolveConflictRequest({ onConflict?, overwrite?, configDefault? })
→ { policy: "fail"|"rename"|"overwrite", source: "explicit"|"explicit-alias"|"config"|"default", error? }
```

| 显式 `onConflict` | 显式 `overwrite` | 解析结果 | source |
| --- | --- | --- | --- |
| 未传 | 未传 | 配置 `download.conflictPolicy`（若设置）否则内置 `fail` | `"config"` / `"default"` |
| `"fail"` | 未传 | `fail` | `"explicit"` |
| `"rename"` | 未传 | `rename` | `"explicit"` |
| `"overwrite"` | 未传 | `overwrite` | `"explicit"` |
| 未传 | `true` | `overwrite`（后续仍校验仅 file） | `"explicit-alias"` |
| 未传 | `false` | `fail`（显式非覆盖，覆盖配置默认 overwrite/rename） | `"explicit-alias"` |
| `"overwrite"` | `true` | `overwrite`（一致） | `"explicit"` |
| `"fail"` | `false` | `fail`（一致） | `"explicit"` |
| `"rename"` | `false` | `rename`（一致，不覆盖） | `"explicit"` |
| `"fail"` | `true` | **`CONFLICTING_PARAMS`** | — |
| `"rename"` | `true` | **`CONFLICTING_PARAMS`** | — |
| `"overwrite"` | `false` | **`CONFLICTING_PARAMS`** | — |
| 非法值/类型 | 任意 | `INVALID_ARGUMENT` | — |

- **显式 `onConflict` 优先级最高**（不被配置覆盖）；`overwrite` 是显式别名；**用户显式传入 fail 与系统默认 fail 必须可区分**（`source="explicit"`/`"explicit-alias"` vs `"default"`/`"config"`），记录于 TaskRecord/结果/日志；显式 fail 遇到 `overwrite:true` 拒绝，而系统默认 fail 在仅传 `overwrite:true` 时被该显式选择替换为 overwrite（无矛盾）。不提供全局 `compat.legacyDefaults`。

## 4. 产物类型与冲突策略（R1 / R3）

| artifactType | 判定（按实际输出，不按工具名） | 允许策略 | 目标已存在时行为 |
| --- | --- | --- | --- |
| `file` | 单个普通文件输出 | `fail / rename / overwrite` | fail → `DESTINATION_EXISTS`（建议 rename/overwrite）；rename → 新名；overwrite → 原子替换（拒绝符号链接/目录/重解析点） |
| `directory` | 输出含目录（如 git clone 实际目录） | `fail / rename` | fail → `DESTINATION_EXISTS`（只建议 rename）；rename → 不重名新目录；overwrite → `OVERWRITE_NOT_ALLOWED_FOR_DIRECTORY` |
| `multi_file` | 多个独立文件输出（含 yt-dlp 多输出） | `fail / rename` | 同上（目录型规则） |
| `unknown` | 无法确定输出数量/类型 | `fail / rename`；请求 overwrite 在参数校验阶段拒绝（`OVERWRITE_NOT_ALLOWED_FOR_DIRECTORY`） | 同上 |

- `rename` 命名：保留扩展名，stem 追加 ` (n)`（n 从 1 起）：`a.zip → a (1).zip`、无扩展名 `a → a (1)`；遵守平台长度上限（截断 stem、保留扩展名）、Windows 保留设备名/非法字符/尾点空格、NFC 归一；上限（如 9999）后 `RENAME_EXHAUSTED`。
- **rename 目标在任务开始写入前确定**并登记 `destinationClaim`；并发任务经 TaskStore 单写者队列 + 非终态唯一 claim 不会分到同名；重试沿用同一 `finalPath`/暂存目录；发布时被外部抢占 → `DESTINATION_CREATED_CONCURRENTLY`，不静默改名。
- 目录型/多文件显式 overwrite 一律拒绝并返回清晰错误（不静默降级为 fail/rename）。
- 错误信息要求：`DESTINATION_EXISTS` 必须包含目标路径、目标已存在事实、建议（单文件：`rename`/`overwrite`；目录/多文件：仅 `rename`）；不得自动改名/覆盖。

## 5. 校验（R5 + 补充规则 3/4）

### 5.1 算法注册表

| algo | hex 长度 | weak | 说明 |
| --- | --- | --- | --- |
| `sha256` | 64 | false | 默认推荐算法 |
| `md5` | 32 | true | 仅用户显式指定时可用；结果 `weakAlgo:true`、文档标注不推荐安全敏感场景 |

首批仅这两种；`checksum.js` 提供注册接口（未来 SHA-512/BLAKE3 可扩展，不在 Phase 0 实现）。输入严格校验：算法名合法（大小写归一）、hex 长度精确、纯十六进制（允许大小写输入，输出小写）、去首尾空白；非法 → `INVALID_CHECKSUM`/`UNSUPPORTED_CHECKSUM_ALGO`。

### 5.2 信任等级（不能仅凭 HTTPS 认定上游哈希可信）

| trustLevel / expectedSource | 含义 | 可产生 `verified:true` |
| --- | --- | --- |
| `request` | 用户显式提供并严格校验的预期哈希（`checksum`/`sha256`） | 是（比对匹配时） |
| `upstream_official` | **官方信任白名单来自核心内部可信配置（trustPolicy）**：只能由核心从可信本地配置或代码内置受信默认值加载；**不是外部请求参数，不是适配器可以自行提供/覆盖的配置**；下载请求、远端响应头/页面/元数据、适配器或下载来源不能自行声明/覆盖官方身份或信任等级。适配器只提交 provenance 事实（来源 id/主机/API/TLS 校验结果/精确产物绑定/获取时间/字段位置），由核心 policy 对照内部 trustPolicy 判定；须通过正确 TLS 校验（不跳过/不接受降级/非白名单重定向）+ 精确产物绑定 | 是（比对匹配时） |
| `upstream_unverified` | 普通网页/任意 URL/非白名单镜像/仅 HTTPS 但没有官方来源绑定等 | **否**；只可展示/诊断，不当作预期哈希 |
| `none` | 无预期 | 否 |

- **HTTPS 本身不等于可信**；无法确认官方来源/精确产物绑定、来源不在可信配置白名单、或由下载来源/适配器自行声称官方身份/信任等级的 hash 一律 `upstream_unverified`，不用于声明校验成功。**trustPolicy 只由核心内部从可信本地配置或代码内置受信默认值加载**：它不是外部请求参数（工具/API schema 不接受），不是适配器能提供或覆盖的配置；绝不从下载请求参数、远端响应/页面/元数据或适配器配置读取/合并。适配器只能提供 provenance 事实，信任等级由核心 policy 对照内部 trustPolicy 判定，适配器不得自报/写入 `trustLevel`/`official`。
- `verify` 语义：请求/可信上游有预期 → 必校验；默认 `on-demand` 且无可信预期 → 不计算哈希（`status:"not_requested"`、`verified:false`）；`verify:"always"` 且无可信预期 → 计算默认 sha256（`status:"computed"`、`verified:false`，并在消息/字段明确“缺少可信预期哈希，无法完成预期哈希验证”）；`status:"size_only"` 永不 `verified`；不匹配 → 任务 `failed`（`CHECKSUM_MISMATCH`），不发布、不报成功。
- 流式哈希：Phase 1 实现对任务暂存文件用流式读取/写入（例如 `createReadStream/createHash` 或下载时增量 hash），不得把整个文件读入内存；Phase 0 仅纯函数策略（算法规格/计划/比较/格式化），不做文件 IO。
- `reverify:true`：只对已有 completed 任务的当前最终文件重新计算摘要并与可信预期比对，不下载/不重新发布/不创建新任务；**校验前、校验后都必须取得可靠文件身份**：同一只读句柄 `fstat` + 路径 `lstat` 一致（`handleMatchesPath`），presence=regular_file、reliable、fileIdAvailable、changeTimeAvailable（记录平台可靠支持的额外变更时间如 ctime），size/mtimeMs/fileId/changeTimeMs 前后全部一致；期间任一变化 → `ARTIFACT_CHANGED_DURING_VERIFICATION`、`verification.status="unverified"`，绝不 `verified:true`；无法可靠确认未变化/身份或 changeTime 不可得/句柄与路径不一致 → fail closed `ARTIFACT_IDENTITY_UNAVAILABLE`（status unverified，不 verified）；仅 Phase 1 实现要求，Phase 0 不实现文件锁或真实校验链路；**D1：`reverify:true` 不因复用 TTL 过期/`reuseCompleted:false`/`completedAt` 缺失而转为新建/下载，TTL 只限制快速复用、不延长；与 `force:true` 或 `refreshBaseline:true` 同时出现 → `CONFLICTING_PARAMS` 拒绝**；详见 TASK-LIFECYCLE 第 4.2 节。

### 5.3 校验结果结构（与 artifact 身份观测分离）

```json
{
  "verified": false,
  "verification": {
    "status": "not_requested | computed | verified | mismatch | size_only | unverified",
    "algo": "sha256 | md5 | null",
    "expected": "hex | null",
    "actual": "hex | null",
    "expectedSource": "request | upstream_official | upstream_unverified | null",
    "trustLevel": "request | upstream_official | upstream_unverified | none",
    "weakAlgo": false,
    "verifiedAt": "ISO8601 | null"
  },
  "sizeCheck": {
    "status": "ok | mismatch | not_available",
    "expectedBytes": 123,
    "actualBytes": 123
  }
}
```

- 只有 `verification.status="verified"`（且来源可信、比对匹配）时 `verified=true`；`computed/not_requested/unverified/size_only` 永不为 true。
- 结果不得用 `valid` 或类似词暗示文件已通过 SHA-256；文件身份观测见 `artifact`（`TASK-LIFECYCLE` 第 5 节）。

## 6. URL/路径规范化规则（补充规则 6）

- **URL**：`new URL()` 仅用于校验与协议/主机/默认端口/fragment 归一；**保留 pathname 原样、保留查询串原始字节顺序/重复键/编码/签名/过期/token/userinfo**；不排序 query、不删除参数、不重编码签名段、不改变大小写路径；规范化结果与原始 URL 均可在请求记录中对比；签名 URL 查询顺序不同视为不同资源（不合并幂等键）。
- **路径**：Phase 0 纯函数 `canonicalizeDestLexical({dest,destDir,url,platform})` 负责跨平台词法规则（Windows 分隔符/盘符/UNC/长路径前缀/大小写不敏感；POSIX 大小写敏感、分隔符 `/`；不假设 macOS 不敏感）；**符号链接/junction/重解析点解析由 Phase 1 在调用前通过 `realResolve` 完成**并传入规范化结果；不能解析/无权限则 fail closed；路径尾分隔符归一；展示保留 requestedDest；最终组件符号链接/非普通文件由冲突策略拒绝。纯函数不调用 fs，测试通过注入平台/path 实现。

## 7. 幂等复用与参数兼容矩阵（R2/R6）

幂等键 `(sessionId, urlCanonical, destCanonical)`；兼容矩阵完整表见 `TASK-LIFECYCLE.md` 第 3.2 节（scope='active' 的参数比较用于所有非终态任务，包括 interrupted/recovering；completed 比较内容+校验要求+refreshBaseline；`timeoutMs/onConflict` 不参与 completed 复用判定；`executionMode/waitBudgetMs/force/reverify` 为等待/控制参数不入指纹）。**状态分类与占用**：`interrupted` 不是 active 执行态但仍是 `non-terminal`；`non-terminal` 包含 interrupted/recovering，均继续占用 `idempotencyKey` 与 `destinationClaim`；`isActiveState(interrupted)=false`、`isNonTerminalState(interrupted)=true`；只有进入终态（completed/failed/canceled）才原子释放占用。行为摘要：

- 活跃执行态（queued/inspecting/probing/running/verifying）同键兼容 → 复用同一 `taskId`（不创建第二任务/执行器）；参数不一致 → `TASK_PARAMETER_CONFLICT`（返回差异字段与 `taskId`，不静默复用/忽略）。
- **recovering** 同键兼容 → `await_recovery`（返回既有 `taskId`/status recovering，不新建）；不一致 → `TASK_PARAMETER_CONFLICT`；force → `TASK_ALREADY_ACTIVE`。
- **interrupted（尚未恢复）** 同键兼容 → `await_recovery`（返回既有 `taskId`/status interrupted，TaskService 触发/加入恢复，不新建）；不一致 → `TASK_PARAMETER_CONFLICT`；force → `TASK_RECOVERY_PENDING`；不得绕过旧任务直接创建第二个任务。
- completed 同键兼容且文件身份/校验要求/TTL 通过 → 快速复用结果（`reused:true`）；否则不复用 → 新任务（受 `onConflict` 约束）。**`reverify:true` 例外（D1）：只重新校验已有文件，即使 TTL 过期/复用关闭也不得转为新任务/下载；`force:true` 或 `refreshBaseline:true` 与 reverify 冲突 → `CONFLICTING_PARAMS`；参数不兼容 → `TASK_PARAMETER_CONFLICT`，不新建任务。**
- failed/canceled（终态）→ 新任务（终态释放占用）。
- `force:true` → 跳过 completed 复用并创建新任务；**不绕过默认 `onConflict:"fail"` 或显式冲突策略**：目标已存在按 `onConflict` 处理（默认 fail 返回 `DESTINATION_EXISTS`；只有显式 `overwrite:true`/`onConflict:"overwrite"`（仅文件）或 `rename` 才允许对应行为）；同键非终态任务不能绕过：queued/inspecting/probing/running/verifying/recovering → `TASK_ALREADY_ACTIVE`；interrupted → `TASK_RECOVERY_PENDING`。
- `reverify:true` → 只重新验证已有文件，不下载、不建新任务；校验前后身份/changeTime 检查（见 5.2）；**TTL 过期/复用关闭不阻断、不转为 create_new（D1）**；与 `force:true`/`refreshBaseline:true` 冲突返回 `CONFLICTING_PARAMS`（见 4.2/5.3、TASK-LIFECYCLE 4.2）。
- `refreshBaseline:true` → 触发型，纳入兼容；不复用 completed。
- completed 快速身份检查 = `size + mtime + fileId` 三项全部匹配且可靠；fileId 不可得 → 不得快速复用、不得伪造；身份检查≠SHA-256 校验；校验要求不兼容 → 不复用（除非显式 reverify 且预期合法）；TTL 默认 30 天可配/可关闭，过期不删文件且不阻断 reverify；请求要求 `verify:"always"` 时已存 `computed` 不能替代 `verified`。

## 8. 结果 Schema（结构化 + 旧字段兼容）

### 8.1 完成（completed；同步返回或查询/复用结果）

```json
{
  "ok": true,
  "status": "completed",
  "task_id": "uuid",
  "execution_mode": "auto|sync|background",
  "reused": false,
  "reuse": {
    "kind": "active|completed|null",
    "reason": "string",
    "identity_check": "match|mismatch|unavailable|not_checked",
    "reverified": false
  },
  "path": "final absolute path",
  "size": 123,
  "verified": false,
  "verification": { "status": "not_requested", "algo": null, "expected": null, "actual": null, "expectedSource": null, "trustLevel": "none", "weakAlgo": false, "verifiedAt": null },
  "artifact": { "presence": "regular_file", "identityCheck": "match|mismatch|unavailable|not_checked", "checkedAt": "ISO8601" },
  "estimated_seconds": 3.2,
  "duration_ms": 2500,
  "contractVersion": 1
}
```

- 旧字段 `ok, path` 保留；旧 `text` 摘要继续生成（精简；细节不默认进上下文）；旧 `sha256` 仅在计算了 sha256 时出现（`verify:"always"` 或请求 checksum；默认不计算）。`verified` 仅由 `verification.status="verified"` 推出。

### 8.2 受理/进行中/失败（后台与查询）

```json
{ "ok": true, "status": "accepted", "task_id": "uuid", "execution_mode": "background", "estimated_seconds": 120, "confidence": 0.8 }
{ "ok": true, "status": "queued|inspecting|probing|running|verifying|recovering|interrupted", "task_id": "uuid", "progress": { "downloaded": 0, "total": null, "speed_bps": 0 }, "prediction": { "remaining_seconds": null, "confidence": 0 } }
{ "ok": false, "status": "failed", "task_id": "uuid", "error_code": "CHECKSUM_MISMATCH", "retryable": false, "message": "short message", "verification": { "...": "..." } }
```

- 失败不返回 `status:"completed"`；校验不匹配必须 `failed`；`error_code`/`retryable` 见第 9 节；详细 `attempts/tiers` 只存本地事件/诊断，默认不返回。
- `download_status` 旧无参行为保留（系统状态）；后续新增可选 `task_id` 查询单任务/分页列表（Phase 3 实现，不在 Phase 0 代码中）。

## 9. 错误码表（Phase 0 冻结命名；实现按阶段落地）

| 错误码 | 分类 | retryable | 说明 |
| --- | --- | --- | --- |
| `INVALID_ARGUMENT`、`INVALID_URL`、`CONFLICTING_PARAMS`、`WAIT_BUDGET_TOO_LARGE` | 参数 | false | 参数非法/矛盾/等待预算超上限 |
| `INVALID_CHECKSUM`、`UNSUPPORTED_CHECKSUM_ALGO`、`CHECKSUM_REQUIRED` | 校验参数 | false | 格式/长度/hex/算法不支持；reverify 无可信预期 |
| `OVERWRITE_NOT_ALLOWED_FOR_DIRECTORY` | 策略 | false | 目录/多文件/unknown 禁止 overwrite（建议 rename） |
| `DESTINATION_EXISTS`、`DESTINATION_DENIED`、`RENAME_EXHAUSTED` | 目标 | false | 目标已存在（含建议）/路径安全拒绝/改名耗尽 |
| `DESTINATION_BUSY`、`DESTINATION_CREATED_CONCURRENTLY` | 并发 | true | 目标被活跃任务声明/发布时被外部抢占 |
| `TASK_NOT_FOUND`、`TASK_PARAMETER_CONFLICT`、`TASK_ALREADY_ACTIVE`、`TASK_RECOVERY_PENDING`、`TASK_NOT_TERMINAL`、`ARTIFACT_MISSING`、`ARTIFACT_NOT_REGULAR` | 任务/产物 | `TASK_RECOVERY_PENDING` 可重试（true），其余 false | 会话内不存在/参数冲突（含差异字段与 taskId）/活跃冲突/同键任务 interrupted 待恢复不可创建并行新任务/删除非终态/当前文件缺失或非常规 |
| `STALE_VERSION`、`STATE_CONFLICT`、`ILLEGAL_TRANSITION`、`DUPLICATE_TASK_ID`、`DUPLICATE_ACTIVE_KEY`、`DESTINATION_CLAIM_CONFLICT`、`LEASE_OWNED_BY_OTHER`、`LEASE_EXPIRED`、`STORE_BUSY`、`STORE_CORRUPT`、`STORE_IO_ERROR` | TaskStore/并发 | 视情况（`STALE_VERSION`/`STORE_BUSY`/`STORE_IO_ERROR` 可重试；其余 false） | CAS/状态/唯一键/租约/锁/损坏隔离 |
| `REUSE_IDENTITY_MISMATCH`、`REUSE_EXPIRED`、`REUSE_VERIFY_REQUIRED`、`REUSE_VERIFY_FAILED` | 复用 | false | 身份不符或不可用/过期/校验要求不满足（不静默复用） |
| `ARTIFACT_CHANGED_DURING_VERIFICATION`、`ARTIFACT_IDENTITY_UNAVAILABLE` | 产物/校验 | CHANGED 可重试；UNAVAILABLE false | `reverify` 校验期间文件身份变化（含 size/mtime/fileId/changeTime(ctime)/路径句柄不一致；绝不 verified:true）/身份、fileId 或可靠 changeTime 无法获取（fail closed，verification unverified） |
| `NETWORK_UNAVAILABLE`、`SOURCE_CHANGED`、`RANGE_NOT_SUPPORTED`、`SIZE_MISMATCH`、`CHECKSUM_MISMATCH`、`VERIFICATION_UNAVAILABLE` | 传输/校验 | 按错误类型（`NETWORK_UNAVAILABLE`/`SOURCE_CHANGED`/`SIZE_MISMATCH`/`CHECKSUM_MISMATCH` 可重试；`RANGE_NOT_SUPPORTED` false 或以从头重下策略处理；`VERIFICATION_UNAVAILABLE` false） | 失败不得伪报成功/verified；换路策略后续阶段 |
| `TIMEOUT`、`CANCELED`、`RESOURCE_LIMIT`、`ENGINE_UNAVAILABLE`、`UNSUPPORTED_SOURCE` | 任务/执行 | `TIMEOUT`/`RESOURCE_LIMIT` 可重试；`CANCELED` false；引擎/来源按情况 | 任务超时（timeoutMs）/取消/资源限制/引擎/来源不支持 |

- 错误对象：`{code, message?, retryable, details?}`；`message` 简短；路径/URL 脱敏（敏感 query/token 不入默认结果/日志）；详细诊断只在本地/按权限查看。旧版返回的 `reason/error` 文本保留兼容映射。

## 10. 插件 ↔ 内核 CLI/JSON 契约（版本化，后续实现）

- 现有 `bin/dl.js`：`dl <url> [--dest P] [--sha256 H] [--timeout MS] [--mode ...] [--special ...] [--refresh] [--no-mirrors] [--status] [--baseline] [--probe URL] [--result FILE]`；退出码 0/1/2；JSON 输出。**Phase 0 不改其运行代码**；后续版本保留旧参数/字段（只增不改）。
- 新增（Phase 1/2 实施）：`--capabilities` 返回 `{name, version, contractVersion, features[], limits{}}`；结果顶层 `contractVersion`；插件启动/首次调用校验内核 `contractVersion` 支持范围，不兼容返回 `INCOMPATIBLE_KERNEL` 与修复指引（明确错误，不静默）。
- 权限继续通过宿主/环境变量上限传递；核心不把 DSH 字段写入公共契约。`DL_HOST_MODE/DL_HOST_ROOTS/DSH_PERMISSION_MODE/DSH_WORKSPACE_ROOT/DL_ALLOWED_DEST_ROOTS` 兼容保留（后续阶段迁移前不变）。
- 版本兼容矩阵记录于发布说明/README：插件版本 ↔ 内核版本范围；DSH `engines.dsh` 升级时同步更新（既有风险）。
- 统一任务契约（内部）：请求含 `sessionId/url/dest/onConflict/overwrite/checksum/sha256/verify/executionMode/waitBudgetMs/timeoutMs/special/mirrors/refreshBaseline/force/reverify`；响应/事件结构见第 8 节；错误码见第 9 节；TaskStore 见 ARCHITECTURE 第 7 节。

## 11. DSH 适配层边界

- DSH 插件仓库保留工具注册/`sandboxPolicy`/webServer 端点/`client/client.js` 面板/`cordis.patch.yml`/`market/index.json`；市场索引继续随插件仓库发布与维护（D1）。
- 工具侧 `sessionId` 从宿主会话取（现有 `sessionIdOf`）；面板会话隔离与切换收起需先验证宿主 HTTP/客户端会话 API（R7 前置，未验证前不能实现/宣称）。
- 面板数据接口旧字段（`ok/tasks/active/now`）后续保持兼容，新增字段只增不删。


---

# 文档四：PREDICTION-ENGINE

# PREDICTION-ENGINE — 下载耗时预测与同步/异步分流设计（Phase 0 修订稿）

> 版本：Phase 0 设计修订稿（2026-12-24）  
> 状态：**仅设计文档；Phase 0 不实现任何预测/EWMA/调度代码**。  
> 配套：`ARCHITECTURE.md` / `TASK-LIFECYCLE.md` / `API-CONTRACT.md`。  
> 实施边界（R8）：Phase 0 只冻结模型、接口与配置契约；预测引擎的具体实现（含 EWMA/评分/熔断/动态换线）安排在 Phase 2 性能阶段逐步落地，Phase 1 只使用最保守的占位/基础策略（无足够数据时默认 background 或由等待预算决定），不得提前增加 Phase 0 复杂度。

## 1. 目标与原则

- AI Agent 只调用统一入口，不自行判断同步/异步；系统依据**预计总耗时、置信度、调用等待预算**决定同步等待或后台继续。
- 同步与异步是同一任务的不同等待方式：**同一 `task_id`、同一 Worker、同一暂存文件、同一执行器**；等待预算耗尽返回 accepted，不取消/不重启/不重下。
- 先采用可解释、可维护的统计方法（EWMA/分组历史/简单启发式），不引入机器学习。
- 预测是决策辅助而非安全边界；不确定时保守（后台/短探测/默认值），不得虚报耗时/指标。

## 2. 计时模型与单位

```text
T_download = S_remaining / V_effective
T_total    = T_init + T_download + T_verify + T_retry_expected
```

- `S_remaining`：预计剩余字节数（`total - downloaded`）；total 未知时置信度低，先用已观测字节/时间外推，并在 inspect/响应头补齐 total 后重估。
- `V_effective`：有效速度（内部统一 **bytes/s**；现有内核报告 kbps 为 KiB/s，转换 `bytes_per_sec = kbps * 1024`，契约文档/代码注释明确单位，避免混淆）。
- `T_init`：引擎启动、DNS/TLS/连接建立、首字节等待、本地初始化开销；由探测的初始化延迟 + 分组历史 EWMA/中位数估计。
- `T_verify`：仅当本次需要完整性校验时计入：读取/hash 吞吐历史 + 固定开销；无校验需求（默认 on-demand 且无预期哈希）为 0；不得默认把总是计算 sha256 的旧实现成本混入（默认不计算）。
- `T_retry_expected`：按分组历史可重试错误率 × 典型单次尝试耗时估算，受执行超时上限约束；无数据时保守取 0 或配置默认，并降低置信度。

## 3. 有效速度预测（EWMA）

### 3.1 分组与样本

- 分组键：`(domain 近似 eTLD+1, routeId=stack+proxy, adapter, mode, proxyState)`；不把不同来源/代理状态数据混在一起；域名先不做完整 Public Suffix 解析（记录局限，后续可用可靠库）；未知/新分组用中性先验。
- 样本来源（Phase 2 实装）：
  - 本轮 inspect/probe：每条候选的 kbps/ms/total、连接延迟；
  - 下载过程滑动窗口速度（按字节/时间加权，必要时剔除停顿段）；
  - 任务终态实际 bytes/duration/kbps/route/error；
  - 既有 `baseline.<mode>.json` 可作为冷启动/初始统计输入（legacy 兼容读取）。
- 存储：内存 + `stats/routes.json`（原子写、节流写；写失败不影响下载任务；损坏时降级为空并隔离）。

### 3.2 公式

```text
V_now  = EWMA_bytes_per_sec(current task sliding window, alpha_now)
V_hist = EWMA_bytes_per_sec(grouped historical samples, alpha_hist)
V_effective = clamp(w_now * V_now + w_hist * V_hist, v_min, v_max)
```

- EWMA：`V_t = alpha * v_t + (1 - alpha) * V_(t-1)`；建议初始 `alpha_now≈0.2–0.3`，`alpha_hist≈0.1–0.2`，可配置，需用真实回放校准。
- 冷启动（无历史）：`V_effective` 取本轮 probe kbps（或无则 baseline 该 route/类别的 kbps）；无任何数据时置信度低并倾向后台。
- 权重 `w_now/w_hist` 随样本数、置信度调整（例如样本少时更依赖 probe/基准；下载中样本足够时更依赖 V_now）；给出可解释的输入字段，便于调试。
- 稳定性/变异系数（Phase 2 统计）：历史样本 CV 或中断率影响置信度与保守系数（如 `V_effective` 乘以保守因子）。

## 4. 置信度

```text
confidence = f(sampleCount, speedCV, totalKnown, recentSwitches, sourceType, agent/route availability)
→ 0..1（或 low/medium/high + 数值）
```

- 影响因素：样本量、速度变异系数/中断率、`total` 是否已知、是否刚发生换线/重试、数据来源（本轮实测 > 历史 > 基准 > 中性默认）、预测时间是否接近阈值。
- 缺数据/低置信度（例如 <0.3）：不得以短耗时预测直接 sync；倾向短探测后仍不确定则 background。
- 置信度需校准（validation：预测区间覆盖率），不凭感觉定阈值。

## 5. 同步/异步决策

### 5.1 参数与语义

- `executionMode`：`auto`（默认）/`sync`/`background`；入参校验在 API-CONTRACT。
- `waitBudgetMs`：调用方等待预算（默认建议 30000ms 可配置）；`timeoutMs`：任务执行超时（默认 600000ms）；二者独立（TASK-LIFECYCLE 第 7 节）。工具注册的静态超时必须覆盖 `waitBudgetMs` 最大值+收尾余量；等待预算耗尽不得影响任务继续执行。
- 决策输入还包含“MCP/宿主调用剩余等待预算”（由适配器传入；若未知则用 `waitBudgetMs` 作为上限），不得用任务执行超时代替等待预算。

### 5.2 初始阈值策略（可配置）

| 预计总耗时 T_total（秒） | 初始策略（auto） |
| --- | --- |
| 0–15（`config.prediction.syncMaxSeconds` 默认 15） | 倾向同步：需 `confidence ≥ config.prediction.minConfidenceForSync` 且 `waitBudgetMs` 覆盖 `T_total + config.prediction.safetyMarginSeconds` |
| 15–45（`config.prediction.asyncMinSeconds` 默认 45） | 弹性：置信度高且等待预算覆盖→sync；否则 background |
| >45 | 倾向后台（返回 accepted + task_id） |
| 无法可靠预测（total 未知/样本不足/置信度低） | 先做短探测（在等待预算/任务超时内）；仍不确定 → background |

- 阈值/最小置信度/安全余量全部配置化，不硬编码；**D3 统一配置 schema：全部预测相关配置位于 `config.prediction.*`**（`syncMaxSeconds`、`asyncMinSeconds`、`minConfidenceForSync`、`safetyMarginSeconds` 等），`waitBudgetMs`/`timeoutMs`/`limits`/`clampWaitBudget` 保持在顶层；“预计时间短但置信度低 → 倾向后台”，“预计时间接近阈值 → 结合剩余等待预算”。
- **D6 零等待预算边界**：用户明确 `sync` 时始终为 decision wait，`waitBudgetMs=0` 时 `effectiveWaitBudgetMs=0`（上层不等待，直接返回 `accepted` + 同一 `task_id`，任务继续、不取消/不重启）；`background` 立即 accepted；`auto` 在 `waitBudgetMs=0` 时直接 `decision:background, reason:zero_wait_budget`（立即 accepted，不做估算/置信度判定），其余用上表/接口实现。
- `sync→background` 不变量：不创建新任务/新 `task_id`、不重启 Worker、不丢弃已有进度/暂存文件、不重复下载/启动第二执行器；只是调用方停止等待并收到 accepted（TASK-LIFECYCLE/ARCHITECTURE 约束）。

### 5.3 动态重估

- Worker 在下载过程中按进度事件（如每 1–2s 或进度变化阈值）更新 `V_now` 与 `prediction.remaining_seconds/confidence`，写入任务记录/事件（本地）。
- 当 ETA 明显偏离初始预测（超过配置比例）或置信度显著变化时记录事件；**只影响等待者后续决策/展示，不改变 task_id/执行器/暂存路径**；若等待者预算已到期，任务继续后台执行无需通知调用方；结果通过后续查询/退避获取。
- 预测与实际对比数据落盘用于后续校准（Phase 2）。

## 6. 初始配置项（Phase 0 文档冻结名称/默认参考；实现阶段压测校准）

| 配置 | 初始参考值 | 说明 |
| --- | --- | --- |
| `prediction.enabled` | true（Phase 2 生效；Phase 1 可仅接口） | 关闭时降级为保守策略（或按 executionMode/wait 预算） |
| `prediction.syncMaxSeconds` | 15 | 短耗时同步倾向阈值（可配置，不是硬编码） |
| `prediction.asyncMinSeconds` | 45 | 长耗时后台倾向阈值（可配置） |
| `prediction.minConfidenceForSync` | 建议 0.7（待校准） | 同步所需最低置信度 |
| `waitBudgetMs` | 30000（可配置） | 调用方等待预算默认值（顶层键）；工具上限需 ≥该值 + 余量 |
| `timeoutMs`（任务） | 600000 | 任务执行超时默认值（顶层键，与等待预算分离） |
| `prediction.ewmaAlphaNow` | 0.25（待校准） | 当前任务速度 EWMA |
| `prediction.ewmaAlphaHistory` | 0.15（待校准） | 历史速度 EWMA |
| `prediction.statsHalfLifeDays` | 7 | 分组样本时间衰减（Phase 2） |
| `prediction.verifyBytesPerSecEstimate` | 实测/历史校准，初始保守值 | 校验耗时估算（仅需校验时计入）；不编造性能提升 |
| `prediction.retryOverheadEstimate` | 按历史可重试错误率估算；无数据为 0/保守 | `T_retry_expected` |
| `prediction.safetyMarginSeconds` | 可配置（如 2s），默认 0 | 预测等待预算安全余量（秒；换算毫秒向上取整）；旧 `safetyMarginMs` 不属于 schema |
| `prediction.lowSpeedRatio` / `prediction.lowSpeedSeconds` | 0.5 / 15（Phase 2，动态换线用） | 仅设计预留，Phase 0 不实现 |

- 时长单位在配置/文档/代码中统一：对外工具参数秒 vs 毫秒需明确字段名（`*Ms` 一律毫秒；`*Seconds` 秒）；内部计算统一 bytes/s 与秒。

## 7. 预测器接口（Phase 0 仅文档/后续实现）

- 纯函数式接口草案（Phase 2 实现；Phase 0 不写代码）：
  `estimate({totalBytes, downloadedBytes, probe:{kbps, ms}, history:{ewmaBytesPerSec, samples, cv, successRate, avgInitMs, verifyBytesPerSec}, route, mode, adapter, proxyState, retryStats, config, now}) → {totalSeconds, remainingSeconds, confidence, inputsUsed, model:"ewma-v1"}`
- 不读文件/网络/系统时钟（时间/样本入参），便于单测与回放；结果可解释（字段 inputsUsed）。
- Phase 1 可用同一接口的保守实现（仅 total/probe/历史基准或固定默认，低置信度）；**EWMA/路由评分/熔断/动态换线等统一留到 Phase 2**（按 R8 特别要求，不提前膨胀 Phase 0/1）。

## 8. 验证与指标（不虚报）

- 离线回放历史/仿真样本，按来源、文件大小、网络环境、线路、引擎分组输出：预测误差中位数/P90、置信度校准（预测区间覆盖率）、同步/异步分流混淆矩阵、误超时率、不必要后台化比例、预测与实际线路对比。
- 方案文档的目标（如误差中位数 ≤20%、分流准确率 ≥90%）仅作为验收目标；在拿到真实数据前**不宣称达到任何数值指标**；验收报告须给样本量与分布。
- 故障/边界测试：total 未知、速度骤降/波动、中途换线、重试、校验耗时、等待预算极小/极大、后台任务跨工具调用存活（同宿主 D3）、预算到期后同 task_id 继续、同步→后台不重下/不重复进程。

## 9. 风险与边界

- 速度预测天然不精确：冷启动/流量突发/代理切换/服务器限速；保守策略与置信度、可配置阈值缓解；不确定优先后台，不让调用超时。
- 不能把任务执行 `timeoutMs` 当成调用等待预算；也不能用等待预算取消任务（除非调用方显式 cancel）。
- D3 边界：宿主退出时同宿主 Worker 终止并持久化中断；预测/分流不承诺宿主退出后继续下载；重启后由恢复流程处理（可续传则续，否则失败/重来）。
- Phase 0 只文档，不实现预测/EWMA/调度代码；Phase 1/2 实施顺序按 R8。

