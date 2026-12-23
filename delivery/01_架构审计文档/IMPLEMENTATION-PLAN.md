# dsh-download-router × multiroute-dl 架构升级实施计划（规划稿 · 未执行）

> 配套文档：`AUDIT-REPORT.md`（审计证据与差距矩阵）、`FILE-CHANGE-MAP.md`（文件级改动映射）  
> 依据：《dsh-download-router 下一代智能下载架构优化方案.docx》方案稿 v1.0 + 本次源码审计结论  
> 状态：仅规划；**未修改任何源代码，未执行任何重构**。本计划中的新文件/新接口/新数据结构均为“预计”，需你确认第 14 节的决策点后再进入实施。

---

## 1. 目标架构

四层职责边界与方案文档一致，但基于现状补充“DSH 原生插件 → 通用任务服务 → 独立 Worker → 内核适配器”的落地路径：

```mermaid
flowchart TB
  subgraph L1[AI Agent 接入层]
    DSH[DSH 插件 dsh-download-router<br/>工具：download / status / baseline / probe / cancel]
    UI[client 面板]
  end
  subgraph L2[任务服务层 TaskService（与传输协议无关）]
    API[统一入口 API：submit/wait/status/cancel/result]
    POL[策略器：来源识别协调 + 安全门面 + 同步/异步分流]
    PRED[耗时预测 PredictionEngine]
    TASK[TaskStore 持久化任务 + 状态机 + 审计事件]
    EXEC[执行器协调：队列/并发/锁租约/恢复]
  end
  subgraph L3[Worker 进程 / 下载执行]
    W[独立 Worker（detached/可重启重连）<br/>任务 lease + 心跳 + 取消通道]
    K[multiroute-dl 内核<br/>路由调度 / 适配器 / 引擎 / 续传 / 校验]
  end
  subgraph L4[网络与存储]
    N[HTTP/Git/HF/npm/PyPI/视频等远端]
    FS[允许写入根 + 数据目录]
  end
  DSH --> API --> POL --> PRED
  POL --> TASK
  POL --> EXEC --> W
  UI --> TASK
  W --> TASK
  W --> K --> N
  K --> FS
  W --> FS
```

- **插件（dsh-download-router）**：保留 DSH 原生工具与权限服务接入、面板、同源 API；工具回调变薄，只做参数校验、权限天花板计算、调用 TaskService。**不引入 MCP 协议依赖**；如未来要跨 Agent 复用，新增独立 MCP 适配层调用同一 TaskService/Worker（阶段四）。
- **TaskService**：与协议无关的模块（放在插件仓库 `dsh/task/` 或独立共享包，实施时确认）；管理 Task 持久化、状态机、同步等待/后台执行、预测决策、取消、恢复、结果格式化。
- **Worker**：长生命周期进程，脱离 DSH 宿主与工具调用；持有任务 lease，驱动内核执行，写进度/事件；宿主重启后可被重新发现或由新宿主拉起接管。
- **内核（multiroute-dl）**：继续负责来源适配、线路调度、传输执行、重试/续传/校验；新增任务执行接口（接受 task_id、临时路径、取消/进度通道）与统计持久化；不再决定“同步还是异步等待”（那是 TaskService 的策略），但提供预测所需的速度/延迟/大小数据。
- **进程间通信（IPC）**：**不使用管道**（沙箱中 Node 管道会 EPERM，这是现有代码用临时文件的原因）。采用任务目录文件协议：`<dataDir>/tasks/<task_id>/` 下 `request.json / state.json / progress.json / events.jsonl / cancel.flag / result.json`，全部原子替换（临时文件+rename）；Worker 轮询/事件驱动。后续如需低延迟，可评估本地 loopback HTTP + 会话令牌（仍受权限约束），但 Phase 1 用文件协议最兼容。

---

## 2. 改造优先级

| 优先级 | 内容 | 理由 |
| --- | --- | --- |
| P0-立即（前置） | 修正确性缺陷 + 安全门面：special 失败回落、续传资源校验、临时文件/覆盖、DNS/IP 绑定、凭据脱敏 | 不修这些，任何后台化/恢复都会把错误放大；且属于用户可感知的正确性/安全问题 |
| P0 核心（阶段一） | 任务模型/状态机/唯一 task_id；TaskStore 持久化；Worker 执行器与任务锁/租约；同步等待与后台同一任务；sync→background 不重启；取消；状态查询/结果获取；恢复；预测与分流；进程树终止与清理 | 方案要求的核心能力全部在此；没有它，后续评分/面板/多来源都无落脚点 |
| P1 性能（阶段二） | 路由统计与综合评分、域名记忆、熔断/半开、下载中动态换线、可靠续传、重试策略、完整性校验、来源适配器接口与实现 | 依赖阶段一的任务身份、持久化统计与取消/清理能力 |
| P1 产品化（阶段三） | 精简结构化结果、工具集扩展（cancel/status(task_id)/结果获取）、面板队列/操作/ETA/校验状态/诊断、退避查询/宿主通知 | 依赖阶段一 API 稳定；UI 只消费任务服务数据 |
| P2 生态（阶段四） | GitHub/HF/npm/PyPI/Google Drive 扩展、独立 MCP 适配层、CLI/SDK、文档 | 按需推进，不阻塞核心 |

---

## 3. 模块改造方案

### 3.1 插件 host（dsh-download-router）

- 保留 `apply` 注册四个旧工具；新增对 TaskService 的初始化（存储目录、Worker 拉起/重连、旧 `tasks.json` 导入只读迁移）。
- `download` 工具：参数新增 `executionMode`（`auto|sync|background`，默认 `auto`）、`waitBudgetMs`（可选，单位毫秒，受工具超时上限截断）、`checksum`（可选，`sha256` 别名，`checksumType` 目前仅 sha256）；保留 `url/dest/sha256/timeoutMs/mode/special/refreshBaseline`。行为：
  - 校验权限（沿用 `buildRuntime`，统一生成一次 `effectivePolicy` 传给内核）；
  - `submit` 创建/复用任务 → 由策略器决定 sync 等待或 background 立即返回；
  - sync 等待不超过 `min(waitBudgetMs, 工具超时安全余量, 任务自身 timeout)`；预算到期返回 `accepted` + 同一 `task_id`，不取消任务；
  - 返回值扩展 schema（`status, task_id, execution_mode, estimated_seconds, confidence, path, size, verified, error_code, retryable` 等；保留 `text, ok, path` 旧字段与可读摘要）。
