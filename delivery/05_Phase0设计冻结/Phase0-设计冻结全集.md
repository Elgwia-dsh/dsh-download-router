# Phase 0 设计冻结全集（合并文档 · D1–D6 修订版）

> 修订日期：2026-12-24  
> 状态：**已实施 Phase 0，并按舰长决定完成 D1–D6 冲突修订；冻结文档状态已同步（2026-12-24）；当前等待确认后进入 Phase 1**。  
> 本版修订：D1 reverify/TTL 解耦；D2 recover 跳过规则与原子迁移；D3 预测配置统一 `config.prediction.*`；D4 终态白名单含 result；D5 错误码补齐 39 个；D6 waitBudgetMs=0 的 sync/auto 边界。另同步修正 Policy 两处实现偏差（原始 URL path 保留、verify always 不接受 computed）与测试缺口。  
> 文档收尾：修正 01–06 的状态头/标题、06 的提交与实际测试数量表述；技术规则正文不变。  
> 本文件把 7 份交付物合并为单一文档；正文保持各分册当前版本。

## 目录

1. 【01】四份完整设计文档合并档案（ARCHITECTURE / TASK-LIFECYCLE / API-CONTRACT / PREDICTION-ENGINE）
2. 【02】五个 Policy 模块接口（conflict / checksum / idempotency / timeouts / errors）
3. 【03】TaskStore 七方法完整接口定义与状态迁移表
4. 【04】MemoryTaskStore 测试夹具要求 + C01–C14 十四类契约测试
5. 【05】每个测试类别的目标、文件与验收断言
6. 【06】Phase 0 文件清单与实施核对
7. 【00】全部规则与文档位置对照

---

<!-- ===== 第 1 部分：原 01_Phase0设计冻结档案.md ===== -->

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

---

<!-- ===== 第 2 部分：原 02_Policy模块接口冻结.md ===== -->

# 02 — 五个 Policy 模块接口冻结（Phase 0 · 已实现）

> 状态：**已冻结并完成 D1–D6 修订（2026-12-24）；Phase 0 已实现五个纯策略模块（零 I/O/网络/真实时钟）；不包含 Phase 1 生产服务**。  
> 位置（Phase 0 已新增）：`download-router/lib/policy/{conflict,checksum,idempotency,timeouts,errors}.js`。  
> 通用约定：纯 ESM、零 I/O、零网络、零真实时钟/随机依赖；预期内的参数/校验失败返回 `{ok:false, error:{code, message, details?}}`，不抛异常；成功返回 `{ok:true, ...}`。错误码必须在 `errors.js` 注册。所有函数输入不修改（不 mutate）。

## 1. `errors.js`（错误码常量与元数据）

导出：

```js
export const ERROR_CODES = Object.freeze({
  INVALID_ARGUMENT: { category: 'argument', retryable: false },
  INVALID_URL: { category: 'argument', retryable: false },
  CONFLICTING_PARAMS: { category: 'argument', retryable: false },
  WAIT_BUDGET_TOO_LARGE: { category: 'argument', retryable: false },
  INVALID_CHECKSUM: { category: 'checksum', retryable: false },
  UNSUPPORTED_CHECKSUM_ALGO: { category: 'checksum', retryable: false },
  CHECKSUM_REQUIRED: { category: 'checksum', retryable: false },
  OVERWRITE_NOT_ALLOWED_FOR_DIRECTORY: { category: 'conflict', retryable: false },
  DESTINATION_EXISTS: { category: 'conflict', retryable: false },
  DESTINATION_DENIED: { category: 'security', retryable: false },
  DESTINATION_BUSY: { category: 'conflict', retryable: true },
  DESTINATION_CREATED_CONCURRENTLY: { category: 'conflict', retryable: true },
  RENAME_EXHAUSTED: { category: 'conflict', retryable: false },
  TASK_PARAMETER_CONFLICT: { category: 'task', retryable: false },
  TASK_ALREADY_ACTIVE: { category: 'task', retryable: false },
  TASK_RECOVERY_PENDING: { category: 'task', retryable: true },
  TASK_NOT_FOUND: { category: 'task', retryable: false },
  TASK_NOT_TERMINAL: { category: 'task', retryable: false },
  ARTIFACT_MISSING: { category: 'artifact', retryable: false },
  ARTIFACT_NOT_REGULAR: { category: 'artifact', retryable: false },
  ARTIFACT_IDENTITY_UNAVAILABLE: { category: 'artifact', retryable: false },
  ARTIFACT_CHANGED_DURING_VERIFICATION: { category: 'artifact', retryable: true },
  REUSE_IDENTITY_MISMATCH: { category: 'reuse', retryable: false },
  REUSE_EXPIRED: { category: 'reuse', retryable: false },
  REUSE_VERIFY_REQUIRED: { category: 'reuse', retryable: false },
  REUSE_VERIFY_FAILED: { category: 'reuse', retryable: false },
  CHECKSUM_MISMATCH: { category: 'checksum', retryable: true },
  VERIFICATION_UNAVAILABLE: { category: 'checksum', retryable: false },
  // TaskStore / 存储 / 生命周期相关错误码（完整清单见 API-CONTRACT 第 9 节）：
  STALE_VERSION: { category: 'store', retryable: true },
  STATE_CONFLICT: { category: 'store', retryable: false },
  ILLEGAL_TRANSITION: { category: 'store', retryable: false },
  DUPLICATE_TASK_ID: { category: 'store', retryable: false },
  DUPLICATE_ACTIVE_KEY: { category: 'store', retryable: false },
  DESTINATION_CLAIM_CONFLICT: { category: 'store', retryable: false },
  LEASE_OWNED_BY_OTHER: { category: 'store', retryable: false },
  LEASE_EXPIRED: { category: 'store', retryable: false },
  STORE_BUSY: { category: 'store', retryable: true },
  STORE_CORRUPT: { category: 'store', retryable: false },
  STORE_IO_ERROR: { category: 'store', retryable: true }
  // 传输/调度等后续阶段错误码在 API-CONTRACT 第 9 节登记
});
export function makeError(code, message, details) → {ok:false, error:{code, message, details?}}  // 从表取 retryable/category
export function isErrorCode(code) → boolean
```

- `category`/`retryable` 与 API-CONTRACT 第 9 节一致；新增/修改错误码须同步四份文档与契约测试。

## 2. `conflict.js`（文件/目录冲突纯函数）

依赖：`node:path` 的 `win32`/`posix`（按注入 platform 选择）和 `errors.js`；不调 fs。

### 2.1 `resolveConflictRequest(input)`