- `download_status`：保持无参行为（系统状态：权限、目录、代理、后端、基准、路径表），新增可选 `task_id` 返回单任务结构化状态/预测/进度；新增分页 `limit/offset/cursor` 返回任务列表（按会话授权范围过滤，默认只返回当前会话任务，需确认 D4）。旧调用不变。
- `download_baseline`：保留；底层写入路由统计需与 `baseline` 兼容。
- `download_probe`：保留；输出精简摘要 + 可选 `detail:true` 才返回全表（默认给可用候选与最快路径，降低 Token；需确认是否改变默认）。
- `download_cancel`（新工具，需确认名称）：参数 `task_id`、可选 `force`；调用 TaskService 取消（协作式取消标志 → Worker 终止进程树 → 状态 `canceled`）。
- `GET /api/download-router/tasks`：保留旧字段；增加任务详情接口（如 `GET /api/download-router/tasks?task_id=` 或 `/tasks/<id>`）与操作接口（取消/重试由工具或 API 完成，需 CSRF/同源校验已有）；面板改为消费 TaskService 视图。
- `killProcessTree` 逻辑从工具层抽到 Worker/内核共享工具；超时/取消统一走进程树终止。

### 3.2 内核（multiroute-dl）

- 新增任务执行入口（不改旧 `download()` 语义，做内部重构或包装）：`executeTask(taskCtx)`，输入 task_id、url、dest、tmpDir、policy/cfg、onProgress/event sink、cancel token；返回结果对象（含 `task_id`、错误码、校验状态、attempt 明细存本地）。
- 内核职责拆分：
  - `sources.js`：来源识别（URL 规则 + 必要响应探测；避免仅凭扩展名）；输出 `{kind, adapterId, confidence, reason}`。
  - `adapters/*`：统一接口（`detect/inspect/estimate/execute/resume/cancel/verify`）；HTTP 适配器包装现有 `transport`；Git/yt-dlp/GitHub/HF/PackageRegistry 等独立；**适配器不支持的能力显式抛 `UNSUPPORTED`，不得伪实现**。
  - `scheduler.js + routeStats.js`：在现有 `planRoutes/judgeProbe/rankCandidates` 基础上做评分与熔断（默认 `legacy` 模式保持现有行为，`smart` 灰度）。
  - `prediction.js`：纯函数预测器（EWMA、置信度、ETA），供插件 TaskService 与内核共用（放内核并从插件 import 或复制？建议放内核 `lib/prediction.js` 由插件通过同一依赖引入；若插件走 CLI 子进程无法直接 import，可放共享 JS 文件或插件侧实现同一规范并有契约测试——实施时确认，见第 4 节）。
  - `taskRunner.js / `worker.js`：消费任务目录协议，维护 `dest.part` 为任务唯一临时文件，写进度/事件，响应取消。
- 修 special 路径缺陷：`special` 失败必须返回失败（或按适配器 fallback 规则仅在同来源内回退），**不得落入通用 HTTP 候选**；对 yt-dlp/git 的失败产物做清理；git 已存在目录的 `fetch` 后需明确结果语义（是否 checkout/保留本地修改，返回 commit）。
- 完整性校验独立为 `verify` 阶段：仅在需要时（用户提供校验值/来源可信校验/配置总是校验）执行；sha256 计算失败或缺失不得判 `verified:true`；长度校验覆盖所有栈；错误码 `CHECKSUM_MISMATCH` 等。

### 3.3 持久化与恢复

见第 9 节。

### 3.4 安全门面

见第 11 节。

### 3.5 面板（client/client.js）

- 保持头部按钮 order 110 与 overlay 面板位置；轮询间隔改指数退避（活跃任务 1s→2s→4s，上限 10s；无任务时可 15s；面板不可见/关闭时降低频率），若宿主支持事件通知再接事件。
- 任务卡片：状态、阶段、进度、速度、ETA、当前线路、校验结果、续传状态、错误码/可重试；操作按钮按 TaskService 能力返回显示（取消/重试/打开目录/复制路径）；分区：进行中/排队/已完成/失败；诊断入口（本地详情仅本地展示）。
- 只读消费后端数据，不维护第二套任务状态；保持旧 API 字段兼容。

---

## 4. 技术选型及理由

| 决策 | 选择 | 理由 |
| --- | --- | --- |
| 语言/运行时 | 继续 Node.js ESM；保持内核零运行时依赖；插件要求保持 node>=18（除非 D6 同意提升） | 兼容现有用户与发布方式；DSH 插件宿主运行环境不引入新依赖 |
| 任务存储 Phase 1 | **每任务 JSON 文件（原子替换）+ 任务锁目录/租约 + 事件 JSONL**（TaskStore 接口抽象） | 零依赖、Node>=18 兼容、崩溃原子性可由 rename 保证；单机单 Worker 场景够用；后续切 SQLite 不改调用方 |
| 任务存储 Phase 1b/2 | 可选 SQLite（`node:sqlite` 需 Node 22.5+；`better-sqlite3` 原生依赖） | 多 Worker/高并发查询/上万任务时收益明显；代价是兼容性/依赖决策，先抽象接口再切换（D2/D3 决策） |
| IPC | 文件协议（任务目录）+ 原子 JSON + 取消标志；不用管道 | 已有代码证明 Windows 沙箱下 Node 管道 spawn 会 EPERM；文件协议可跨宿主重启、可审计、可调试 |
| Worker 形态 | 独立 detached 子进程（Node），按需常驻；宿主启动时发现存活 Worker 或拉起 | 后台任务必须脱离工具调用与宿主进程；需要任务 lease + 心跳 + 优雅退出；决策 D3 |
| 预测算法 | EWMA（α 可配置）+ 分组历史 + 置信度启发式；不用 ML | 可解释、可单测、数据量小；避免过早引入机器学习 |
| 调度评分 | 可解释加权规则（权重配置化）+ 熔断状态机；legacy/smart 双模式 | 先保证行为可解释与可回滚；权重需真实数据校准 |
| 来源适配 | 适配器接口 + 能力声明 + 注册表；HTTP 复用现有 transport 栈 | 不强迫所有来源走 HTTP 多线路；特殊来源保留专用工具但统一到适配器接口 |
| 版本契约 | CLI 增加 `contractVersion` 与 capabilities 查询；插件启动/调用检查兼容范围 | 版本化、可测试、可给修复指引 |
| 取消/超时 | 统一进程树终止（Windows taskkill /T /F，POSIX 进程组/负 pid）+ 协作取消文件/AbortSignal；内层与总超时都走共享 helper | 修复现有内层只杀直接子进程的泄漏 |
| 结果格式 | 工具返回结构化对象 + 人类可读 `text`；默认精简，详细 `attempts/tiers` 仅本地日志/可选 detail | 降低 Token；保留兼容 |

---

## 5. 数据结构设计

### 5.1 TaskRecord（持久化，建议字段）

```json
{
  "schemaVersion": 1,
  "taskId": "dl-<uuid/ulid>",
  "sessionId": "...",
  "createdAt": "ISO8601",
  "updatedAt": "ISO8601",
  "state": "queued|inspecting|probing|running|verifying|completed|failed|canceled|interrupted|recovering",
  "waitPolicy": "auto|sync|background",
  "waitBudgetMs": 30000,
  "source": { "url": "...", "kind": "http|github_release|git|video|huggingface|npm|pypi|unknown", "adapter": "http", "adapterConfidence": 0.9 },
  "request": { "dest": "...", "sha256": null, "checksumType": null, "timeoutMs": 600000, "special": null, "refreshBaseline": false, "overwrite": false, "mirrors": true },
  "dest": { "path": "...", "tmpPath": "<dataDir>/tasks/<id>/download.part", "size": 0, "overwritten": false },
  "progress": { "bytes": 0, "total": null, "speedBps": 0, "phase": "preparing", "route": null, "via": null },
  "prediction": { "estimatedTotalSeconds": null, "remainingSeconds": null, "confidence": 0, "model": "ewma-v1", "updatedAt": null },
  "attempts": [ { "n": 1, "adapter": "http", "route": "node-proxy", "urlTag": "origin", "startedAt": "...", "endedAt": "...", "ok": false, "bytes": 0, "kbps": 0, "httpStatus": null, "errorCode": null, "error": "..." } ],
  "verification": { "requested": true, "status": "pending|verified|mismatch|size_only|unverified", "algo": "sha256", "expected": null, "actual": null },
  "resourceIdentity": { "etag": null, "lastModified": null, "total": null, "acceptRanges": null },
  "error": { "code": null, "message": null, "retryable": null },
  "owner": { "workerId": "...", "pid": 1234, "host": "...", "leaseUntil": "ISO8601", "heartbeatAt": "ISO8601" },
  "result": null,
  "contractVersion": 1
}
```

### 5.2 任务目录布局（文件协议）

```
<dataDir>/
  tasks/
    <task_id>/
      request.json      # 不可变提交请求（含策略/权限快照 id）
      state.json        # 当前 TaskRecord（原子替换）
      progress.json     # 高频进度（节流写，字段同 progress/prediction）
      events.jsonl      # 追加式审计事件（state/attempt/route/error，脱敏）
      cancel.flag       # 取消请求（含时间/发出方）
      result.json       # 终态结果摘要（可选，state.json 已含）
      download.part     # 任务唯一临时下载文件（或适配器子目录）
  leases/             # 或 tasks/<id>/lease.lock
  stats/
    routes.json       # 路由统计（按 domain/route/proxy/adapter/mode 聚合）
  baselines/          # 旧 baseline.<mode>.json 兼容读取位置
  history.jsonl       # 兼容旧历史（只追加，不再作为权威状态）
  tasks.json          # 旧插件历史（启动时一次性只读导入，不删除）