- 输入：`{ onConflict?: 'fail'|'rename'|'overwrite', overwrite?: boolean, configDefault?: 'fail'|'rename'|'overwrite' }`（字段可为 undefined；来自请求/已加载可信配置；undefined 表示未传）。
- 输出：`{ ok:true, policy:'fail'|'rename'|'overwrite', source:'explicit'|'explicit-alias'|'config'|'default' }` 或错误。
- 规则（与 API-CONTRACT `3 表一致）：
  - 显式 `onConflict` 优先；`overwrite` 为显式布尔别名（true→overwrite，false→fail）；两者同时存在时只允许一致组合（overwrite+fail / rename+fail / overwrite+overwrite / fail+false / rename+false 等按表），矛盾→`CONFLICTING_PARAMS`；
  - 两者都未传：使用 `configDefault`（source=`"config"`），未配置则 `"fail"`（source=`"default"`，与用户显式 fail 区分）；
  - 非法枚举/非布尔→`INVALID_ARGUMENT`。
- 必测：显式 vs 默认区分；overwrite:false 覆盖配置默认 rename/overwrite；矛盾组合拒绝；一致组合接受；非法输入。

### 2.2 `classifyArtifactType({ outputs })`

- 输入：`{ outputs: Array<{ kind:'file'|'directory'|'other'|'unknown', path?: string }> }`（来自适配器 inspect 或实际输出集合，不是工具名）。
- 输出：`{ ok:true, type:'file'|'directory'|'multi_file'|'unknown' }` 或 `{ok:false,error}`（outputs 非数组→`INVALID_ARGUMENT`）。
- 规则：空数组或含 `unknown`/`other` 且不足以判定→`unknown`；含至少一个 `directory`→`directory`；无目录但 `file` 数量≥2→`multi_file`；恰好 1 个 `file`→`file`。
- 必测：单文件、单目录、多文件、混合目录+文件、空/未知、不得因工具名推断（接口本身无工具名字段）。

### 2.3 `validatePolicyForArtifact({ policy, artifactType })`

- 输入：`policy` 已解析枚举；`artifactType` 枚举。
- 输出：`{ok:true}` 或错误对象：目录/多文件/unknown + overwrite → `{code:'OVERWRITE_NOT_ALLOWED_FOR_DIRECTORY', message, details:{artifactType, policy}, suggestions:['rename']}`；非法枚举→`INVALID_ARGUMENT`。
- 必测：file×fail/rename/overwrite 通过；directory/multi_file/unknown×overwrite 全部拒绝且建议仅 rename；fail/rename 全类型通过。

### 2.4 `conflictError({ targetPath, artifactType, policy })`

- 输入：目标路径字符串、产物类型、策略（`fail` 或 `overwrite`/`rename` 用于生成建议? 实际用于错误结构；策略合法性由上一函数保证）。
- 输出：`{ code:'DESTINATION_EXISTS', message, details:{ targetPath, artifactType, policy }, suggestions: string[] }`（纯数据，不是 error envelope；供 TaskService 包装）。
- 建议：`artifactType==='file'` → `['rename','overwrite']`（若当前 policy=overwrite 不适用此函数）；否则 → `['rename']`；message 明确包含目标路径已存在事实，不自动改名/覆盖。

### 2.5 `renameCandidate({ originalPath, index, platform })`

- 输入：`originalPath` 非空字符串、`index` 正整数（≥1）、`platform` `'win32'|'posix'`（缺省 `process.platform` 在实现中读取？纯函数应显式传或默认参数，但测试显式注入；默认值不参与计算可接受）。
- 输出：`{ ok:true, path:string }` 或错误（非法 index/path/platform → `INVALID_ARGUMENT`）。
- 规则：连接平台路径实现；保留扩展名；stem 追加 ` (index)`；无扩展名/点文件处理；Windows 保留设备名/非法字符/末尾点空格/NFC 与长度上限（截断 stem、保留后缀与扩展名）；POSIX 按字节/常见限制；不检查文件存在（由调用方 exists 回调/Phase 1 检查）。
- 必测：`a.zip→a (1).zip`、`a→a (1)`、多点名、隐藏文件、长名、Windows CON/NUL/COM1、非法字符、Unicode、index 非法。

### 2.6 `resolveConflictTarget({ requestedPath, artifactType, policy, exists, platform, maxIndex = 9999 })`

- 输入：`requestedPath`、`artifactType`、`policy`、`exists:(path)=>boolean`（纯测试可注入集合）、`platform`、`maxIndex`。
- 输出：`{ ok:true, finalPath, renamed:boolean, index?:number }` 或错误（`conflictError` 包装/`RENAME_EXHAUSTED`/`OVERWRITE_NOT_ALLOWED_FOR_DIRECTORY`/`INVALID_ARGUMENT`）。
- 规则：策略合法性先校验；`fail`：exists(requested) 为真→`DESTINATION_EXISTS`（含建议），否则最终原路径；`rename`：从 1 到 maxIndex 生成候选，第一个 exists=false 的作为 finalPath（renamed=true，index）；不存在冲突但 rename 策略下仍可选原名？定义：rename 策略始终在已存在时改名；若 requested 不存在，是否保留原名？按“rename 仅在冲突时改名”语义：若 exists(requested) 为假→原名（renamed=false）；存在→首个空闲 ` (n)`；`overwrite`：仅 file，exists 不阻止（最终 requested），非 file→拒绝。
- 必测：文件 fail/rename/overwrite、目录 overwrite 拒绝、目录 rename、exists 恒真耗尽、maxIndex 边界、exists 抛错不吞（由调用方处理或返回错误? 纯函数让错误传播/包装 INVALID_ARGUMENT；定义 exists 异常向上抛属调用错误）。
- 注意：`rename` 最终名须在任务写前确定；函数本身只算候选，由 TaskStore 队列/destinationClaim 保证并发唯一。

### 2.7 `describeExistingTarget({ exists, isFile, isDirectory, isSymbolicLink, isOther })`

- 输入：lstat 观测布尔（可由 Phase 1 提供；纯函数只分类）。
- 输出：`'none'|'file'|'directory'|'symlink'|'other'`（exists=false→none；符号链接优先于目标类型；目录；普通文件；其余 other）。
- 必测：全组合/缺失字段按 unknown→other 保守处理（避免误判可覆盖）。

## 3. `checksum.js`（校验策略与信任判定纯函数）

依赖：`errors.js`；仅内置常量；不调 fs/crypto（实际流式哈希 Phase 1 实现；本模块只处理策略/比较）。

### 3.1 常量与基础

```js
export const CHECKSUM_ALGOS = Object.freeze({
  sha256: { hexLength: 64, weak: false, recommended: true },
  md5: { hexLength: 32, weak: true, recommended: false }
});
```
- 首批仅两种；其他算法→`UNSUPPORTED_CHECKSUM_ALGO`。算法名大小写不敏感归一为小写；预留扩展接口（未来加入 sha512/blake3 只需扩展注册表与测试，本阶段不实现）。

### 3.2 `normalizeChecksum({ checksum?, sha256? })`

- 输入：可选的 `checksum`（string 或 `{algo, value}`）、旧 `sha256`（string）。
- 输出：`{ ok:true, checksum:{ algo:'sha256'|'md5', value:string(lowercase), weakAlgo:boolean } }` 或错误。
- 校验：字符串 `checksum` 默认 algo=sha256；两者同给需规范化相等否则 `CONFLICTING_PARAMS`；对象必须合法字段；value trim 后必须纯 hex 且长度精确匹配（大小写入参允许，输出小写）；未知算法 `UNSUPPORTED_CHECKSUM_ALGO`；其余非法 `INVALID_CHECKSUM`；全空→`INVALID_CHECKSUM`（无预期由调用方选择不传/undefined）。
- 必测：sha256 大小写/64 hex、md5 32 hex/weakAlgo、长度错/非 hex/空/对象缺失/未知算法/别名一致与冲突。

### 3.3 `normalizeVerifyMode({ verify? })`

- 输入：`verify?: 'on-demand'|'always'`。
- 输出：`{ ok:true, mode:'on-demand'|'always' }` 或 `INVALID_ARGUMENT`。
- 默认 `on-demand`；`verify` 不支持 `"none"`（输入 none→`INVALID_ARGUMENT`）。校验存在（checksum 或可信上游）时无论 mode 必校验由 `decideVerificationPlan` 处理。

### 3.4 `isTrustedUpstreamDigest({ digest, trustPolicy })`

- 输入：
  - `digest`：上游摘要候选（来自适配器/inspect）：`{ algo, value, provenance:{ sourceId, host, apiEndpoint?, tlsVerified:boolean, artifactBinding:{...}, fetchedAt, field? } }`；
  - `trustPolicy`：**由核心内部从可信本地配置或代码内置受信默认值加载的白名单策略**；它不是外部请求参数，也不是适配器可以自行提供/覆盖的配置（工具/API schema 不接受 trustPolicy/trustLevel 字段；适配器不参与加载或修改它）：`{ sources: Array<{ id, hosts:string[], apiEndpoints?:string[], requireTls?:true, requiredBindingFields:string[] }> }`。
  - 适配器/inspect 只能提供 `digest` 的 `provenance` 事实，不得直接提供/声明 `trustLevel`、`official` 或 `trustPolicy`；`provenance` 中的自报官方字段一律忽略。
- 输出：`{ ok:true, trusted:boolean, level:'upstream_official'|'upstream_unverified', reason:string }` 或错误（格式非法时 trusted=false 并 reason；trustPolicy 非法→`INVALID_ARGUMENT`）。
- 规则（必须全部满足才 trusted=true）：`provenance.sourceId` 命中 `trustPolicy.sources` 白名单；host 匹配该来源 hosts 模式；若有 apiEndpoint 要求也匹配；`tlsVerified===true`；`artifactBinding` 含 `requiredBindingFields` 中所有字段且非空；algo/value 经 `normalizeChecksum` 合法；**仅 HTTPS 不构成 trusted**；下载请求/远端响应/页面/元数据/下载来源/适配器自报的 `official/trustLevel/trustPolicy` 一律忽略或拒绝；`trustPolicy` 只由核心从可信本地配置/代码内置默认值加载，绝不从请求参数、远端数据或适配器配置读取/合并。
- 必测：白名单命中+全部事实合法→official；仅 tlsVerified 但不在白名单/缺绑定字段/缺 apiEndpoint→unverified；适配器/provenance 添加 `official:true` 或自报 `trustLevel` 不影响（一律忽略）；下载来源提供官方自证不算；trustPolicy 缺失来源→unverified；非法摘要格式→unverified 或错误；对外请求/适配器 schema 不接受 trustPolicy/trustLevel 参数（由 TaskService 内部加载并传给 policy 纯函数）。

### 3.5 `decideVerificationPlan({ checksum?, verify?, upstreamDigest?, trustPolicy? })`

- 输入：规范化前原始或已校验的 checksum/sha256、verify、可选 upstreamDigest（含 provenance）、`trustPolicy`（只由核心内部从可信本地配置/代码内置默认值加载的受信策略，不是外部请求参数，也不由适配器提供/覆盖；纯函数接收它仅为可注入测试）。
- 内部：调用 `normalizeChecksum`/`normalizeVerifyMode`/`isTrustedUpstreamDigest`。
- 输出：`{ ok:true, plan:{ required:boolean, algo:string|null, expected:string|null, expectedSource:'request'|'upstream_official'|null, trustLevel:'request'|'upstream_official'|'upstream_unverified'|'none', weakAlgo:boolean, computeDigest:boolean, note?:string } }` 或错误。
- 规则：
  - 请求 checksum 存在：`required=true`、source=request、algo/expected 来自请求、computeDigest=true；即使 verify=on-demand 也必须校验；
  - 无请求 checksum 但 upstreamDigest 经 trustPolicy 判定 official：required=true、source=upstream_official、computeDigest=true；
  - 无请求 checksum 且 upstream 不 trusted（或未提供）：请求要求？verify=always → `computeDigest=true`、`required=false`（无预期哈希，只能计算摘要，`note` 说明无法完成预期校验；`trustLevel` 为 `upstream_unverified`（若提供了不信任的 upstream）或 `none`）；verify=on-demand → computeDigest=false、required=false、note 可选；`status` 由格式化阶段映射为 not_requested/computed；
  - 请求 checksum 非法→对应错误（不降级忽略）；校验计划不读取下载来源的“官方”声明。
- 必测：全部组合矩阵；always 无预期 computeDigest true but not verified；upstream 仅 official 才 required；trustPolicy 白名单缺失等；upstreamDigest 非可信仅记录不覆盖请求 checksum。

### 3.6 `compareDigest({ algo, expected, actual })`

- 输入：algo、expected、actual（hex 字符串；actual 由 Phase 1 流式计算或摘要字符）。
- 输出：`{ ok:true, match:boolean, status:'verified'|'mismatch', weakAlgo:boolean }` 或错误（算法不支持/格式非法→`INVALID_CHECKSUM`/`UNSUPPORTED_CHECKSUM_ALGO`）。
- 规则：规范化 hex 小写；长度校验；使用常数时间比较（实现用 timingSafeEqual 等效纯算法或按规范实现；保持纯函数不依赖 Node crypto 可自实现逐字符等时；Phase 1 可用内置）；不匹配→status mismatch，绝不抛成成功。

### 3.7 `formatVerification({ algo?, expected?, actual?, status, expectedSource?, trustLevel?, weakAlgo?, verifiedAt? })`

- 输入：校验状态与元数据。
- 输出：`{ verified:boolean, verification:{ status, algo, expected, actual, expectedSource, trustLevel, weakAlgo, verifiedAt } }`。
- 规则：仅 `status==='verified'` 且 `expectedSource==='request'` 或 `trustLevel==='upstream_official'`（与预期来源一致）且 `expected!==null` 且 `actual!==null` 且已 match 才 `verified=true`；`computed/not_requested/size_only/unverified/mismatch` 一律 `verified=false`；保留 algo/expected/actual 可观测字段（脱敏按其它层；哈希本身可展示）；weakAlgo 显式标注；不引入 `valid`。**若输入 `status==='verified'` 但 `expected` 与 `actual` 不一致，必须输出 `status:'mismatch'`、`verified:false`（不能只信任传入 status）。**

## 4. `idempotency.js`（规范化、参数兼容、复用决策、身份比较）

依赖：`node:path`(posix/win32)、`errors.js`；不调 fs（symlink realpath/stat 由 Phase 1 适配层注入）。

### 4.1 规范化与键

- `canonicalizeUrl(rawUrl)` → `{ok:true, value:string}` | `{ok:false,error:{code:'INVALID_URL'|'INVALID_ARGUMENT',...}}`：
  - 仅 http/https；用 `new URL` 校验；协议/主机小写、默认端口归一、移除 fragment；**pathname 原样、查询串原始顺序/重复键/编码/signature/expires/token/授权参数全部保留**；不排序 query、不删除任何参数、不重编码签名段、不改变 path 大小写/尾斜杠；userinfo 保留（内部键不对外展示；展示层脱敏）；
  - 输出 value 的构造必须保持原始查询串顺序与内容（实现注意不要用 URLSearchParams.toString() 重排）。
- `canonicalizeDestLexical({ dest?, destDir?, url?, platform })` → `{ok:true, value:string}` | error：
  - 缺省 dest 由 destDir+URL 文件名推导；平台合法值 'win32'|'posix'；
  - Windows：`\`与`/`分隔符归一、盘符/UNC/长路径前缀、大小写不敏感归一；POSIX：仅 `/`、大小写敏感；不假设 macOS 不敏感；
  - 词法规范化不解析符号链接；Phase 1 调用前完成 `realResolve`（最深存在祖先 realpath+junction/重解析点 + 尾段），无法解析/权限失败→`DESTINATION_DENIED` fail closed；最终组件符号链接/非常规由调用层拒绝；
  - 拒绝空/含 NUL/非法字符/相对无法解析路径（`INVALID_ARGUMENT`/`DESTINATION_DENIED` 按层）。
- `buildIdempotencyKey({ sessionId, urlCanonical, destCanonical })` → `{ok:true, key:string}` | error：sessionId 非空精确；key 稳定编码（如带长度前缀拼接或哈希规范化 JSON）；三个任一缺失→`INVALID_ARGUMENT`。
- `isActiveState(state)` / `isTerminalState(state)` / `isNonTerminalState(state)` → boolean：
  - active（执行/恢复进行中）= queued/inspecting/probing/running/verifying/recovering；
  - terminal = completed/failed/canceled；
  - `interrupted` **不是 active 执行状态，但仍是非终态**（可恢复）；`isNonTerminalState(state)` = 所有非终态（active ∪ interrupted），即除 completed/failed/canceled 之外的合法 TaskState；
  - 占用判定（TaskStore.create 的幂等键/目标声明唯一性）必须用 `isNonTerminalState`（包含 interrupted）；未知状态：active/terminal/nonTerminal 均返回 false（保守，非法状态不得被当作可复用/可新建依据）。

### 4.2 参数规范化与兼容

- `normalizeTaskParams({ request, config?, platform? })` → `{ ok:true, key:{sessionId,urlCanonical,destCanonical,idempotencyKey}, content:{special,checksum,mirrors}, execution:{timeoutMs,onConflict,onConflictSource}, verify, refreshBaseline } ` | error：
  - 调用 canonicalizeUrl/DestLexical、resolveConflictRequest（config 默认来自可信配置）、normalizeChecksum（如有）、normalizeVerifyMode；
  - `special` null/空串→null，只允许 `ytdlp`/`git`/null；`mirrors` = request.mirrors ?? config.mirrors ?? true（布尔）；`refreshBaseline` = Boolean(request.refreshBaseline ?? false)；
  - `timeoutMs` 有效正整数（与 timeouts.js 一致；默认 config.timeoutMs ?? 600000）；
  - `onConflict` 保存解析后的 policy 与 source（`onConflictSource`）；
  - `executionMode`/`waitBudgetMs`/`force`/`reverify` 不进入本指纹（由调用层处理）；
  - checksum 不存在→content.checksum=null；verify 默认 on-demand；错误透传并附字段。
- `compareTaskParams({ existing, incoming, scope })` → `{ ok:true, compatible:boolean, differing:string[] }` | error（scope 'active'|'completed'；**scope='active' 用于所有非终态任务的参数兼容比较，包括 recovering 与 interrupted**，名称保留兼容；不要用 isActiveState 决定是否做占用比较）：
  - non-terminal（scope='active'）比较：sessionId/urlCanonical/destCanonical（key 由调用方保证同键，也可再比）、content.special/checksum/mirrors、verify、refreshBaseline、execution.timeoutMs、execution.onConflict（解析后 policy）；
  - completed 比较：content.special/checksum/mirrors、verify、refreshBaseline；**不比较 timeoutMs/onConflict**（已完成无执行/发布动作）；如调用方传入 scope 非法→`INVALID_ARGUMENT`；
  - 规范化等价（hex 大小写、null special、默认值）视为一致；返回所有不同字段名（如 `content.checksum`）。
- `decideReuse({ existing, incoming, now, config, platform })` → `{ ok:true, action:'reuse_active'|'reuse_completed'|'await_recovery'|'param_conflict'|'create_new'|'reject', taskId?, reason, errorCode?, differing? }` | error：
  - existing 为同 `idempotencyKey` 的任务或 null；incoming 为规范化请求（含 `force/reverify/executionMode/waitBudgetMs` 等控制字段）；
  - 分类必须与 TaskStore.create 一致：占用/唯一性看 `isNonTerminalState`（**包含 interrupted 与 recovering**），不是仅看 `isActiveState`；
  - existing queued/inspecting/probing/running/verifying（执行态 active）：参数兼容→reuse_active；不兼容→param_conflict（不新建、不修改参数）；force true→reject（errorCode `TASK_ALREADY_ACTIVE`，reason `task_already_active`）；reverify true→reject（无 completed 可验，`TASK_ALREADY_ACTIVE`/`TASK_NOT_TERMINAL`）；
  - existing recovering：参数兼容→`await_recovery`（taskId=既有 id，reason `task_recovering`）；不兼容→param_conflict；force true→reject（errorCode `TASK_ALREADY_ACTIVE`）；reverify true→reject（无 completed 可验）；**绝不 create_new**；
  - existing interrupted（非 active 执行态但非终态）：参数兼容→`await_recovery`（taskId=既有 id，reason `task_interrupted`；不得绕过旧任务创建第二个任务）；不兼容→param_conflict；force true→reject（errorCode `TASK_RECOVERY_PENDING`，reason `task_recovery_pending`）；reverify true→reject（无 completed 可验）；**绝不 create_new**；
  - existing completed（**D1：reverify 不得因 TTL 变成 create_new/下载**）：
    - 若 `reverify:true`：`force:true` 或 `refreshBaseline:true` 与 reverify 冲突 → action `reject`（reason `conflicting_force_reverify` / `refresh_baseline_not_applicable_for_reverify`，errorCode `CONFLICTING_PARAMS`）；参数不兼容 → action `param_conflict`（reason `parameter_mismatch`，errorCode `TASK_PARAMETER_CONFLICT`）；否则即使 TTL 过期、`reuseCompleted:false`、`completedAt` 缺失也返回 action `reuse_completed`（reason `reverify_candidate`），由上层按 TASK-LIFECYCLE §4.2 对现有文件流式重校验；**绝不 create_new**；
    - reverify 为 false：force true→create_new；refreshBaseline true→create_new；参数不兼容→create_new；TTL 过期/复用关闭→create_new（reason reuse_expired/disabled）；否则 reuse_completed（具体文件身份/校验在 evaluateCompletedReuse；本函数只做状态/参数/TTL 决策）；
  - existing failed/canceled（终态）或无 existing→create_new（终态释放 idempotencyKey/destinationClaim 占用）；
  - 复用 TTL：`config.idempotency?.completedTtlDays ?? 30`；`<=0` 或 config.idempotency?.reuseCompleted===false 视为关闭；`now` 毫秒数；completedAt 缺失→不复用。
- 身份快照与比较辅助（供 reverify/复用调用；纯函数只接收 Phase 1 上层观测快照，不读 fs）：
  - 身份快照统一字段：`{ presence, size, mtimeMs, fileId, reliable, fileIdAvailable, changeTimeAvailable, changeTimeMs?, changeTimeSource?: 'ctimeMs'|'platform-change-time'|'unavailable', handleMatchesPath:boolean, checkedAt }`；`changeTimeMs`/`changeTimeSource` 记录平台可靠支持的额外变更时间（如 ctime，来自同一只读句柄 fstat 与路径 lstat 的一致性观测）。
  - `compareIdentity({ expected, actual })` → `{ ok:true, match:boolean, reasons:string[] }`：快速身份基线为 size/mtimeMs/fileId 三项；任一缺失/不可靠（`reliable!==true` 或 `fileIdAvailable!==true`）→ match=false（reasons `identity_unavailable/fileId_unavailable`，不伪造匹配）；全部相等→true；若双方 `changeTimeAvailable===true` 且 `changeTimeMs` 不同 → match=false（reason `change_time_mismatch`）；changeTime 不可用不用于快速匹配（但 reverify 稳定性检查要求 changeTime 可靠可用，见下）。
  - `evaluateIdentityStability({ before, after })` → `{ ok:true, stable:boolean, reasons:string[] }`（用于 `reverify:true` 前后检查）：前后都必须 `presence==='regular_file'`、`reliable===true`、`fileIdAvailable===true`、`changeTimeAvailable===true`、`handleMatchesPath===true`，且 `size/mtimeMs/fileId/changeTimeMs` 全部相等才 `stable=true`；任一项不可靠/缺失（含 changeTime 不可用、fileId 不可用、句柄与路径不一致）→ `stable=false`，reasons 含 `change_time_unavailable/file_id_unavailable/path_handle_mismatch/identity_unavailable`；任一值不同 → `stable=false`，reasons 含 `changed_during_verification/size_mismatch/mtime_mismatch/file_id_mismatch/change_time_mismatch`。**无法可靠确认未变化必须 fail closed（stable=false → 不得 verified:true）**；禁止用其他属性替代 fileId/changeTime。
- `evaluateCompletedReuse({ task, incoming, fileIdentity, verification, now, config })` → `{ ok:true, eligible:boolean, reason:string, identityCheck:'match'|'mismatch'|'unavailable'|'not_checked', verificationOk:boolean, ttlOk:boolean, requiresReverify:boolean, artifact?:{presence,identityCheck,checkedAt} }` | error：
  - 纯评估：`fileIdentity` 为 Phase 1 上层取得的当前观测（`{presence, size, mtimeMs, fileId, reliable, fileIdAvailable, changeTimeAvailable?, changeTimeMs?, handleMatchesPath?, source, checkedAt}`）；不读 fs；
  - 检查：state completed、内容/校验参数兼容、presence regular_file、identity 三项全匹配且 reliable→identityCheck=match 否则 mismatch/unavailable、not checked→not_checked；非 reverify 快速复用还需 TTL 未过期、force=false、refreshBaseline=false、verificationOk=true；**verificationOk：请求 checksum/verify 要求被已存 verification 满足（具体规则同 TASK-LIFECYCLE 5.3/5.2）；请求要求校验时原记录 `computed/not_requested/unverified/size_only` 不满足；不可忽略新要求**；
  - **reverify=true 专门规则（D1）**：返回 eligible=false、requiresReverify=true；**TTL 是否过期、`reuseCompleted` 是否关闭、`completedAt` 是否缺失、已存 verification 状态、与历史 artifact.identity 的 mismatch 均不阻断 reverify**（reverify 对当前文件重新流式校验，历史身份差异写入 artifact.identityCheck 展示）；失败原因优先级：state 非 completed→`not_completed`；force 或 refreshBaseline 同时为 true→`conflicting_control_params`（上层应已按 CONFLICTING_PARAMS 拒绝）；参数不兼容→`parameters_incompatible`；fileIdentity 未提供→`identity_not_checked`；presence 非 regular_file→`artifact_missing/artifact_not_regular`；其余→`reverify_requested`；**绝不把 reverify 当作下载/新建依据**；
  - 仅当非 reverify 且全部条件满足才 eligible=true（reuse fast）；不修改历史 completed 记录；不把 `verified` 建立在身份上。
- 说明：`reverify` 的信任预期校验、哈希比对结果由 `checksum.js` 与 Phase 1 上层配合；本模块不计算哈希、不读文件。

## 5. `timeouts.js`（任务执行超时 vs 调用等待预算）

- `resolveTaskTimeoutMs({ timeoutMs?, config? })` → `{ok:true, value:number}` | error：默认 `config.timeoutMs ?? 600000`；正整数、有限、≤实现允许上限（上限由配置 `limits.maxTaskTimeoutMs`，未配置则仅要求有限正整数）；非法→`INVALID_ARGUMENT`。
- `resolveWaitBudgetMs({ waitBudgetMs?, config? })` → `{ok:true, value:number, capped?:boolean}` | error：默认 `config.waitBudgetMs ?? 30000`；非负整数（0 允许=不等待直接 accepted）；若超过 `config.limits.maxWaitBudgetMs`（或工具上限）→`WAIT_BUDGET_TOO_LARGE`（或按契约截断并 capped=true；**冻结：默认拒绝超限，只有配置显式 `clampWaitBudget=true` 才截断并 capped=true**）；与任务超时完全独立。
- `planWaitPolicy({ executionMode, waitBudgetMs, taskTimeoutMs, estimatedSeconds?, confidence?, config? })` → `{ok:true, decision:'wait'|'background', reason:string, effectiveWaitBudgetMs:number}` | error：
  - `background`→决策 background（立即 accepted）；`sync`→decision wait（由上层最多等 waitBudgetMs，到期返回 accepted 同一 task_id；不取消任务；**waitBudgetMs=0 时仍为 decision wait、effectiveWaitBudgetMs=0**，上层等待 0ms 后返回 accepted，不取消/不重启）；`auto`：若 `waitBudgetMs===0` → decision background（reason `zero_wait_budget`，立即 accepted，不再做估算/置信度判定）；否则若 `estimatedSeconds` 缺失/非有限或 `confidence` 不足最低阈值（`config.prediction?.minConfidenceForSync ?? 0.7`）→background（无法可靠预测倾向后台）；若 `estimatedSeconds <= (config.prediction?.syncMaxSeconds ?? 15)` 且 confidence 足够且 `waitBudgetMs >= estimatedSeconds*1000 + ceil((config.prediction?.safetyMarginSeconds ?? 0)*1000)` → wait；若在中间区间（≤ `config.prediction?.asyncMinSeconds ?? 45`）且 confidence 足够且预算足够→wait，否则 background；超过 asyncMinSeconds→background；**Phase 0 不实现 EWMA/预测器，仅提供该纯决策接口与入参**；
  - **配置 schema（D3 统一）**：预测相关配置全部位于 `config.prediction.*`：`syncMaxSeconds`（默认15）、`asyncMinSeconds`（默认45）、`minConfidenceForSync`（默认0.7）、`safetyMarginSeconds`（默认0，非负有限秒数，换算时向上取整到毫秒）；`waitBudgetMs`/`timeoutMs`/`limits`/`clampWaitBudget` 保持在顶层；不读取旧 `safetyMarginMs` 或顶层阈值键；
  - 非法 executionMode/负预算/非法配置→`INVALID_ARGUMENT`（或预算超限 `WAIT_BUDGET_TOO_LARGE`）；返回值不读取时钟/不取消任务。
- `planWaitPolicy` 参数必须显式区分 `waitBudgetMs`（调用等待）与 `taskTimeoutMs`（任务执行）；不存在用任务超时冒充等待预算的默认值。

## 6. 错误定义总表（本模块产出的 error.code）

| 模块 | 可产出错误码（节选） |
| --- | --- |
| conflict | `INVALID_ARGUMENT`、`CONFLICTING_PARAMS`、`OVERWRITE_NOT_ALLOWED_FOR_DIRECTORY`、`DESTINATION_EXISTS`、`RENAME_EXHAUSTED` |
| checksum | `INVALID_ARGUMENT`、`INVALID_CHECKSUM`、`UNSUPPORTED_CHECKSUM_ALGO`、`CONFLICTING_PARAMS` |
| idempotency | `INVALID_ARGUMENT`、`INVALID_URL`、`CONFLICTING_PARAMS`、`INVALID_CHECKSUM`、`UNSUPPORTED_CHECKSUM_ALGO`、`DESTINATION_DENIED`（Phase 1 realpath 由上层产生）；`decideReuse` 的 `errorCode` 可返回 `TASK_ALREADY_ACTIVE`/`TASK_RECOVERY_PENDING`/`TASK_PARAMETER_CONFLICT` 供上层映射 |
| timeouts | `INVALID_ARGUMENT`、`WAIT_BUDGET_TOO_LARGE` |
| errors.js | 全部错误码注册表/`makeError`/`isErrorCode` |

> 每个函数在 Phase 0 必须有单测覆盖：正常路径、边界值、非法输入、返回错误对象（不 throw）、不 mutate 输入、确定性输出。实现时完整 JSDoc + 上述签名与文档一致。

---

<!-- ===== 第 3 部分：原 03_TaskStore接口冻结.md ===== -->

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

---

<!-- ===== 第 4 部分：原 04_MemoryTaskStore测试契约.md ===== -->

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

---

<!-- ===== 第 5 部分：原 05_测试类别与测试目标.md ===== -->

# 05 — Phase 0 测试类别与测试目标

> 状态：**已冻结并完成 D1–D6 修订（2026-12-24）；Phase 0 已实现并真实执行纯函数/接口契约/测试地基测试**。  
> 原则：所有测试必须真实执行；不允许静默 skip、降低断言或伪造成功；缺少必要下载内核时契约测试必须明确失败（exit 非 0）。Phase 0 已执行设计/纯函数/接口契约/测试地基；生产链路与 Phase 1+ 功能不在本表 Phase 0 执行范围（另注明未来验证目标）。

## 1. Phase 0 测试类别、目标与文件

| 类别 | 测试目标（验收） | 计划测试文件（核心仓库） | 关键断言/退出条件 |
| --- | --- | --- | --- |
| T01 冲突参数与产物策略 | `resolveConflictRequest` 完整组合表：显式 onConflict 优先、overwrite 别名、显式 fail vs 默认 fail 来源可区分、矛盾组合拒绝、配置默认不覆盖显式；`classifyArtifactType` 按输出判定；`validatePolicyForArtifact` 禁止目录/多文件/unknown overwrite；`renameCandidate` 规则；`resolveConflictTarget` fail/rename/overwrite 与耗尽；`describeExistingTarget` | `test/policy-conflict.mjs` | 所有表项用例通过；错误码/建议列表正确；目录 overwrite 一律拒绝且不降级；纯函数无 I/O/不 mutate；失败 exit 1 |
| T02 校验算法与信任策略 | `normalizeChecksum` SHA-256/MD5 严格校验、别名一致/冲突、弱算法标注；`normalizeVerifyMode`；`isTrustedUpstreamDigest` 只信核心从可信本地配置/代码内置默认值加载的 `trustPolicy` 白名单（HTTPS 不够、来源/适配器自报官方/trustLevel/trustPolicy 拒绝或忽略、缺绑定/TLS 拒绝）；`decideVerificationPlan` 请求检查优先/可信上游/always 无预期/on-demand 不计算；`compareDigest` 大小写/不匹配不成功；`formatVerification` 仅 verified+可信来源+预期/实际齐全才 verified=true | `test/policy-checksum.mjs` | 算法/hex 长度非法拒绝；MD5 弱标注；verify always 无预期 → computed/verified=false 且 note；仅 HTTPS/自报来源不算可信；trustPolicy 不是外部请求参数/不能由适配器提供或覆盖（负向用例：请求/适配器传 trustPolicy/trustLevel/official 被拒绝或忽略）；verified 条件严格；失败 exit 1 |
| T03 幂等规范化与兼容矩阵 | `canonicalizeUrl` 保留查询参数顺序/重复键/编码/签名/token/userinfo 与**原始 path（含点段/尾斜杠/重复斜杠，不被 WHATWG URL 规范化）**，去 fragment/主域归一，签名 URL 换序不相等；`canonicalizeDestLexical` Windows/POSIX 差异；`normalizeTaskParams` 默认值与指纹（executionMode/waitBudgetMs/force/reverify 不入指纹；timeoutMs/onConflict 规则）；`compareTaskParams` non-terminal vs completed 差异（含 refreshBaseline/checksum/mirrors/special/verify；scope='active' 覆盖 interrupted/recovering）；`decideReuse` 状态矩阵：isActiveState(interrupted)=false 但 isNonTerminalState(interrupted)=true；interrupted 兼容→await_recovery 不 create_new、不兼容→param_conflict、force→TASK_RECOVERY_PENDING；recovering 兼容→await_recovery、force→TASK_ALREADY_ACTIVE；active 兼容复用/参数冲突/force；completed force/refreshBaseline/TTL；failed/canceled→create_new（终态释放占用）；`compareIdentity` 三项全匹配且可靠否则不匹配（changeTime 可靠可用且不等→mismatch）；`evaluateIdentityStability` 前后 presence/size/mtimeMs/fileId/changeTimeMs/handleMatchesPath 全部可靠一致才 stable；changeTime/fileId 不可用或路径句柄不一致→stable=false fail closed；`evaluateCompletedReuse` 不复用旧 completed 覆盖当前缺失/变化文件、校验要求不兼容不复用；**D1：completed TTL 过期/复用关闭不阻断 reverify（仍为 reverify 候选，绝不 create_new/下载），force/refreshBaseline 与 reverify 同时出现按 CONFLICTING_PARAMS 拒绝** | `test/policy-idempotency.mjs` | 全部矩阵用例；interrupted/recovering 占用不绕过；强制 force on interrupted/recovering 拒绝且不创建；fileId 不可用不得快速复用；reverify ctime/changeTime 变化或不可用/前后不一致→不得 verified；URL query 顺序保留用例；不降断言；失败 exit 1 |
| T04 超时拆分与等待策略 | `resolveTaskTimeoutMs`/`resolveWaitBudgetMs` 独立默认与校验、超限错误/配置截断；`planWaitPolicy` background/sync/auto 阈值与预算规则；不把任务 timeout 当等待预算 | `test/policy-timeouts.mjs` | 默认/边界/非法输入/预算超限错误/auto 低置信度后台/预算到期不取消任务（决策层）；失败 exit 1 |
| T05 TaskStore 七方法契约（C01–C14） | 用 MemoryTaskStore 夹具执行 14 类契约：接口形状、create 原子唯一（taskId/非终态幂等键与目标声明，含 interrupted/recovering 占用）、get 会话隔离、update CAS/状态机/终态、原子 claim、lease/心跳/过期、list 过滤分页、delete 终态、recover 幂等接管/损坏隔离/占用保留至终态释放（**D2：跳过 queued/recovering；缺失 lease 执行态也接管；仅 failed/canceled 释放**）、cleanup 保留期/active 保护/不删用户文件/dryRun、状态遍历、**真实并发组合（heartbeat+recover、delete+cleanup+list）**、**错误必须以 Error 实例 reject**、套件实现无关可复用 | `test/task-store-contract.mjs` + `test/fixtures/memory-task-store.mjs` | C01–C14 全部通过；interrupted 非 active 但 create 同 key/claim 被拒；recovering 同样占用；recover 不释放占用、仅 failed/canceled 释放并可新建；assertEquals 精确；不跳过；Memory 夹具限制声明输出；失败非 0；测试不依赖真实时间；C09/C12/C13/C14 覆盖缺口已补强 |
| T06 本地 fixture 测试环境 | 本地 HTTP fixture（127.0.0.1 临时端口，避免公共网络/第三方服务）：基本正常响应、Range/206、ETag/Last-Modified 可配置、重定向、截断/慢响应/错误码；可被后续集成测试复用 | `test/fixtures/local-http-server.mjs` + `test/local-fixture.mjs` | fixture 自检通过（仅本地回环）；不访问公网；无端口泄漏/句柄遗留；失败非 0 |
| T07 现有内核回归（保持） | `test.mjs` 原有 60 项可运行（修复 CLI 沙箱 skip：CLI 冒烟改 `--result <tempfile>` 文件读取，不再因管道 EPERM 跳过）、`test-e2e.mjs` 原 6 项断言保持（改用共享 fixture 但语义不变，含 sha 错误清理/截断/超时） | `test.mjs`（修改 CLI helper）、`test-e2e.mjs`（改用 fixture） | 原断言全部通过；不再因管道 EPERM skip；失败 exit 非 0；不改旧测试目标降低断言 |
| T08 现有插件回归（保持） | 插件 `test.mjs` 35 项、`test-client.mjs` 5 项、`test-contract.mjs` 12 项全部通过；`test-contract.mjs` 在找不到真实内核时**明确退出 1 并提示**（不再静默 skip exit 0） | `test.mjs`、`test-client.mjs`、`test-contract.mjs` | 旧 52 项通过；新增“缺内核→exit 1”负测试/手工验证；不允许静默 skip；失败 exit 非 0 |
| T09 设计文档一致性/契约冻结检查（轻量） | 四份设计文档/接口冻结文档存在且关键枚举/默认值/错误码一致；纯函数导出清单与接口冻结文档一致；**D1–D6 口径已修订并保持代码/测试/文档一致**（可用脚本检查或人工清单；不引入新依赖） | Phase 0 可无独立测试文件；由实施汇报/代码 review 检查 | 关键错误码（39 个）/状态机/默认值/配置 schema 一致；不虚报 |

## 2. 各 policy 模块对应测试目标（细化）

- **conflict**：默认 fail；显式 fail 与默认 fail 的 `source` 区分；overwrite:true + 显式 fail/rename 拒绝；overwrite:false + 显式 rename 允许；目录/多文件/unknown overwrite 拒绝；rename 序号/长度/保留名/平台；resolve 存在性回调与耗尽；错误 messages/suggestions。
- **checksum**：仅 sha256(64)/md5(32)；大小写归一；非法/未知算法错误；trustPolicy 白名单判定必须来自核心内部可信本地配置/代码内置默认值，不是外部请求参数、不能由适配器提供/覆盖，不接受来源/适配器自报 official/trustLevel；verify always 无预期 → computed/verified false + note；请求 checksum 优先；digest 比较不匹配 → mismatch 不抛成功；formatVerification 绝不把 computed/unverified 置 verified。
- **idempotency**：URL 签名/query 顺序保持；dest 跨平台词法；幂等键包含 session；参数规范化/矩阵（non-terminal vs completed；active 比较 scope 覆盖 interrupted/recovering）；force 跳过 completed 但活跃/恢复中/中断占用冲突（interrupted→TASK_RECOVERY_PENDING，recovering→TASK_ALREADY_ACTIVE，不创建第二任务）；interrupted/recovering 兼容→await_recovery、不兼容→param_conflict；isActiveState(interrupted)=false、isNonTerminalState(interrupted)=true；终态 failed/canceled→create_new；refreshBaseline completed 不复用；reverify 需 completed/不新建；TTL 默认 30 天/可配/关闭；身份三项与 reliable/fileIdAvailable 检查（不可用不得匹配）；changeTime/ctime 平台可靠支持时记录并比较，reverify 稳定性要求前后 changeTime 等全部可靠一致（不可用/前后不一致 fail closed，不 verified）；保留只读句柄 fstat + 路径 lstat 一致性；不把身份当哈希校验。
- **timeouts**：timeoutMs 600000 默认/正整数；waitBudgetMs 30000 默认/非负/超限错误（或配置显式截断 capped）；sync/background/auto 决策；**D6 预算 0 边界：sync → decision wait（effectiveWaitBudgetMs=0，上层不等待直接 accepted）；auto → decision background（reason zero_wait_budget，立即 accepted）**；低置信度后台；预算够才 wait；预测配置统一在 `config.prediction.*`（`syncMaxSeconds`/`asyncMinSeconds`/`minConfidenceForSync`/`safetyMarginSeconds`，D3）。
- **errors**：错误码集合、category/retryable、`makeError`/`isErrorCode`；与 API-CONTRACT 一致。

## 3. 明确不在 Phase 0 验证范围（避免范围膨胀）

- 完整 TaskService/Worker/FileTaskStore/SQLite 生产实现、lease 真实文件并发、跨进程锁、断电/强杀恢复（Phase 1 专项，见 `4）。
- 文件锁/真实文件校验链路（reverify 的只读句柄 fstat+lstat/changeTime 实际实现）仅冻结为 Phase 1 实现要求；Phase 0 只测纯函数的快照比较/策略，不实现文件锁或真实文件校验链路。
- EWMA/路由评分/熔断/动态换线/调度模式实现（Phase 2；Phase 0 仅 PREDICTION 文档）。
- 真实下载栈多路失败切换、网络下载、真实 GitHub/HF/npm/PyPI 服务、MCP 新工具（后续阶段）。
- 任何依赖公共网络的测试（Phase 0 测试应离线可跑；本地 fixture 仅 127.0.0.1）。

## 4. Phase 1+ 生产验证目标（仅记录，不在 Phase 0 执行）

| 未来类别 | 验证目标 |
| --- | --- |
| P1-Store 持久化 | FileTaskStore 同一契约测试不改断言通过；临时文件+rename 原子写、损坏隔离、重启恢复、孤儿暂存清理、磁盘满/权限拒绝、Windows 行为 |
| P1-Store 真并发/跨进程 | 多个真实 OS 进程/Worker 共享同 dataDir：独占锁 `STORE_BUSY`、create 唯一、update CAS 单赢家、claim 单赢家、lease 心跳/过期接管；不出现双 owner/双写 |
| P1-Store 崩溃恢复 | 强杀进程/断电式半写 state.json/写文件后崩溃/rename 前后崩溃/发布后终态前崩溃幂等补齐/重启 queued 重入队 |
| P1-执行/恢复 | 同宿主 Worker 生命周期（D3 边界）、同步转后台同 task_id/同暂存/不重起、取消/超时/进程树终止、发布原子性/冲突策略真实执行、会话隔离 |
| P2 性能/调度 | legacy 回归不变；smart 评分/熔断/域名记忆/动态换线/EWMA 预测回放指标（P50/P90、误超时、误后台化）、来源适配器能力测试 |
| P3 产品化 | 面板/任务 API/精简结果/退避查询、会话隔离与切换收起（需 R7 前置验证）、诊断脱敏 |
| P4 生态 | 更多来源/MCP 适配层/CLI/SDK/兼容矩阵 |