```

### 5.3 接口请求/响应（契约草案，实施前写 API-CONTRACT.md 冻结）

- 提交（内部 TaskService API）：`{url, dest?, executionMode?, waitBudgetMs?, checksum?, sha256?, timeoutMs?, mode?, special?, refreshBaseline?, overwrite?} + caller(sessionId) + policySnapshot`。
- 同步等待返回（completed）：`{status:"completed", task_id, filename, path, size, verified, execution_mode, estimated_seconds, duration_ms}`，精简；默认不含 attempts/tiers。
- 受理返回（accepted/background）：`{status:"accepted", task_id, execution_mode:"background", estimated_seconds, confidence}`（或 `queued`）。
- 进行中查询：`{status:"running", task_id, progress:{downloaded,total,speed_bps}, prediction:{remaining_seconds,confidence}, route?}`。
- 失败：`{status:"failed", task_id, error_code, retryable, message(可选简短)}`；错误码枚举按方案附录 A（`NETWORK_UNAVAILABLE/SOURCE_CHANGED/RANGE_NOT_SUPPORTED/CHECKSUM_MISMATCH/DESTINATION_DENIED/RESOURCE_LIMIT/ENGINE_UNAVAILABLE` 等，实施前补齐）。
- 事件（本地 events.jsonl）：`{ts, taskId, type, from?, to?, data}`，敏感字段统一经 `redactURL/redactHeaders`。

---

## 6. 任务状态机

| 状态 | 含义 | 进入条件 | 允许后继 |
| --- | --- | --- | --- |
| queued | 已受理等待执行 | submit 成功、等待并发槽位 | inspecting / canceled |
| inspecting | 来源识别与资源探测（大小/Range/ETag） | Worker 取得 lease | probing / failed / canceled |
| probing | 线路评估（测速/统计） | inspect 成功 | running / failed / canceled |
| running | 正在下载 | 选定执行线路/适配器 | verifying / failed / canceled / interrupted |
| verifying | 完整性校验 | 下载完成 | completed / failed / canceled |
| completed | 成功终态 | 校验通过或按策略无需校验（verification.status 显式） | 无 |
| failed | 失败终态 | 不可恢复错误/重试耗尽 | 无（重试=新任务或明确 retry 操作） |
| canceled | 取消终态 | 取消请求被确认或强制终止完成 | 无 |
| interrupted | 意外中断（租约过期/进程消失/宿主崩溃后首次发现） | recovery 检查前 | recovering / failed / canceled |
| recovering | 恢复检查中 | 恢复器取得任务锁且确认无活跃 lease | running（续传）/ queued（安全重头）/ failed |

**不变式**：
- 状态只能按表迁移；每次迁移原子写 state.json + 追加 events.jsonl；终态不可逆（重试是显式新任务/新 attempt 组且保留 parentTaskId）。
- **同步与异步不是状态**：同一 Task 无论调用方是否等待都按上述状态执行；`waitPolicy` 仅存在于请求元数据。
- 任何时刻一个 Task 最多一个有效执行者：Worker 持 lease（`owner.workerId+leaseUntil` 心跳续租），接管/恢复必须验证旧 lease 过期或旧 Worker 存活检查失败并原子替换 owner（CAS）。
- 取消：设 `cancel.flag`；Worker 在下一次检查点协作中止 → 终止传输子进程树 → 清理任务临时文件（按策略）→ 写 `canceled`；强制取消在租约超时后由恢复器接管并终止进程树。
- 终态后不得再被 Worker 写进度（版本号/lease 校验）。

---

## 7. 同步与异步决策机制

- **参数**：`executionMode: auto|sync|background`（默认 `auto`）；`waitBudgetMs`（默认例如 30000，可配置；工具层宿主超时上限必须 > waitBudgetMs + 清理余量，当前 download 工具 15min 固定超时需改写为静态上限并验证 `timeoutMs + waitBudgetMs` 不越过它）。旧 `mode` 不改义。
- **提交与执行分离**：工具 `execute` 只做 `TaskService.submit()`；TaskService 立即持久化任务并交给 Worker（或排队）；Worker 不等调用方，开始执行。
- **auto 决策**（在 inspect 得到 total 与探针速度后、以及后续动态重估时）：
  1. 若 `executionMode==='sync'`：sync 等待，最长 `waitBudgetMs`（受工具安全余量约束），到期自动转“返回 task_id + 后台继续”（不取消、不重启）。
  2. 若 `executionMode==='background'`：立即返回 `accepted`。
  3. auto：用 `estimateTotalSeconds` 与 `confidence`：
     - 预测 ≤ `syncMaxSeconds`（默认 15s）且 `confidence ≥ minConfidence` 且 `waitBudgetMs ≥ 预测 + 余量` → sync 等待；
     - 预测在 `[syncMaxSeconds, asyncMinSeconds]`（默认 15–45s）：若 `confidence` 足够且 `waitBudgetMs` 覆盖预测+余量 → sync；否则 background；
     - 预测 > `asyncMinSeconds`（默认 45s）→ background；
     - 无法可靠预测（total 未知/样本不足/置信度低）→ 先做短探测（受预算）；仍不可靠 → background 或等 inspect 后重评；
  4. 若 sync 等待过程中 ETA 被动态重估为明显超出预算：**不改任务，不重启**；等待者（工具调用）在预算点返回 `{status:"accepted", task_id, execution_mode:"background", ...}`，Worker 继续；工具实现应支持“等待事件或预算超时先返回”。
- **伪代码**：
  ```
  submit(): task = store.create(...); enqueue(task.id); return task
  wait(taskId, budgetMs):
    loop:
      t = store.load(taskId)
      if t.state in FINAL: return resultOf(t)
      if remainingBudget <= 0: return accepted(taskId, t.prediction)   # 同一任务继续
      waitForStateChangeOrPredictTick(min(remain, tick))
  ```
- **不重复**：转后台不新 spawn 执行器；Worker 在 submit 后只由执行器协调器启动一次并持 lease；工具返回只是停止等待。
- **通知/轮询**：默认返回后由 Agent 以退避间隔（例如 1s→2s→5s→10s→30s，带抖动）查询 `download_status(task_id=…)`，或在会话结束时用宿主支持的通知机制（不假设 MCP 支持推送；DSH 宿主是否可推送需在阶段三验证，未知则只用退避查询）。

---

## 8. 下载耗时预测方案

- **纯函数模块**：`lib/prediction.js`（或共享包），输入：`totalBytes, downloadedBytes, currentSpeedBps, probeSpeedBps, routeHistory{ewmaSpeedBps, samples, cv, successRate, avgInitMs, avgVerifyBytesPerSec}, routeId, mode, proxyState, retryStats, confidenceParams, now`；输出 `{remainingSeconds, totalSeconds, confidence, inputsUsed, updatedAt}`。**没有副作用，可单测**。
- **公式**：
  - `S_remaining = max(0, total - downloaded)`（total 未知 → 低置信度，用已观测字节/时间外推并尽快从响应头/探测补全）。
  - `V_effective = clamp( w_now * V_now_ewma + w_hist * V_hist_ewma, vMin, vMax )`，其中 `V_now_ewma` 是当前任务滑动窗口（时间加权或字节加权 EWMA，`α_now≈0.2–0.3`），`V_hist_ewma` 是分组历史 EWMA（`α_hist≈0.1–0.2`），权重随样本数与置信度调整；冷启动时 `V_hist` 用探针 kbps / 基准 kbps。
  - `T_download = S_remaining / V_effective`（单位统一为秒/字节，内部用 bytes/s；当前内核 kbps 是 KiB/s，注意换算与命名）。
  - `T_init = max(0, observedProbeMs - probeTransferMs) + historicalInitMs`（从中位/EWMA 估计，含 DNS/TLS/连接/首字节）。
  - `T_verify = verifyRequested ? (S_total / estimatedHashBytesPerSec + readLatency) : 0`；若暂不校验则 0 并标注。
  - `T_retry_expected = Σ_{retryable errors} p_err * (avgAttemptSeconds)` 或简化 `failRate_hist * avgRetryOverhead`，上限受 timeout 约束。
  - `T_total = T_init + T_download + T_verify + T_retry_expected`。
- **置信度**：`confidence = f(sampleCount, cv, totalKnown, recentSwitches, sourceType)`；输出 0–1。无历史且 total 未知 → 低（<0.3）；有基线/探针 + total 已知 + 样本≥N 且 cv 小 → 高（≥0.7）。阈值可配置。
- **分组**：`(registrable domain, routeId/stack+proxy, adapter, mode, proxyState)`；先只用域名+线路+模式（不引入 Public Suffix 依赖，可用 host+最后两级近似，注明局限）；避免不同来源互相污染；样本按时间衰减（半衰 7 天，可配）。
- **动态重估**：Worker 在下载期间按进度事件（例如每 1–2s 或每 10% 变化）更新 `V_now_ewma` 并重算；状态机 `prediction.updatedAt` 更新并写事件；跨阈值（ETA 由 sync 区间跳到 background 区间）只更新等待者的判断，不改变任务身份/执行器/临时文件。偏差统计（预测 vs 实际）落盘用于后续校准。
- **冷启动**：无历史时用本次 probe kbps（已有）与 total；若 probe 未给 total，inspect 阶段 HEAD/Range 探测（在时限内）取 Content-Length/Content-Range；拿不到则置信度低，倾向 background（方案：不确定时优先后台）。
- **验证**：离线回放 `history.jsonl` + 新任务的 prediction vs actual，输出 MAE/中位数相对误差/P90/分流混淆矩阵；未经真实数据校准不承诺 20%/90% 指标（方案目标仅作验收目标）。
- **配置**（全部可调，默认值初始参考）：`prediction.enabled`、`ewmaAlphaNow`、`ewmaAlphaHistory`、`halfLifeDays`、`syncMaxSeconds:15`、`asyncMinSeconds:45`、`minConfidence`、`waitBudgetMs:30000`、`verifySpeedBytesPerSec` 等。

---

## 9. 后台任务持久化与恢复方案

- **存储选型**：Phase 1 用文件型 TaskStore（见 5.2；选项 A）；理由与 SQLite 对比见 AUDIT-REPORT 6.3 与本文第 4 节。SQLite 切换条件：多 Worker 并发写/任务量>N/复杂查询需要，或 D2 选择直接用 SQLite。
- **原子性**：所有状态写 `state.json.tmp → fsync → rename`；事件 append `events.jsonl`（单写者、追加）；进度文件节流 + 原子 rename；解析失败时保留损坏文件到 `.corrupt-<ts>` 并回退上一个检查点/旧 `tasks.json`（只读迁移）。
- **锁与租约**：Worker 启动取得 `leases/<task_id>.lock`（独占创建），内容 `{workerId,pid,host,startedAt,leaseUntil,heartbeatAt`；心跳每 `leaseTtl/3`（例如 TTL 15s，心跳 5s）；恢复器仅在 `now > leaseUntil + grace` 或确认进程不存活（同机 pid 检查；跨机不可用）时接管；接管前 CAS 替换 owner。
- **恢复流程（启动/定期扫描）**：
  1. 扫描 `tasks/*/state.json` 中非终态任务；读取 `owner` 与 `lease`；
  2. 若 lease 仍有效且 Worker 可联系（心跳新鲜/pid 存活）→ 不接管，继续观察；
  3. 若 lease 过期/进程消失 → 状态置 `interrupted` → 进入 `recovering`（持锁，单恢复者）；
  4. 校验 `download.part` 长度/所属 task_id/路径安全；必要时读 `resourceIdentity`（ETag/Last-Modified/total/acceptRanges）；
  5. 重新探测远端（带超时、受安全门面约束）：比对 ETag/Last-Modified/长度；若资源变化或服务器不支持 Range：清理该任务临时文件，回到 `queued` 以“从零重下”策略重试（同一 task_id，新 attempt，记录 SOURCE_CHANGED/RANGE_NOT_SUPPORTED，受最大重试次数限制）；
  6. 资源一致且支持 Range：以 `Range: bytes=<partSize>-` + `If-Range` 续传；校验 Content-Range 起始/总长与期望一致后才 append；任何不一致 → 判失败/重来，不拼接；
  7. 原进程若仍存活但失去租约：先尝试通过取消通道终止其进程树（取消标志+pid/worker 检查）；不能确认死亡时不得启动第二个执行器写同一文件（等待/报错给用户）；
  8. 恢复结果写事件与错误码；恢复失败必须为 `failed` 并给明确原因（如 `RESUME_UNSAFE`/`SOURCE_CHANGED`），不得伪装 running/completed。
- **幂等/重复任务识别**：可选 `idempotencyKey`（调用方可选传；或默认对同一 session+url+dest 的 queued/running 任务返回既有 task_id，需要决策 D5）；重复提交不创建第二个执行器。
- **任务取消/超时/清理**：取消见第 6 节；任务 `timeoutMs` 由 Worker 计时并触发协作取消→杀进程树→`failed`（`TIMEOUT`）；保留期 `taskRetentionDays`（默认 30 可配）过期清理历史任务与临时目录；启动时清理无主孤儿临时目录（超过 grace 且无 active task）；失败任务保留 `state.json` 与脱敏事件，按策略保留 `download.part` TTL（默认失败即清或保留供手动续传，需配置/决策）。
- **并发/队列初始参考值（待压测校准）**：全局并发任务 3、等待队列上限 100、单任务自动重试 3 次（按错误类型）、同域名并发 2、历史保留 30 天；全部配置化，不硬编码在业务逻辑。
- **旧数据兼容**：启动时只读检测旧 `tasks.json`（插件）与 `history.jsonl`（内核）；`tasks.json` 导入为非活跃历史记录（state 映射：running→interrupted，done→completed，failed→failed），不删除原文件；`baseline.<mode>.json` 继续作为 legacy 调度/初始统计来源读取。

---

## 10. 线路调度升级方案

- **默认保持 legacy**：`scheduler.mode: legacy|smart`（或 `routing.smartEnabled`），默认 legacy 完全复现现算法；smart 灰度开启，便于回滚与对比。
- **统计仓库 `routeStats.js`**：
  - 键：`(host eTLD+1 近似, routeId, proxyOn, adapter, mode, networkSignature?)`；网络签名先只含代理开关与模式，避免过拟合。
  - 每条记录：`emaKbpsProbe / emaKbpsActual / samples / successCount / failCount / consecutiveFailures / emaInitMs / emaJitter / lastUsedAt / lastFailureAt / cooldownUntil / halfOpenInFlight`。
  - 更新点：每次 probe（成功/失败/kbps/ms/total）、每次 fetch attempt（成功/失败/错误码/实际 kbps/bytes/ms）；成功/失败后更新时间衰减；落盘到 `stats/routes.json`（原子写，节流写）。
- **评分**：`Score_i = wV*V + wR*R + wS*S + wL*L + wH*H`；归一化：
  - `V`：本域名统计的 emaKbpsActual（无则 probe kbps/基准）在候选集合内 max-min 归一或相对基准比值截断到 0–1；
  - `R`：`successCount/(successCount+failCount)`（带平滑先验，例如 (s+1)/(s+f+2)）；
  - `S`：稳定性 = 1 − min(1, cv 或中断率归一)；缺样本用中性 0.5；
  - `L`：延迟分 = 1 − initMs/上限 归一；
  - `H`：近期可靠度 = 时间衰减后的加权成功率；缺样本中性。
  - 权重默认 0.35/0.20/0.20/0.15/0.10，可配置；缺样本有先验避免误杀新路线；所有分量 0–1。
- **熔断**：连续失败 `breaker.failures`（默认 3）或窗口失败率 ≥ 阈值 → 该键 `cooldownUntil = now + cooldownSeconds`（默认 60s，指数可配）；冷却结束后进入 half-open：仅放 1 个探测/任务，成功恢复计数、失败延长冷却；熔断仅作用于该键（域名×线路×代理×适配器），不能封整条代理或整个栈。
- **选择流程（smart）**：来源识别→inspect→候选生成（沿用 planRoutes/镜像/适配器）→ 过滤熔断中/不可用→ 探针速度（保留，用于更新统计与冷启动）→ 评分排序（同 tier 内；跨 tier 仅当高 tier 评分超过阈值且开关允许）→ 依次尝试；失败记入统计并触发下一次选择。预测速度使用 `V_effective` 分组历史。
- **下载中动态换线**：仅当持续低速（滑动窗口 `V_now < route.expected * lowSpeedRatio` 持续 `lowSpeedSeconds`）或收到可重试错误；切换前核验资源身份（ETag/Last-Modified/total/Range 支持）并保存进度；能安全续传则带 Range 换线（服务器需接受 Range 且返回 206 与 Content-Range 一致）；否则停止旧传输、清理临时文件、按“从头下载”策略继续（同一任务、新 attempt）。绝不拼接不同资源。
- **记录**：每个任务记录候选评分明细/预测速度/实际速度/选择结果/切换事件（本地 events.jsonl，默认不返回给模型）；对比指标用于校准权重。
- **兼容**：旧 `baseline` 文件继续读；`judgeProbe/rankCandidates/floorCandidates` 导出函数与行为保留（测试断言不破坏）；smart 模式有独立测试与灰度开关；配置项默认值保持 legacy。

---

## 11. 安全改进方案

按“统一安全门面”实施，所有适配器/栈共用，禁止绕过：

1. **URL 与 DNS/IP**：
   - `validateTarget` 升级：解析 A/AAAA（全部结果），对每个解析地址做 CIDR 检查：IPv4（0.0.0.0/8、10/8、100.64/10、127/8、169.254/16、172.16/12、192.0.0/24、192.0.2/24、192.168/16、198.18/15、198.51.100/24、203.0.113/24、224/4、240/4、255.255.255.252 等）与 IPv6（::/128、::1/128、fc00::/7、fe80::/10 全段、ff00::/8、2001:db8::/32、64:ff9b::/96、2002::/16、IPv4-mapped 等）；条件允许时使用成熟 IP 分类库或维护经过测试的 CIDR 表。
   - **连接绑定**：解析时得到已校验 IP 列表，连接这些 IP；Node 用自定义 `lookup`/Agent 固定地址并保留 Host/SNI；curl 可用 `--resolve host:port:ip`（或禁用自动重定向后自建连接）；对无法固定 IP 的栈（wget/aria2/iwr/bits 等）二选一：降级为不可用/需用户显式允许，或仅在 verify 后校验远端地址；BITS 必须先解决重定向控制问题否则移出自动兜底。建连后校验 `socket.remoteAddress` 作为第二道防线。
   - 所有重定向跳都重新做 DNS+CIDR 校验与绑定；限制跳数/协议（仅 http/https）/禁止降级 https→http（可配）；跨域重定向不携带 Authorization/Cookie（当前 header 仅 Range/UA，需保持并加测试）。
2. **路径与文件**：
   - `validateDest` 保留 `realResolve`，写入时使用安全打开（拒绝跟随最终组件符号链接/独占创建临时文件）；写前再次校验祖先真实路径；默认 `overwrite:false`（目标存在→自动改名或报错，显式 overwrite 才覆盖）；任务临时文件在 `<dataDir>/tasks/<task_id>/` 内唯一；完成后原子 rename 到目标（同卷）或安全复制。
   - 不接受外部预置 `dest.part` 直接续传除非属于该 task 的元数据且通过资源身份校验。
3. **资源限制**（全部配置化，默认值待压测）：
   - `maxBytesPerTask`（例如 50GB 可配，超限取消）、`minFreeBytes`（保存前检查磁盘余量，写入过程监控可选）、`maxConcurrentTasks`（3）、`maxQueuedTasks`（100）、`perHostConcurrency`（2）、`maxRedirects`（6）、`maxTaskSeconds`（默认 600s，参数上限收紧）、`probeBytes/probeTimeoutMs` 上限；插件工具超时与 `timeoutMs/waitBudgetMs` 最大允许值对齐，参数不得突破上限。
4. **凭据与脱敏**：
   - 统一 `redact.js`：URL 中 userinfo、query 中敏感键（token/access_token/key/sig/signature/password/cookie 等，按白名单+黑名单规则）、代理 URL 凭据在入库/展示/日志/错误中脱敏；面板与工具返回默认显示脱敏 URL。
   - 代理凭据不通过命令行参数传递（curl/wget/aria2 可用配置文件/环境变量；yt-dlp/git 同理）；若工具只支持 argv，则使用受限权限临时配置文件并把凭据路径控制在工作区数据目录内、结束清理。
   - cookie 文件仅从配置/允许路径读取，不复制到任务历史；日志级别控制（DEBUG 仅本地）。
5. **子进程与进程树**：统一 `procUtils`（Linux 用 detached 进程组 kill(-pid)，Windows 用 `taskkill /T /F` 后再确认；spawn 失败/超时/取消都清理；内层超时也杀树）；校验工具路径；对 .cmd/.bat shim 显式经 shell 或解析；禁止 shell 拼接字符串参数（保持数组 API + PowerShell 单引号转义）。
6. **清理**：所有临时文件按 task_id 目录管理，任务终态/取消/失败/启动扫描按 TTL 清理；`pyCall` 异常路径清理 req/res；special 失败清理产物；数据目录/临时目录必须在最终允许根内（修 `pickWritableDir` 回退 tmpdir；read-only 下 status/probe 的临时文件改为允许根内或纯内存/不写，相应调整契约与测试）。
7. **权限一致性**：插件与内核共享同一份“最终允许根/destDir/dataDir/permission”计算结果（插件算完以不可变快照传给内核；内核复核但不重新解释出不同结果）；契约测试覆盖全部路径并纳入 CI（缺内核失败）。
8. **默认值不变差**：所有安全改动配回归测试；不因新架构放宽容许范围；已有权限测试断言必须继续通过。

---

## 12. 测试策略

| 层级 | 场景 | 工具/方法 |
| --- | --- | --- |
| 单元 | prediction（EWMA/置信度/未知 total/波动/冷启动）、scheduler 评分/归一化/熔断状态机、state machine 迁移与非法迁移拒绝、taskStore 原子性与损坏恢复、redact、CIDR 表全覆盖、参数校验/单位、错误码映射 | Node `node --test` 或现有 assert 脚本；纯函数可注入时钟；新增测试文件（见 FILE-CHANGE-MAP） |
| 契约 | 插件 TaskService ↔ 内核 Worker 的 request/state/progress/result/error JSON schema 双向校验；版本范围检查；旧 CLI 参数/结果兼容；权限/白名单/destDir/dataDir 两端一致 | 独立 `test-contract.mjs` 扩展；**缺内核=失败**；JSON schema + 真实内核 import/CLI 均跑 |
| 集成（本地 HTTP 服务器，不联网） | Range/206/416、Content-Length 截断、ETag/Last-Modified 变化、重定向（公网→私网/协议降级/多跳）、慢速/中断/超时、并发同 dest、多候选失败降级、sha256 正确/错误、python/curl/wget/aria2 栈（有工具时，缺工具按能力 skip 但 CI 矩阵中标记）、yt-dlp/git 可用桩程序（PATH 注入假脚本）验证特殊路径失败不回落 | Node `http.createServer` + fixture 工具脚本；可用 localhost 需 allowPrivateHosts 白名单仅测试配置；故障注入（响应延迟/中途断开/错误 Range） |
| 同步/异步 | auto 分流（短/中/长/未知/低置信度）、sync 转 background 保留 task_id/进度/临时文件、不重复 spawn 执行器、等待预算到期返回 accepted、显式 sync/background、工具层超时与等待预算交互 | 假 Worker/假时钟 + 真实本地服务器；断言进程数、临时文件 inode/mtime/长度不变 |
| 任务生命周期 | 取消（queued/running/verifying/已终态）、超时、失败清理、保留期、幂等重复提交、并发上限/队列/同域限制、跨进程锁 | Worker 子进程 + 真实 TaskStore；模拟杀进程（强杀 worker） |
| 恢复 | 重启后：资源一致续传成功；资源变化拒绝拼接（SOURCE_CHANGED）；服务器不支持 Range 从头下；临时文件损坏/缺失；双 Worker 竞争锁；原件被替换为符号链接；租约过期接管 | 本地服务器返回 ETag/If-Range；两级 worker 进程；故障注入 |
| 安全 | SSRF：域名解析到 127.0.0.1/私网/6to4/NAT64/fe90:: 等；DNS rebinding 模拟（两次解析不同 IP，断言连接被绑定/拒绝）；重定向每跳；路径穿越/符号链接/TOCTOU（写前替换）；覆盖保护；凭据脱敏；资源限制；进程树回收（Windows 实测） | 可注入 resolver 的测试接口（生产路径不弱化）；本地 DNS 桩/假 lookup；本地 HTTP 重定向；Windows 与 Linux CI（若能） |
| 预测验收 | 回放历史/仿真数据：P50/P90 误差、误超时率、不必要后台化率、置信度校准曲线 | 离线脚本（不伪造结果，报告样本量与分布） |
| 兼容回归 | 现有 60+6+35+5+12 测试全部继续通过（除明确修正的缺陷用例更新）；旧工具参数/返回字段/面板 API 字段兼容；旧 `tasks.json`/`baseline`/`history` 读取 | 现有套件 + 新兼容用例；发布前跑真实内核契约与本地集成；CI 缺核失败 |
| 性能/平台 | 并发 3/同域 2 初值压测校准；Windows 必须；Linux/macOS 尽力（方案要求平台兼容，CI 条件允许时） | 压测脚本 + 指标上报（不编造数值） |

**测试纪律**：不删除已有测试；不把失败改为 skip 来过关（除环境能力缺失的明确 skip 并在报告中列出）；新增功能必须带测试；阶段结束跑全量回归。

---

## 13. 版本兼容策略

- **语义化版本**：插件与内核各自独立 semver，不强求同号；记录兼容矩阵（例如 plugin 1.3.x ↔ kernel 1.1.x；plugin 1.4.x ↔ kernel 1.2.x）。在各自 `CHANGELOG` 与发布说明维护。
- **插件 engines**：保留 `engines.dsh` 范围，但发布/升级 DSH 时同步更新（操作手册已知风险：预发布范围会在正式版拒绝加载）；`engines.node` 保持 >=18 除非决策提升。
- **内核版本协商**：内核 CLI 增加 `--capabilities`（JSON：`name, version, contractVersion, features[], limits{}`）；结果 JSON 顶层增加 `contractVersion`；插件启动/首次调用校验 `contractVersion` 在支持范围，否则返回明确错误 `INCOMPATIBLE_KERNEL` 与修复指引（不静默失败）。保留旧 `--status` 字段。
- **接口新增原则**：只增不改；旧参数名（`mode`、`sha256`、`timeoutMs`、`special`、`refreshBaseline`）与旧返回字段（`ok, path, text, attempts, tiers, route, via, degraded` 等）保留；新增 `executionMode/waitBudgetMs/checksum`；如需废弃旧字段给 deprecation 提示，至少跨一个次版本保留。
- **默认行为**：smart 调度、自动校验、no-clobber 覆盖保护、后台化等以配置开关/默认值渐进切换；默认保持现有可观察行为，除非用户确认 D5 的默认变化。`scheduler.mode` 默认 `legacy`；`executionMode` 默认 `auto` 但需评估在无预测历史冷启动时是否会造成额外后台化（可由 `prediction.enabled=false` 回退同步等待，保持兼容）。
- **数据格式迁移**：`tasks.json`/`history.jsonl`/`baseline.*.json` 只读迁移、不删除原件；新 `schemaVersion` 写入；升级失败可回退旧版本（旧版忽略新文件）；state.json 损坏时保留损坏副本并尝试旧数据。
- **客户端半边**：保持 slots/id/order 与旧 API 字段；升级说明写明需重启 DSH 宿主才能加载新 client（既有事实）。
- **配置兼容**：新配置项全部有默认值且不影响旧键；不覆盖用户 profile patch；发布说明列出新增/废弃键；`shards` 等未实现键暂保留、标注 deprecated，不删除（D7）。
- **回滚**：每阶段独立提交/标签；新模块以开关关闭可回退旧逻辑（如 `taskService.mode: legacy|new` 过渡期）；数据库/目录只增不删，回滚安全。

---

## 14. 分阶段实施路线（含验收与回滚）

### Phase 0：设计冻结与测试地基（不改行为）
- 产出：`ARCHITECTURE.md` / `TASK-LIFECYCLE.md` / `PREDICTION-ENGINE.md` / `API-CONTRACT.md`（方案文档第 10 节要求）；冻结参数名、错误码、状态机、JSON schema。
- 测试：补本地测试基础设施（可配置本地 HTTP 服务器、故障注入、假 Worker、假时钟）；契约测试缺内核改失败；保留现有测试全部通过。
- 验收：四份文档评审通过；现有测试全绿；CI（或发布前脚本）可跑真实内核契约。
- 回滚：仅文档/测试，无运行时代码变更。

### Phase 1：核心架构（P0）——拆成小步，每步独立提交/回滚
- 1.1 修正确性/安全前置：special 失败不回落；sha256 缺失不判 verified；url 校验 DNS/IP + 完整 CIDR + 单测；临时文件/覆盖保护最小修复；内层进程树终止 helper。每项带回归测试。
- 1.2 TaskStore + TaskRecord/状态机：`taskStore.js`、`stateMachine.js`、task 目录布局、旧 `tasks.json` 只读导入、事件日志、原子写；单测（迁移、损坏恢复、并发锁）。
- 1.3 Worker 进程 + 文件协议：`worker.js`/`taskRunner.js`、lease/心跳/取消标志、内核 `executeTask` 接入（旧 `download()` 保留）；集成测试（真实 worker + 本地服务器 + 杀进程）。
- 1.4 TaskService + 工具接入：submit/wait/status/cancel/result；`download` 增加 `executionMode/waitBudgetMs`（旧参数默认兼容）；同步等待=等任务；预算到期返回同一 task_id；结果 schema 扩展；`download_status(task_id)`；`download_cancel`。
- 1.5 预测与分流：`prediction.js` + 配置 + 任务中动态重估 + auto 决策；用历史/回放校准阈值与 α（不承诺指标直到数据）。
- 1.6 持久化恢复：恢复器（lease 检查、接管、资源身份校验、Range 续传/拒绝拼接）、失败/清理策略、保留期、重启/崩溃集成测试。
- 1.7 安全收口：统一 permission 快照、read-only 零写临时文件/数据目录越界、凭据脱敏、资源限制初版、BITS 处理决策。
- 验收（阶段一完成标志）：同一任务可同步等待或后台执行；工具调用结束/宿主重启后后台任务继续；同一 task_id 可查询/取消/取结果；预算到期返回 accepted 且无重复执行器/无重新下载；重启后资源一致可续传、不一致明确失败；旧工具/旧参数/旧面板字段兼容；新增测试与全量回归通过；变更摘要与回滚点记录。
- 回滚：每小步独立提交/标签；`taskService.mode` 临时开关可退回旧工具执行路径（在 1.4 引入过渡开关，1.x 稳定后移除）。

### Phase 2：下载性能（P1）
- 2.1 routeStats 统计 + smart 评分（legacy 默认） + 熔断/半开；预测与实际对比记录；域名记忆。
- 2.2 下载中动态换线 + 资源身份校验 + 安全续传（If-Range/Content-Range 全栈验证）。
- 2.3 重试策略（错误分类、退避、可配置次数）与完整性校验独立阶段（size_only/verified/mismatch、长度校验覆盖所有栈、校验缺失不等于通过）。
- 2.4 来源适配器接口 + HTTP/GitHub/Git/yt-dlp/HF/npm/PyPI 适配器（按能力实现，不伪造）；适配器统一安全门面。
- 验收：典型故障（服务器不支持 Range、资源变化、慢路、限速/中断、校准校验失败）下可解释、可恢复；评分/熔断单测+集成；预测误差与分流指标报告；默认 legacy 兼容不变；测试回归全绿。
- 回滚：`scheduler.mode=legacy` 关闭 smart；适配器按来源开关；旧 special/镜像行为保留。

### Phase 3：Agent 产品化（P1）
- 3.1 精简结果结构与默认返回（status/task_id/estimated/verified/error_code）；详细日志本地；download_probe 默认摘要可配 detail。
- 3.2 任务列表/查询/取消/结果工具与 API；会话隔离与授权；退避查询建议；宿主通知能力调研（不假设 MCP 推送）。
- 3.3 面板：分区、ETA、线路、校验、续传、操作按钮（按能力）、轮询退避；保持旧字段/接口。
- 3.4 诊断 download_doctor（内部/状态页）；结构化脱敏日志。
- 验收：AI 只需一个 download 与少量查询/取消调用；默认返回 token 明显精简（用样本对比度量，不编造百分比）；面板与任务服务一致；旧面板接口兼容。
- 回滚：UI 与返回格式通过配置/版本开关；旧文本摘要保留。

### Phase 4：生态扩展（P2）
- Google Drive 等更多来源适配器、独立 MCP 适配层（调用同一 TaskService/Worker，非改插件协议）、CLI/SDK、跨 Agent 文档与兼容矩阵、平台矩阵 CI。
- 按实际需求推进，不阻塞前三阶段。

**每个阶段结束必须汇报**（按任务书第八节）：完成了什么；修改文件；新增接口；受影响旧接口；执行测试与结果；尚存问题；能否进入下一阶段；如何回滚。**本计划不预设任何阶段已完成；当前仅完成审计与规划。**

---

## 待你确认的决策点（进入实施前）

- **D1 定位**：维持 DSH 原生插件 + 以后/并行加独立 MCP 适配层；还是本次就要改成 MCP Server？（方案文档多次写 MCP，现状不是；改协议是新增适配层而非重写插件。）
- **D2 持久化**：Phase 1 零依赖文件型 TaskStore（推荐，兼容 Node>=18）还是直接 SQLite（需同意提升 Node 基线或引入原生依赖）？
- **D3 Worker 生命周期**：后台 Worker 是否允许脱离 DSH 宿主/会话长期运行（独立 detached 进程，跨宿主重启仍在下载，重启后重连接管）？还是绑定宿主进程（宿主退出即中断，仅做下次启动恢复）？
- **D4 兼容面**：确认新参数命名（`executionMode`、`waitBudgetMs` 毫秒、`checksum` 别名）与 `download_status` 扩展语义；任务查询默认按会话隔离还是全局（面板现有全局列表）？
- **D5 默认行为**：目标已存在默认不覆盖（no-clobber）是否接受？默认校验策略（仅用户要求时 vs 总是校验）？smart 调度默认 legacy 灰度是否接受？同 session+url+dest 幂等复用任务是否接受？
- **D6 Node 基线**：是否允许把内核/插件 Node 最低版本从 18 提升（仅在选择 node:sqlite/新语法时）？
- **D7 清理**：是否同意仅“标记 deprecated、不删除” `lib/index.legacy.js` 与 `shards` 等死代码/无效配置，等后续版本再删？（本次审计不删任何文件。）
- **D8 优先级**：是否按“先修正确性/安全前置 → Phase 1 核心 → Phase 2 性能 → Phase 3 产品化 → Phase 4 生态”的顺序推进；每小步单独确认还是一次性确认整个 Phase 1？

---

## 附：阶段一（核心架构）建议的最小首个改动单元（等你确认后才动手）

1. 提交基线标签/备份确认（检查两仓库 git status；当前仅未跟踪 CON）。
2. 先做专项修复 + 测试：special 失败回落（router.js）与 DNS 校验（guard.js）作为独立小提交（不动接口）；跑全量回归。
3. 设计文档 4 份评审。
4. 再开始 TaskStore/Worker/TaskService 的第一步（独立新模块，不替换旧路径），用开关灰度。

**再次说明**：本文档为规划，未执行任何代码修改；具体开始前需要你的明确确认（见 D1–D8）。