> Phase 0 测试全部真实执行，不跳过、不削弱断言；Phase 0 已完成，当前等待舰长确认后再进入前置修复与 Phase 1。

---

<!-- ===== 第 6 部分：原 06_Phase0文件清单.md ===== -->

# 06 — Phase 0 新增/修改文件清单（实施核对）

> 状态：**已实施并完成 D1–D6 修订（2026-12-24）；本清单用于 Phase 0 实施范围核对，实际提交见 08 修订记录；生产运行时未修改，未进入 Phase 1**。

## 1. 核心仓库 `E:\dsh-home\plugins\download-router`（multiroute-dl）

### 1.1 新增文件（均不改变现有运行行为）

| 路径 | 类型 | 内容/用途 |
| --- | --- | --- |
| `docs/ARCHITECTURE.md` | 设计文档 | 设计冻结档案·文档一（host-agnostic 架构/模块边界/TaskStore 接口/双状态分离/版本策略） |
| `docs/TASK-LIFECYCLE.md` | 设计文档 | 设计冻结档案·文档二（状态机/幂等矩阵/force/reverify/冲突/校验信任/身份/超时/恢复/Phase 验证边界） |
| `docs/API-CONTRACT.md` | 设计文档 | 设计冻结档案·文档三（参数默认值/优先级/信任等级/错误码/结果 schema/版本化 CLI 契约） |
| `docs/PREDICTION-ENGINE.md` | 设计文档 | 设计冻结档案·文档四（耗时模型/EWMA/置信度/分流策略/配置/验证指标；Phase 0 仅文档） |
| `lib/policy/conflict.js` | 纯函数模块 | 冲突参数解析、产物类型分类、文件/目录策略校验、rename 候选、冲突错误结构（见 02 文档） |
| `lib/policy/checksum.js` | 纯函数模块 | 算法注册（sha256/md5）、严格校验、可信上游判定（trustPolicy）、校验计划、摘要比较、结果格式化 |
| `lib/policy/idempotency.js` | 纯函数模块 | URL/路径词法规范化、幂等键、参数兼容矩阵、复用决策、身份比较/稳定性/复用评估 |
| `lib/policy/timeouts.js` | 纯函数模块 | 任务执行超时 vs 调用等待预算规范化、等待策略纯决策 |
| `lib/policy/errors.js` | 常量/辅助模块 | 错误码注册表（category/retryable）、makeError/isErrorCode |
| `lib/task/task-store.js` | 接口定义 | TaskStore 七方法接口定义（JSDoc typedef、TASK_STORE_METHODS、状态迁移表常量、assertTaskStoreShape）；**不含生产实现** |
| `test/policy-conflict.mjs` | 测试 | T01 冲突纯函数单测 |
| `test/policy-checksum.mjs` | 测试 | T02 校验/信任纯函数单测 |
| `test/policy-idempotency.mjs` | 测试 | T03 幂等/身份纯函数单测 |
| `test/policy-timeouts.mjs` | 测试 | T04 超时/等待策略纯函数单测 |
| `test/task-store-contract.mjs` | 测试 | T05 可复用 TaskStore 契约套件（C01–C14；不含实现特定断言） |
| `test/fixtures/memory-task-store.mjs` | 测试夹具 | 仅测试用 MemoryTaskStore 参考实现（内存、单进程、注入时钟；非生产实现；不发布到运行时） |
| `test/fixtures/local-http-server.mjs` | 测试夹具 | 本地 127.0.0.1 HTTP fixture（正常/Range/ETag/重定向/截断/慢响应/错误码可配置，无公网依赖） |
| `test/local-fixture.mjs` | 测试 | T06 本地 fixture 自检 |

> 文档落位：本冻结档案 `01` 可在实施时拆分为上述 4 个 `docs/*.md`（内容以本档案四部分为准）；不新建包、不移动现有文件、不改 exports/发布结构。

### 1.2 修改文件

| 路径 | 修改内容 | 兼容性/影响 |
| --- | --- | --- |
| `test.mjs` | 修复 CLI 子进程冒烟测试的沙箱管道 skip：将 `cli()` 改为 `--result <tempfile>` 方式（或等价文件交接）读取结果，移除 `Skipped/EPERM` 跳过路径；保留原有断言并全部真实执行（当前 64 项，0 skip） | 仅测试基础设施；不改生产代码；所有测试真实执行/失败即非 0 |
| `test-e2e.mjs` | 改用共享 `test/fixtures/local-http-server.mjs`（保持原 6 项断言与行为：正常下载/sha 正确与错误/两跳重定向/截断清理/超时预算；fixture 可附加 Range/ETag 等配置供后续使用） | 仅测试基础设施；不弱化原断言；仍离线本地回环 |
| `package.json` | `scripts.test` 串联原测试 + 新策略测试 + TaskStore 契约测试 + local-fixture 自检；保持零依赖、`engines` 不变（Phase 0 不引入依赖/不提升 Node 下限） | 仅测试脚本；不改包名/exports/运行入口；`files` 不把 test 纳入发布（Phase 0 可不改 files；docs 发布策略另行确认） |
| `CHANGELOG.md` | 新增 Phase 0 条目（设计冻结文档、policy 纯函数、TaskStore 接口/契约测试、测试地基修复；注明未改生产运行逻辑） | 文档 |
| `README.zh-CN.md` / `README.md`（轻量） | 指向 `docs/` 设计文档入口（可选，不写未实现功能为已实现） | 文档 |

## 2. DSH 适配仓库 `E:\dsh-home\plugins\dsh-download-router`（dsh-multiroute-dl）

| 动作 | 路径 | 说明 |
| --- | --- | --- |
| 修改 | `test-contract.mjs` | 找不到真实内核（`DL_KERNEL_INDEX`/并列 `../download-router`/`node_modules/multiroute-dl`）时输出明确错误并 `process.exit(1)`，删除静默 `skip`/exit 0；原 12 项权限契约断言完整保留并继续通过 |
| 修改 | `CHANGELOG.md`（轻量可选） | 记录测试地基修复；不改版本/发布结构 |
| 新增（可选） | `docs/ADAPTER-DSH.md` | 说明 DSH 适配层边界、`market/index.json` 保留说明（非四份核心文档；如确认不需要可不加，实施前确认） |
| 明确不改 | `dsh/index.js`、`client/client.js`、`market/index.json`、`cordis.patch.yml`、`package.json`、`test.mjs`、`test-client.mjs`、`lib/index.legacy.js` | Phase 0 不修改生产运行逻辑、不删除文件、不改市场索引/配置/依赖；`CON` 未跟踪文件不动 |

## 3. Phase 0 不创建/不修改的项（范围保护）

- 不实现 `FileTaskStore`（Phase 1）、`SqliteTaskStore`（后续可选）、TaskService、Worker、lease 运行链路、取消/查询工具、新 MCP 工具、来源适配器、EWMA/路由评分/熔断/动态换线（Phase 2+）。
- 不修改 `lib/router.js`、`lib/transport.js`、`lib/special.js`、`lib/guard.js`、`lib/permission.js`、`lib/config.js`、`bin/dl.js`、`lib/index.js` 等现有运行入口与传输实现（前置安全修复另阶段独立提交）。
- 不修改 `dsh/index.js`、`client/client.js`；不删除 `lib/index.legacy.js`/`shards` 等（D7 仅后续标 deprecated）；不修改 `market/index.json`。
- 不新增第三方依赖、不新建子包/仓库、不移动现有文件。

## 4. 提交与回滚（经确认实施后）

- 每个仓库 Phase 0 独立 Git commit（保留基线哈希/回滚点）；Phase 0 已分别提交（内核 `ede89dd`、修订 `8e10851`；测试仓库文档提交见交付记录/08 修订记录），生产 `origin` 未推送。
- 回滚：仅移除新增 `docs/`、`lib/policy/`、`lib/task/`、`test/` 新文件，还原 `test.mjs`/`test-e2e.mjs`/`package.json`/`CHANGELOG.md`（及插件 `test-contract.mjs`）；无数据结构/生产行为迁移，回滚安全。
- Phase 0 完成后已汇报修改文件清单、测试命令、实际测试结果（不虚报）、兼容性影响、已知风险；当前等待舰长确认后再进入前置修复阶段，不自动进入。

---

<!-- ===== 第 7 部分：原 00_冻结说明与规则对照.md ===== -->

# 00 — Phase 0 设计冻结说明与规则对照

> 状态：**已实施 Phase 0 并完成 D1–D6 冲突修订（2026-12-24）；当前等待舰长确认后再进入 Phase 1**。  
> 交付物清单（本目录）：
> 1. `01_Phase0设计冻结档案.md` — 四份完整设计文档合并档案（ARCHITECTURE / TASK-LIFECYCLE / API-CONTRACT / PREDICTION-ENGINE）
> 2. `02_Policy模块接口冻结.md` — 五个 policy 模块函数签名、输入输出、错误定义
> 3. `03_TaskStore接口冻结.md` — TaskStore 七方法完整接口定义
> 4. `04_MemoryTaskStore测试契约.md` — MemoryTaskStore 测试夹具要求 + 14 类契约测试
> 5. `05_测试类别与测试目标.md` — 每个测试类别的测试目标
> 6. `06_Phase0文件清单.md` — Phase 0 预计新增/修改文件清单

## 一、本轮 4 条最终冻结规则的落实

| 冻结规则 | 落实位置 | 结论 |
| --- | --- | --- |
| 1. force:true 不绕过默认 onConflict:"fail" | 档案 TASK-LIFECYCLE `4.1、API-CONTRACT `2/`7；02 idempotency：`decideReuse` force 仅使 action=create_new，不改变冲突策略 | 目标已存在且未显式指定冲突缓解 → 新任务仍返回 `DESTINATION_EXISTS`（含建议）；显式 `overwrite:true`/`onConflict:"overwrite"`（仅单文件）或 `rename` 才放行；目录/多文件 overwrite 始终拒绝；活跃同键 force → `TASK_ALREADY_ACTIVE`，不双执行；interrupted→`TASK_RECOVERY_PENDING`、recovering→`TASK_ALREADY_ACTIVE` |
| 2. reverify:true 校验前后检查文件身份；期间变化不得 verified:true | 档案 TASK-LIFECYCLE `4.2、`5.1；ARCHITECTURE `6；API-CONTRACT `2/`5.2/`9；02 checksum/idempotency 身份稳定性辅助 | 只读打开最终文件；同句柄 fstat + 路径 lstat 取 `identityBefore`/`identityAfter`：均须 regular_file、reliable、fileIdAvailable、changeTimeAvailable，size/mtimeMs/fileId/changeTimeMs(ctime 等) 前后全等且路径身份一致；期间任一变化 → `ARTIFACT_CHANGED_DURING_VERIFICATION`，`verification.status="unverified"`，绝不 `verified:true`；无法可靠确认未变化/身份或 changeTime 不可得 → fail closed `ARTIFACT_IDENTITY_UNAVAILABLE`；不下载/不建新任务；仅 Phase 1 实现要求，Phase 0 不实现文件锁或真实校验链路 |
| 3. upstream_official 白名单必须来自核心内部可信配置，下载来源不能自证 | 档案 TASK-LIFECYCLE `5.2、ARCHITECTURE `6、API-CONTRACT `5.2；02 checksum.js `isTrustedUpstreamDigest({digest, trustPolicy})`/`decideVerificationPlan` | `trustPolicy` 只由核心内部从可信本地配置/代码内置受信默认值加载；不是外部请求参数、不是适配器可提供/覆盖的配置；适配器只能提交 `provenance` 事实（sourceId/host/api/TLS 校验/产物绑定/时间/字段位置），由核心 policy 对照内部可信 trustPolicy 判定；下载请求、远端响应头/HTML/元数据、适配器/来源自报的“official/trustLevel/trustPolicy”一律忽略或拒绝；HTTPS 本身不等于可信；未命中白名单 → `upstream_unverified`，不可产生 verified:true |
| 4. TaskStore 原子性是生产契约；Phase 1 必须真实验证并发/跨进程/崩溃恢复 | 档案 ARCHITECTURE `7.1/`7.6、TASK-LIFECYCLE `12；03 `1/`6；04 `4；05 `4 | 七方法原子唯一性/CAS/原子 claim/lease 单 owner/状态合法迁移/`recover` 幂等/`cleanup` 不删用户文件是 normative contract；MemoryTaskStore 仅测试夹具不构成验收；Phase 1 生产 FileTaskStore 必须不改断言通过同一契约测试，并真实执行多进程/多 Worker 并发、跨进程锁与竞态、强杀/断电式半写/损坏隔离/重启恢复/孤儿清理/发布后崩溃补齐等专项测试，不得以单进程测试替代；interrupted/recovering 占用仅终态释放 |


## 一之二、本轮三点补充冻结规则（2026-12-24 最终补丁）

| 补充规则 | 落实位置 | 结论 |
| --- | --- | --- |
| 1. interrupted 的幂等与目标占用语义 | 档案 TASK-LIFECYCLE `2（状态分类）、`3.2/`3.3、`10；ARCHITECTURE `7；`02` idempotency.js（isActiveState/isNonTerminalState/compareTaskParams/decideReuse）；`03` TaskStore（`2/`3.1 create/`3.6 recover/`5/`6）；`04` C02/C09；`05` T01–T05 | interrupted 不是 active 执行态（isActiveState=false），但仍是非终态（isNonTerminalState=true），继续占用 idempotencyKey 与 destinationClaim；同键新请求不能绕过旧任务创建第二个任务：interrupted 尚未恢复→await_recovery（兼容）/TASK_PARAMETER_CONFLICT（不兼容）/TASK_RECOVERY_PENDING（force）；recovering→await_recovery/TASK_PARAMETER_CONFLICT/TASK_ALREADY_ACTIVE（force）；恢复失败进入 failed（终态）才释放占用并可新建任务；恢复成功→queued/running 同一 taskId 继续占用。TaskStore.create 用 non-terminal 判定唯一性（含 interrupted/recovering），recover 不释放占用；isActiveState、decideReuse、TaskStore.create、recover 语义一致。 |
| 2. reverify 并发修改检测边界 | 档案 TASK-LIFECYCLE `4.2、`5.1；ARCHITECTURE `6；API-CONTRACT `2/`5.2/`9；`02` idempotency.js（compareIdentity/evaluateIdentityStability）+ checksum.js；`05` T02/T03 | 在只读句柄 fstat + 路径 lstat 与 size/mtimeMs/fileId 前后比较之外，记录平台可靠支持的额外变更时间（如 ctime：changeTimeMs/changeTimeAvailable/changeTimeSource）；reverify 要求前后 presence=regular_file、reliable、fileIdAvailable、changeTimeAvailable、handleMatchesPath 全部成立且 size/mtimeMs/fileId/changeTimeMs 全等；任一变化→ARTIFACT_CHANGED_DURING_VERIFICATION（unverified，绝不 verified:true）；无法可靠确认未变化（changeTime/ctime 不可得、fileId 不可得、句柄与路径不一致、读取异常）→ fail closed（ARTIFACT_IDENTITY_UNAVAILABLE / unverified，不得 verified:true）；该检查仅冻结为 Phase 1 实现要求，Phase 0 不实现文件锁或真实文件校验链路。 |
| 3. trustPolicy 内部可信边界 | 档案 TASK-LIFECYCLE `5.2；ARCHITECTURE `6；API-CONTRACT `5.2/`7；`02` checksum.js（isTrustedUpstreamDigest/decideVerificationPlan）；`05` T02/T03 | trustPolicy 只由核心内部从可信本地配置或代码内置受信默认值加载；它不是外部请求参数（工具/API schema 不接受），不是适配器可以自行提供/覆盖的配置；下载请求、远端响应/页面/元数据不能提供/覆盖；适配器只提交 provenance 事实（来源 id/主机/API/TLS 校验结果/产物绑定/获取时间/字段位置），由核心 policy 纯函数对照内部 trustPolicy 判定信任等级（upstream_official/upstream_unverified）；适配器不得自报 trustLevel/official；HTTPS 本身不等于可信。 |


## 一之三、D1–D6 设计冲突修订（2026-12-24 舰长决定）

| 编号 | 修订结论 | 落实位置 |
| --- | --- | --- |
| D1 | **reverify 与 completed TTL 解耦**：TTL 只限制快速复用，绝不阻断对已有文件重新校验，也不得因 TTL 过期/复用关闭把 `reverify:true` 变成新建/下载；reverify 不延长 TTL；`force:true`/`refreshBaseline:true` 与 `reverify:true` 同时出现按 `CONFLICTING_PARAMS` 拒绝；参数不兼容返回 `TASK_PARAMETER_CONFLICT`。`decideReuse` 对 completed+reverify 即使 TTL 过期仍返回 `reuse_completed`（reason `reverify_candidate`），`evaluateCompletedReuse` 返回 `eligible:false, requiresReverify:true`；非 reverify 的 `verify:always` 快速复用仅接受可信且匹配的 `verified` 记录，`computed` 不满足。 | 档案 TASK-LIFECYCLE `3.2/`4.2/`5.3/`11、API-CONTRACT `2/`5.2/`7；`02` decideReuse/evaluateCompletedReuse；`05` T03；代码 `lib/policy/idempotency.js` 与 `test/policy-idempotency.mjs`。 |
| D2 | **recover 跳过规则与合法迁移明确**：`queued`（由调度器重入队）与 `recovering`（重复 recover 幂等）跳过并列入 `skipped`；`inspecting/probing/running/verifying` 的 lease 过期/缺失或 `interrupted` 无有效 lease 的任务在单个原子受控恢复操作中迁移到 `recovering`（语义等价于 interrupted→recovering；普通 `update` 仍须遵守迁移表）；本次迁移任务同时列入 `interrupted` 与 `recoverable`；不释放占用。 | 档案 TASK-LIFECYCLE `10、ARCHITECTURE `7.3/`7.4；`03` `3.6/`4；`04` C09；`05` T05；代码/测试 `test/fixtures/memory-task-store.mjs`（语义说明）与 `test/task-store-contract.mjs`（补 queued/recovering 跳过、缺失 lease 执行态、canceled 释放）。 |
| D3 | **预测配置 schema 统一**：全部预测相关配置位于 `config.prediction.*`（`syncMaxSeconds`、`asyncMinSeconds`、`minConfidenceForSync`、`safetyMarginSeconds` 等，默认 15/45/0.7/0 秒）；`waitBudgetMs`/`timeoutMs`/`limits`/`clampWaitBudget` 保持顶层；取消旧 `safetyMarginMs`。 | 档案 PREDICTION-ENGINE `5.2/`6；`02` timeouts；`05` T04；代码 `lib/policy/timeouts.js` 与 `test/policy-timeouts.mjs`。 |
| D4 | **终态更新白名单统一**：固定允许 `artifact`、`verification`、`result` 三个观测/结果元数据字段；`state`/`params`/`lease`/`progress`/`error` 等不可修改。 | 档案 ARCHITECTURE `7.3；`03` `3.3/`4；`04` C04/C11；代码 `lib/task/task-store.js`、测试 `test/task-store-contract.mjs` 已按此校验。 |
| D5 | **错误码注册表补齐至 39 个**：在 `02` 中补入 `TASK_NOT_FOUND`、`TASK_NOT_TERMINAL`（category `task`，retryable `false`），与 `errors.js`/API-CONTRACT `9/03/04 一致。 | 档案 API-CONTRACT `9；`02` ERROR_CODES；`05` T09；代码 `lib/policy/errors.js` 与 `test/policy-conflict.mjs`（断言 39 个及两码存在）。 |
| D6 | **waitBudgetMs=0 边界明确**：`sync` 仍为 `decision:'wait', effectiveWaitBudgetMs:0`（上层等待 0ms 返回 accepted 同一 task，不取消/不重启）；`auto` 在 `waitBudgetMs=0` 时直接 `decision:'background', reason:'zero_wait_budget'`（即使估计为 0 也不等待）；`background` 立即 accepted。 | 档案 API-CONTRACT `2/`5.2?（等待预算/PREDICTION-ENGINE `5.2）、PREDICTION-ENGINE `5.2/`6；`02` timeouts；`05` T04；代码 `lib/policy/timeouts.js` 与 `test/policy-timeouts.mjs`。 |

另：2026-12-24 验收审查发现的 Policy 两处实现偏差已同步修正——`canonicalizeUrl` 从原始输入保留 path/query（不再使用 WHATWG `.pathname` 解析点段），`evaluateCompletedReuse` 在 `verify:'always'` 时不再接受 `computed`/空 `actual`；`05` T06 的 ETag/Last-Modified 可配置已补齐测试夹具选项与自检。

## 二、此前规则与决策索引（均已包含在冻结档案）

- D1 host-agnostic 核心放 `download-router`（multiroute-dl）仓库；DSH 插件仓库只保留适配层及 `market/index.json`；不新建包/不移动现有文件。
- D2 TaskStore 七方法 `create/get/update/list/delete/recover/cleanup`；默认 FileTaskStore（Phase 1，Node>=18 内置），SQLite 可选（后续，配置切换）。
- D3 Worker 仅同宿主（不 detached 跨宿主）；宿主退出中断、重启恢复由新宿主扫描。
- D4 会话隔离；面板切换收起（R7 前置宿主会话 API 核对，不在 Phase 0 代码）。
- D5/R1 冲突策略与产物分类；R2 参数兼容矩阵/超时拆分/refreshBaseline；R3 默认 fail；R4 无全局 compat 开关、显式旧参数；R5 SHA-256/MD5 严格校验与流式哈希；R6 文件身份/校验/TTL 分离；R7 前置调查；R8 Phase 0 范围与顺序。
- 8 条补充规则：显式/默认 fail 区分；force/reverify 语义；artifact/verification 分离（不用 valid）；可信来源等级；TaskStore 原子领取/create 唯一；URL 查询顺序/签名与路径跨平台/符号链接；fileId 不可得不得快速复用；Memory 契约 vs Phase 1 生产验证分离。
- R8 特别要求：Phase 0 不实现完整 TaskService/Worker/FileTaskStore/EWMA/调度/新 MCP 工具；EWMA/路由评分/熔断/动态换线在 Phase 2 逐步引入（PREDICTION-ENGINE 文档仅设计）。

## 三、边界声明

- 本文件记录 Phase 0 冻结与 D1–D6 修订决定；Phase 0 实现已提交到内核与插件仓库（内核 `ede89dd` + 本次修订提交；插件测试仓库文档更新见交付记录）。后续阶段仍须每阶段独立提交、完整测试、汇报并保留回滚点；当前等待舰长确认后再进入 Phase 1。
- 后续顺序固定：Phase 0 → 前置修复 → Phase 1 → Phase 2 → Phase 3 → Phase 4；每阶段独立提交、完整测试、汇报结果、保留回滚点；不得降低断言、跳过必要测试或伪造成功。

---
