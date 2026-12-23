# Phase 0 详细实施计划（设计与测试地基 · 未实施）

> 日期：2026-12-24  
> 状态：**仅提交实施计划，未修改任何项目源代码、配置或测试**。等待舰长确认后再进行 Phase 0 的首个代码提交。  
> 依据：舰长对 R1–R8 的回复；AUDIT-REPORT / IMPLEMENTATION-PLAN / FILE-CHANGE-MAP / D1-D8决策记录与D5四项策略技术设计。  
> 核心约束：Phase 0 不实现完整 TaskService、Worker、EWMA/调度、新 MCP 工具；只做设计文档、测试地基、纯函数、TaskStore 接口与可执行契约测试。前置安全修复另行独立测试并在 Worker 链路之前完成。

## 0. 本轮已明确的决策与设计结论（R1–R8）

| 项 | 固化结论 |
| --- | --- |
| R1 | 单文件产物支持 `fail / rename / overwrite`；目录/多文件产物仅支持 `fail / rename`，禁止 `overwrite`（显式指定也拒绝并报清晰错误）；产物类型按实际输出识别，不仅看工具类型；目录产物 `rename` 必须在任务开始写入前确定最终目标并通过目标声明保证并发任务不重名；重试沿用同一任务临时目录与最终目标路径。 |
| R2 | 幂等兼容判断除 `session + URL + dest` 外，还纳入规范化后的 `refreshBaseline / mirrors / special / checksum / verify`（active 任务另含执行参数 `timeoutMs / onConflict` 的兼容比较）；键参数不一致不得静默复用或忽略；运行中任务参数冻结；**任务执行超时 `timeoutMs` 与调用方等待预算 `waitBudgetMs` 拆分**（见 3.4）。 |
| R3 | 默认 `onConflict="fail"`，不自动改名、不静默覆盖；错误明确告知目标已存在及可行建议（文件可建议 rename/overwrite，目录只建议 rename）；先幂等复用判定再目标冲突判定；目标声明 + 单写者保证并发不双写同目标。 |
| R4 | 不增加全局 `compat.legacyDefaults`；保留显式 `overwrite:true`（仅单文件）与 `verify:"always"`；矛盾参数（如 `overwrite:true` + `onConflict:"fail"`）拒绝并返回清晰错误；新版默认仍为安全策略；本机可访问范围检查未发现大量旧默认依赖调用方（仅内部插件 CLI、`bin/dl.js`、`test-e2e.mjs`；外部 npm 消费者不可观测，因此保持配置简单，不预防性加全局开关）。 |
| R5 | 首批仅 `SHA-256`（推荐/默认）与 `MD5`（仅显式指定，API 结果/文档标注弱算法）；严格校验算法名、hex 长度与格式；必须用可信预期哈希比对；不匹配任务明确失败；结果记录 algo/expected/actual/status；大文件流式哈希；为后续算法预留注册接口。 |
| R6 | completed 复用默认 `size + mtime + fileId` 三项全部匹配才通过快速身份检查；不能获取可靠 fileId 或任一项不符不得直接复用；身份检查 != 完整性校验；支持显式强制重算 SHA-256 与可信预期比对；原任务校验结果/新请求校验要求必须兼容；复用有效期默认 30 天、可配置/可关闭，过期只影响复用不删除文件；日志/状态区分复用成功、失败、身份不匹配、强制重哈希；历史 completed 不得覆盖当前文件真实状态。 |
| R7 | 同意先核对 DSH 宿主 HTTP/客户端会话身份与切换 API 再做面板会话隔离与自动收起（前置调查项）。 |
| R8 | 确认 Phase 0 → 前置修复 → Phase 1 → Phase 2 → Phase 3 → Phase 4；**首个代码提交= Phase 0 设计与测试地基**；本次先提交详细实施计划，等待确认后实施。 |

---

## 1. 目录结构与 host-agnostic 归属（Phase 0 提案）

依据 D1（未来脱离 DSH、host-agnostic；保留 DSH 插件市场索引），Phase 0 起将 **host-agnostic 核心**放进内核仓库 `download-router`（npm 包 `multiroute-dl`，它本身就是无宿主的下载库/CLI），**dsh-download-router 只做 DSH 适配层**（工具注册、sandboxPolicy、webServer、面板、`market/index.json`）。这样未来 MCP/CLI/其他 Agent 适配层都消费同一核心，不需要从 DSH 插件里搬核心。

```text
E:\dsh-home\plugins\download-router\              # 核心 + 内核（multiroute-dl）
  docs/
    ARCHITECTURE.md
    TASK-LIFECYCLE.md
    API-CONTRACT.md
    PREDICTION-ENGINE.md
  lib/
    policy/
      conflict.js        # 文件/目录冲突策略纯函数
      checksum.js        # 算法/校验策略纯函数
      idempotency.js     # 规范化、参数兼容、复用决策纯函数
      timeouts.js        # 任务超时 vs 等待预算规范化纯函数
      errors.js          # 错误码常量（纯数据，可选）
    task/
      task-store.js      # TaskStore 接口定义（JSDoc typedef + 方法常量/校验；无生产实现）
    router.js / transport.js / ...   # Phase 0 不改为新执行链路（仅后续阶段）
  test/
    policy-conflict.mjs
    policy-checksum.mjs
    policy-idempotency.mjs
    policy-timeouts.mjs
    task-store-contract.mjs
    fixtures/
      memory-task-store.mjs   # 契约测试用的参考内存实现（仅测试，不是生产 FileTaskStore）
      local-http-server.mjs   # 本地 HTTP fixture（无公网依赖）
    local-fixture.mjs         # fixture 自检
  package.json / CHANGELOG.md / READMEs / test.mjs / test-e2e.mjs

E:\dsh-home\plugins\dsh-download-router\           # DSH 适配层（dsh-multiroute-dl）
  dsh/index.js                # Phase 0 不改
  client/client.js            # Phase 0 不改
  market/index.json           # 保留（DSH 插件市场索引，D1）
  test-contract.mjs           # Phase 0：缺内核时明确失败（不再静默 skip）
  docs/ADAPTER-DSH.md         # 可选：DSH 适配层说明（四份核心设计文档在核心仓库）
```

> 说明：不新建包、不移动现有文件、不修改现有 npm 包名/路径/市场索引；`lib/policy/` 与 `lib/task/` 只是为未来 host-agnostic 核心预留的干净落点（Phase 0 不把 DSH/宿主类型写进它们）。若你更希望把这套核心代码放插件仓库，请在确认时提出；本计划按 D1 推荐放内核仓库。

---

## 2. 四份设计文档（文件名、位置、冻结内容）

四份文档新增在核心仓库 `download-router/docs/`（中文正文，文件名按方案文档固定英文名）：

| 文件名 | 必须包含的内容（Phase 0 冻结） |
| --- | --- |
| `docs/ARCHITECTURE.md` | host-agnostic 核心 vs DSH 适配层职责、依赖方向（适配器→TaskService→TaskStore/Worker→内核）；不把 DSH/MCP 类型写进核心；进程模型（D3 同宿主 Worker，宿主退出即中断、重启恢复）；模块边界（来源适配器 / 调度器 / 传输栈 / 校验 / 发布 / 任务存储）；存储抽象（FileTaskStore 默认 Node>=18；SQLite 可选配置切换）；版本兼容（插件/内核版本、contractVersion、capabilities）；DSH 市场索引保留说明。 |
| `docs/TASK-LIFECYCLE.md` | 状态机与合法迁移（queued / inspecting / probing / running / verifying / completed / failed / canceled / interrupted / recovering；内部 `publishing` 作为 verifying 终末子步骤，不新增持久状态）；终态不可逆；同步/异步只是等待方式；取消与超时（任务超时 vs 等待预算）；幂等创建/复用规则与并发（单写者队列、原子 claim、唯一 task id、lease/heartbeat、过期接管、恢复）；冲突策略流水线（先幂等→冲突→发布）；目录/文件产物分类与预确定 rename 目标；清理/保留期（completed 30 天复用 TTL，不删用户文件）；会话隔离；面板只读消费任务服务。 |
| `docs/API-CONTRACT.md` | 工具/核心 API 参数与默认值、参数冲突校验、统一错误码表（code / HTTP-like category / retryable / 用户建议）、结果 JSON schema（`status, task_id, execution_mode, estimated_seconds, confidence, path, size, verified, verification, reuse, artifact, error_code, retryable` 等+旧字段兼容）；插件↔内核 CLI/JSON 请求/响应、`contractVersion`、`--capabilities` 草案；幂等参数兼容矩阵；校验算法/结果字段；文件/目录冲突策略；超时字段单位；旧字段别名与 deprecation。 |
| `docs/PREDICTION-ENGINE.md` | 耗时模型 `T_total = T_init + T_download + T_verify + T_retry_expected`；EWMA 速度公式与分组键（域名×线路×代理×适配器×模式）；初始化/校验/重试开销；置信度输入；15s/45s 可配置初始阈值与 auto 分流矩阵；动态重估；sync→background 保持 task_id；冷启动；离线回放评估（P50/P90/误超时率/误后台化率）与配置项。**Phase 0 只写文档，不实现 EWMA/调度。** |

文档站：核心文档随 `download-router` 仓库版本维护；`dsh-download-router/docs/ADAPTER-DSH.md`（可选）只说明 DSH 适配与市场索引归属，不复制核心文档以免漂移。

---

## 3. 行为与参数契约设计（Phase 0 冻结对外行为，不冻结内部实现）

### 3.1 参数默认值与别名

| 参数 | 类型/取值 | 默认 | 说明/校验 |
| --- | --- | --- | --- |
| `url` | string（http/https） | 必填 | 规范化 `urlCanonical`；安全校验 |
| `dest` | string，缺省时由 `destDir` + URL 文件名解析 | 见配置 | 规范化为 `destCanonical`；缺省与显式同路径视为同 key |
| `onConflict` | `"fail" | "rename" | "overwrite"` | `"fail"` | 文件可用三种；目录/多文件/未知产物类型仅 fail/rename；矛盾参数拒绝 |
| `overwrite` | boolean 别名（兼容旧参数） | 未指定 | `true` 等价 `onConflict:"overwrite"`（仅单文件）；与显式 `onConflict` 不一致→`CONFLICTING_PARAMS` |
| `checksum` | string 或 `{algo,value}`；algo `sha256`/`md5` | 无 | 与旧 `sha256` 互斥/一致校验；严格 typo 校验（见 3.6） |
| `sha256` | 旧字段，等价 `{algo:"sha256",value}` | 无 | 保留兼容；与 `checksum` 冲突拒绝 |
| `verify` | `"on-demand" | "always"` | `"on-demand"` | 有可信预期哈希→必校验；`always` 无预期→计算摘要但 `verified:false` 并说明；`none` 不支持（避免与 checksum 矛盾） |
| `executionMode` | `"auto" | "sync" | "background"` | `"auto"` | 仅等待偏好；不参与任务参数指纹；同一任务不同调用可不同等待方式 |
| `waitBudgetMs` | 正整数毫秒 | 配置默认（建议初值 30000，可调） | **调用方等待结果的预算**；不持久化修改任务执行；到期返回同一 task_id 并继续后台；受工具静态超时上限约束 |
| `timeoutMs` | 正整数毫秒 | 配置默认 600000 | **任务执行超时（Worker 全程预算）**；创建时冻结；后续重复请求不同值→active 冲突/completed 不参与内容比较（设计见 3.4） |
| `special` | `"ytdlp" | "git"` 或 null | null | 规范化 null/""；参与兼容判断 |
| `mirrors` | boolean；缺省取配置 `mirrors` | 生效值（默认 true） | 规范化后参与兼容判断（配置变化也体现为不一致） |
| `refreshBaseline` | boolean | false | 触发型：纳入兼容判断；completed 请求为 true 不复用完成结果（见 3.3） |
| `force` | boolean | false | 跳过终态复用（活跃同键仍复用/冲突，不产生双执行器） |
| `reverify` | boolean | false | 对 completed 结果显式强制重算 SHA-256 并与可信预期比对（见 3.7）；需要存在可信预期，否则 `CHECKSUM_REQUIRED` |

旧调用的可观察结果变化：默认不覆盖、默认不自动算 sha256（除非要求）、默认幂等复用；统一用显式旧参数（`overwrite:true`、`verify:"always"`、`force:true` 等）恢复；不加全局 `compat.legacyDefaults`。

### 3.2 R2 幂等参数兼容矩阵（规范化后比较）

**幂等键** = `(sessionId, urlCanonical, destCanonical)`；在此之上比较 `paramsFingerprint`。规范化规则：session 精确；URL `new URL(url).toString()` 后主域/协议/默认端口标准化、去 fragment、保留 path/query 原序（不排序 query、不删未知参数）；dest 解析为绝对真实路径（Phase 1 做 `realResolve`；纯函数做词法规范化 + Windows 大小写归一）；`special` null/空串归一 null；`checksum` 统一 `{algo:小写, value:小写hex}`（`sha256`/`checksum` 先做一致性校验）；`mirrors`/`refreshBaseline`/`verify` 取有效默认值；`timeoutMs`/`onConflict` 取校验后的有效值（`onConflict` 先由 `overwrite` 别名归一）；`executionMode`/`waitBudgetMs`/`force`/`reverify` 不进入指纹。

| 字段 | 规范化 | 进 active 复用比较 | 进 completed 复用比较 | 运行中可否改 |
| --- | --- | --- | --- | --- |
| `sessionId` | 精确字符串 | 是（键） | 是（键） | 否 |
| `url` | `urlCanonical` | 是（键） | 是（键） | 否 |
| `dest` | `destCanonical` | 是（键） | 是（键） | 否 |
| `special` | null 归一 | 是 | 是 | 否（不一致→冲突/不新建复用） |
| `checksum`（algo+value；含 `sha256` 别名） | 算法小写、hex 小写、严格长度/格式 | 是 | 是；且需与已存 `verification` 兼容（见 3.7） | 否 |
| `mirrors` | 有效布尔值（请求>配置） | 是 | 是 | 否 |
| `refreshBaseline` | 布尔 | 是 | 是；新请求 true 时**不得复用 completed**（触发要执行） | 否 |
| `verify` | 有效 `on-demand/always` | 是 | 是；要求必须被已完成校验结果满足，不能忽略 | 否 |
| `timeoutMs` | 正整数、默认配置值 | 是（active 执行参数不一致→`TASK_PARAMETER_CONFLICT`） | **否**（不参与已完成复用判定；不复用则新任务按新请求创建） | 否（active 冻结；新请求不同→冲突，不改原任务） |
| `onConflict`/`overwrite` | 校验后枚举（先拒矛盾） | 是（active 发布策略必须一致；不一致→冲突） | **否**（已完成复用无发布动作；不复用则新任务用新请求策略） | 否 |
| `executionMode` | 合法枚举 | 否（等待偏好） | 否 | 否（每次调用独立等待策略；同一任务） |
| `waitBudgetMs` | 正整数（≤工具上限） | 否（本次等待预算） | 否 | 每次调用自己的预算 |
| `force` | 布尔 | 否（控制动作；活跃同键仍复用/冲突） | 是（true 时跳过 completed 复用，创建新任务） | 不适用 |
| `reverify` | 布尔 | 否 | 仅作为显式动作（见 3.7），不改指纹；true 时强制重新哈希 | 不适用 |

**不一致处理**：
- 活跃同键任务：关键参数（上表 active 比较列）任一不一致 → 返回 `TASK_PARAMETER_CONFLICT`（含 `task_id` 与差异字段列表），不创建第二任务、不修改原任务参数、不忽略新请求；
- 已完成同键任务：completed 比较列不一致或 `refreshBaseline:true` 或 `force:true` → 不复用，按规则创建新任务；新任务仍走 `onConflict` 冲突判定（默认 `fail` 会提示目标已存在及建议）；
- failed/canceled：新建任务；
- completed 兼容且复用条件通过 → 复用同一 `task_id` 与结果（`reused:true` + `reuse` 详情）；
- 幂等并发第一个请求建任务，其余串行检查复用/冲突；存储层 `create` 对活跃 `idempotencyKey` 与 `destinationClaim` 做原子唯一约束（见第 5 节）。

### 3.3 `refreshBaseline` 触发型操作分析

- **性质**：它是对基准测量动作的触发（现有 `router.js:229-234` 在任务内触发 `runBaseline` 并重新探测），不是下载内容参数；但会影响本次/后续调度结果，属于任务语义的一部分，不能静默忽略。
- **决策**：
  - 纳入规范化兼容比较；活跃同键任务若原任务 `refreshBaseline` 与新请求不一致 → `TASK_PARAMETER_CONFLICT`（不修改运行中任务）；
  - 已完成同键任务遇到 `refreshBaseline:true` → **不复用 completed**，创建新任务执行刷新+下载（若目标已存在受冲突策略约束；用户可传 `rename`/`overwrite` 或 `force` 语义一并说明）；若原任务 completed 且新请求 `refreshBaseline:false` 且兼容 → 可复用；
  - completed 任务的字段记录 `baselineRefreshedAt`/`baselineGeneration` 以便诊断；不把刷新静默跳过。
- **并发**：多个任务同时请求 `refreshBaseline:true` 时，基准测量共享全局 `baseline.*.json`；Phase 1 需加“基准刷新单飞/锁+等待已有刷新”设计（同一时刻只一次全量测量，其他等待/复用结果），Phase 0 仅在契约/生命周期文档记录，不实现。`refreshBaseline` 触发本身不改变幂等键，但改变复用/冲突决策。

### 3.4 `timeoutMs`（任务执行超时）与 `waitBudgetMs`（调用方等待预算）拆分

**现状问题**：插件工具静态超时 15min（`dsh/index.js:715`），工具内部 `budget = args.timeoutMs ?? cfg.timeoutMs + 90s`（765 行），内核 `router.js:201-205` 用同一 `timeoutMs` 作为基准/探测/下载/重试共享截止预算；不存在“等待预算”。三者混淆导致用户给大 `timeoutMs` 可越过工具上限、工具超时/取消无处理。

**拆分后的语义**：
- `timeoutMs`：任务执行超时，Worker 内从任务开始执行到下载+校验+发布完成的总预算，默认 600000ms；创建时冻结进 TaskRecord；后续重复请求不能修改活跃任务值（不同→冲突；不重建）。
- `waitBudgetMs`：本次调用等待结果的最长时间，默认配置初值 30000ms（可调），仅影响本次工具/API 等待；到期返回 `accepted` + 同一 `task_id`，Worker 继续；不写入/修改任务执行参数。
- `executionMode`：`auto/sync/background` 决定等待策略；`sync` 等待不超过 `waitBudgetMs`；`background` 立即返回 accepted；`auto` 由预测+预算决定（PREDICTION-ENGINE.md）。
- 工具静态 `timeoutMs`（DSH 工具注册值）改为“最大允许 `waitBudgetMs` + 收尾余量”，不再等于任务执行超时；`waitBudgetMs` 参数被截断/拒绝超过上限（`INVALID_ARGUMENT`/`WAIT_BUDGET_TOO_LARGE`）；Worker 任务执行可长于调用等待，只要宿主仍存活（D3）。
- 内核 CLI 旧 `--timeout`/`timeoutMs` 仍表示任务预算（旧语义兼容）；新增等待只属于上层 TaskService/工具契约。

### 3.5 R1 冲突策略流水线（文件 vs 目录/多文件）与并发

**产物类型判定（不看工具名，看实际输出）**：
- 适配器/执行结果声明或 `inspect` 返回 `artifactType`：`file`（单个普通文件）、`directory`（整目录，如 git clone）、`multi_file`（多个独立文件，如 yt-dlp 多输出/分片合并前）、`unknown`；
- 运行后按实际输出集合再次分类：任一目录/多个输出文件 → 目录型；单文件 → 文件型；结果与前置声明不符时以实际为准并在发布前拒绝不兼容策略（如 overwrite）；仅凭工具名 git/yt-dlp 不直接当目录（yt-dlp 可产出单文件）。

**策略校验（参数校验层，Phase 0 纯函数）**：
- 文件型：`fail / rename / overwrite` 全允许；
- 目录/多文件/未知（含 `unknown` 在可能非单文件时）：仅 `fail / rename`；`overwrite` 在受理/校验即拒绝 `OVERWRITE_NOT_ALLOWED_FOR_DIRECTORY`（若类型在 inspect 后才确定，inspect 发现目录型且请求 overwrite → 失败 `OVERWRITE_NOT_ALLOWED_FOR_DIRECTORY`，绝不写入目标，不降级为 fail/rename）；用户显式 `overwrite:true` 对目录同样拒绝，返回清晰错误与 `rename` 建议；
- `onConflict` 与 `overwrite` 矛盾：`CONFLICTING_PARAMS`；
- 目标已存在：`fail` → `DESTINATION_EXISTS`（错误消息包含目标路径、已存在、建议 `rename`；文件可另建议 `overwrite`；目录不提供 `overwrite` 建议）；`rename` → 自动选择新名；`overwrite` → 仅文件允许。

**目标预确定与并发（R1 第 5 点）**：
- TaskStore 队列内（单写者）在任务开始写之前解析 `artifactType` 并确定最终目标：
  - `fail`：最终目标 = `resolvedDest`；若已存在 → 失败；登记 `destinationClaim`（规范化路径）；
  - `rename`：按 `name (1).ext ...` 以规范化路径存在性 + `destinationClaim` 取第一个空闲名作为 `finalPath` 并声明；**任务开始写入前确定并写入 TaskRecord（`requestedDest / finalPath / renamed:true / claimId`）**；并发任务经单写者队列+原子声明不会拿到同一名；
  - `overwrite`（仅文件）：最终目标 = `resolvedDest`；若已有活跃 `destinationClaim` 属别任务 → `DESTINATION_BUSY`；不因已有静态文件失败（显式覆盖）；
- 临时/暂存路径（同一任务固定，重试一致）：单文件用目标父目录下受控暂存目录 `<destParent>/.dsh-dl-staging/<task_id>/`（或等效受控路径，位于允许根、同卷）；目录/多文件用该暂存目录作为适配器输出根，完成后发布到 `finalPath`（rename）。任务重试复用同一暂存目录/`finalPath`，避免每次生成新目标名；失败/取消清理暂存目录并释放 `destinationClaim`，不触碰用户已有目标；宿主崩溃后恢复时用 TaskRecord 的 `finalPath/claimId` 继续或清理；
- 发布：`fail` 用独占（硬链接/`open wx`/rename no-replace）确保不覆盖；`rename` 发布时若已声明的 `finalPath` 被外部进程抢占 → `DESTINATION_CREATED_CONCURRENTLY`（不静默换名，因为路径已预确定；任务失败并释放 claim）；`overwrite` 原子替换（仅普通文件；再次 lstat 拒绝符号链接/重解析点）；目录 `rename` 发布到不存在的 `finalPath`（rename 目录）；任何策略失败都不删除/修改用户原目标；
- 外部 TOCTOU：发布前再次 `realResolve`/lstat 校验；残余文件系统竞争按平台能力加固并记录为已知风险（不宣称零风险）。

### 3.6 R5 校验策略设计（SHA-256 / MD5）

- **算法注册表（可扩展，首批仅两种）**：`sha256 {hexLength:64, weak:false, recommended:true}`；`md5 {hexLength:32, weak:true, recommended:false}`。算法名大小写不敏感但输出归一为小写；其他算法一律 `INVALID_CHECKSUM`/`UNSUPPORTED_CHECKSUM_ALGO`（未来扩展 sha512/blake3 由注册接口加入，不在 Phase 0 实现）。
- **严格输入校验**：`checksum` 值去首尾空白后必须纯十六进制且长度精确匹配算法；长度不符/含非 hex/空 → `INVALID_CHECKSUM`（参数校验阶段失败，不启动下载）；`checksum` 与 `sha256` 同给且不一致 → `CONFLICTING_PARAMS`；同给且一致接受；`checksum` 对象缺 algo/value 或未知 algo → `INVALID_CHECKSUM`；用户显式指定 md5 才使用（不因默认自动降级到 md5）；结果/文档标注 `weakAlgo:true` 与说明。
- **校验决策（`verify` 语义）**：
  - 请求有 `checksum` 或可信上游 digest → **必须校验**（不受 `on-demand` 影响；`verify` 默认 `on-demand` 不取消它）；
  - 请求无 `checksum` 且上游无可信 digest、`verify="on-demand"` → 不计算哈希，`verification.status="not_requested"`，`verified=false`；文本不称“校验通过”；
  - 请求无 `checksum` 且 `verify="always"` → 计算 sha256（默认）并返回 `digest`/`sha256`，`verification.status="computed"`、`verified=false`，并明确说明“缺少可信预期哈希，无法完成预期哈希验证”；任务本身下载成功但校验未验证；
  - 可信来源：用户提供（`source:"request"`）或适配器官方元数据（`source:"upstream:github|huggingface|npm|pypi"`，记录获取方式/URL/时间）；仅计算自身摘要不算校验成功；不可信/未知来源的 hash 不当作 verified。
- **结果字段**：`verification = { algo:"sha256"|"md5", expected, actual, status:"verified"|"mismatch"|"computed"|"not_requested"|"unverified"|"size_only", source, weakAlgo, verifiedAt }`；`verified` 仅在 status=verified 时为 true；`sizeCheck` 单独记录字节一致性（`size_only` 永不算 verified）；不匹配 → 任务 `failed`，error_code `CHECKSUM_MISMATCH`，可重试/换路按策略；不发布、不覆盖目标；结果绝不报成功/verified。
- **流式哈希**：先用 `fs.createReadStream` 分块 `hash.update(chunk)` 计算临时文件（校验在发布前对任务临时文件执行），不整文件读入内存；可按需在下载流中增量计算（Phase 1 优化；接口统一在 verify 阶段读取临时文件流式哈希，避免不同栈重复实现）；大文件校验耗时记入 `T_verify` 预测；MD5 同样流式。
- **与预测**：需要校验时 `T_verify` 计入 ETA；不需要时 0；预测文档中说明。

### 3.7 R6 文件身份检查、校验结果复用与 completed 有效期关系

**三者职责分离**：
1. **文件身份检查（快速，非完整性）**：`identity = {size, mtimeMs, fileId, checkedAt, platform, reliable}`。三项全部匹配且 `reliable=true` 才通过快速身份检查（`IDENTITY_MATCH`）；任一不符/不可获取 → `IDENTITY_MISMATCH` / `IDENTITY_UNAVAILABLE`；fileId 获取：POSIX `stat.dev + stat.ino` 组合为字符串；Windows 仅在能可靠取得 file index/volume id 时提供（不能仅以恒为 0/不可靠的字段冒充；若 Node 内置 `fs.stat` 无法提供可靠 fileId，则标 `fileIdAvailable=false`，不得默认匹配）；mtime 比较注意精度/时区（统一毫秒数）；文件不存在/非常规文件/符号链接→不通过。身份检查通过只证明“很可能还是原文件”，**不能替代 SHA-256**，结果中只作 `identityCheck` 字段。
2. **完整性校验（密码学）**：`verification` 记录 `algo/expected/actual/status/source/weakAlgo/verifiedAt`；仅当 `status=verified` 且 algo/expected 与当前请求要求一致才可声称校验通过；默认 `on-demand` 无预期不计算哈希；显式 `reverify:true` 时强制重新流式计算 SHA-256（或算法与请求一致）并与可信预期比对；没有可信预期时 `reverify:true` 返回 `CHECKSUM_REQUIRED`（不计算后自称通过）；重算不匹配 → 明确 `CHECKSUM_MISMATCH`/`REUSE_VERIFY_FAILED`，不返回 completed 成功、不覆盖文件；**历史 completed 不得覆盖当前文件真实状态**：复用/查询时重新观测文件，TaskRecord 维护 `artifact = {status:"valid"|"missing"|"modified"|"unverified", identityCheck, lastCheckedAt}`（或等价字段）；历史 `state:"completed"` 仅表示原任务执行完成，当前文件缺失/身份不符时返回 `artifact.status="missing"|"modified"`、`reuseEligible:false`，不把旧 completed 当作当前成功文件。
3. **completed 复用有效期**：默认 30 天（`idempotency.completedTtlDays=30`，可配置；`≤0` 或 `reuseCompleted:false` 关闭复用）；按 `now - completedAt < ttl` 判定；过期只影响复用（变为新任务），**不删除实际下载文件**；任务记录保留/清理按独立 retention（默认 30 天，可配）执行；`cleanup` 永不删除用户下载的最终文件，只删任务元数据/任务临时目录（按保留策略）。

**completed 复用检查顺序（锁内）**：
1. 状态 completed、TTL 未过期、未 `force`、`refreshBaseline` 兼容且非 true、内容参数（URL/dest/special/checksum/mirrors/verify 要求）兼容；
2. 当前 `finalPath` 存在、普通文件、非符号链接；获取当前身份；
3. `reverify:true` → 计算哈希并与可信预期比对（通过→更新 `verification/artifact`、复用并记 `reverified:true`；失败→返回失败不复用，记录事件，不把旧 completed 当真实成功）；
4. `reverify:false` → 若 `identityCheck` 三项全匹配且 `reliable` → 检查原校验要求兼容：请求无校验要求且原任务未要求→可复用（`verification.status` 如实保留）；请求有 checksum/verify 要求：必须已有 `verification.status=verified` 且 algo/expected 与当前请求一致（规范化后）→可复用；否则不复用（新任务/冲突，绝不忽略新校验要求）；若身份不匹配/不可用 → 不复用（可提示用 `reverify:true` 显式重算；没有可信预期则不能验证复用）；
5. 任何一项失败 → 不复用，返回明确状态/原因（`REUSE_IDENTITY_MISMATCH`/`REUSE_VERIFY_REQUIRED`/`REUSE_EXPIRED` 等）并记录事件；新建任务仍受 `onConflict` 策略约束（默认 fail 提示已存在，用户可选 rename/overwrite 或显式 reverify/force）。

**可观察状态/日志**：结果 `reuse:{reused:boolean, kind:"active"|"completed"|null, reason, identityCheck:"passed"|"failed"|"unavailable"|"skipped", reverified:boolean, weakAlgo?}`；`artifact:{status, checkedAt}`；事件（本地 events.jsonl/诊断，不默认进模型上下文）记录 `REUSE_ACTIVE_HIT / REUSE_COMPLETED_HIT / REUSE_PARAM_CONFLICT / REUSE_IDENTITY_MISMATCH(reason) / REUSE_EXPIRED / REUSE_REVERIFY_PASS|FAIL / REUSE_BYPASS_FORCE`。

**边界**：size+mtime+fileId 全部匹配仍可能遭遇恶意同时伪造（inode 复用/时间篡改/外部修改保留 mtime），所以身份检查不能宣称完整性；R6 要求快速路径以三项+可靠性为前提；取证级校验须显式 `reverify:true` + 可信预期。不同 OS/文件系统 fileId 不可用时不降级冒充，拒绝直接复用。

### 3.8 错误码清单（Phase 0 写入 API-CONTRACT，后续阶段实现）

| 错误码 | 类别/可重试 | 典型含义/用户建议 |
| --- | --- | --- |
| `INVALID_ARGUMENT` / `INVALID_URL` / `CONFLICTING_PARAMS` | 参数/否 | 参数缺失/非法/矛盾（如 overwrite+onConflict fail；checksum+verify 矛盾） |
| `INVALID_CHECKSUM` / `UNSUPPORTED_CHECKSUM_ALGO` | 参数/否 | 算法不支持（仅 sha256/md5）、hex 长度/格式错误 |
| `CHECKSUM_REQUIRED` | 参数/否 | `reverify:true` 无可信预期哈希 |
| `OVERWRITE_NOT_ALLOWED_FOR_DIRECTORY` | 策略/否 | 目录/多文件/未知产物禁止 overwrite；建议 rename |
| `DESTINATION_EXISTS` | 冲突/否 | 目标已存在；建议 `rename`（文件可另建议 `overwrite`） |
| `DESTINATION_DENIED` | 安全/否 | 路径出允许根/符号链接/权限 |
| `DESTINATION_BUSY` / `DESTINATION_CREATED_CONCURRENTLY` | 并发/可重试 | 活跃任务已声明该目标 / 发布时被外部抢占 |
| `RENAME_EXHAUSTED` | 冲突/否 | rename 候选用尽 |
| `TASK_NOT_FOUND` / `TASK_PARAMETER_CONFLICT` / `TASK_ALREADY_ACTIVE` / `TASK_NOT_TERMINAL` | 任务/否 | 会话内任务不存在/参数不一致（返回差异字段与 task_id）/活跃任务冲突/不能删除活跃任务 |
| `STALE_VERSION` / `DUPLICATE_TASK_ID` / `DUPLICATE_ACTIVE_KEY` / `DESTINATION_CLAIM_CONFLICT` / `LEASE_OWNED_BY_OTHER` / `LEASE_EXPIRED` | TaskStore/否或可重试 | CAS 版本不匹配/重复 id/活跃幂等键或目标声明重复/租约归属 |
| `REUSE_IDENTITY_MISMATCH` / `REUSE_EXPIRED` / `REUSE_VERIFY_REQUIRED` | 复用/否 | completed 文件身份不符、TTL 过期、请求校验要求未被满足（不静默复用） |
| `NETWORK_UNAVAILABLE` / `SOURCE_CHANGED` / `RANGE_NOT_SUPPORTED` / `SIZE_MISMATCH` / `CHECKSUM_MISMATCH` / `VERIFICATION_UNAVAILABLE` | 传输/视错误 | 网络、资源变化、Range、长度、校验不匹配/无法校验（不匹配绝不成功） |
| `TIMEOUT` / `CANCELED` / `RESOURCE_LIMIT` / `ENGINE_UNAVAILABLE` / `UNSUPPORTED_SOURCE` | 任务/视错误 | 任务超时（`timeoutMs`）、取消、资源限制、适配器/引擎不可用、来源不支持 |
| `STORE_BUSY` / `STORE_CORRUPT` / `STORE_IO_ERROR` | 存储/可重试或否 | 同机多进程 store 锁/损坏文件（隔离不静默成功）/IO |

---

## 4. Phase 0 纯函数清单（实现 + 单测，全部无 I/O、无时钟/网络/随机依赖，路径操作可注入 platform/pathImpl）

放在核心仓库 `download-router/lib/policy/`（纯 ESM，仅 `node:path`/内置纯函数；不依赖 DSH）：

### 4.1 `lib/policy/conflict.js`

| 函数 | 输入 → 输出 | 测试要点 |
| --- | --- | --- |
| `normalizeConflictRequest({onConflict, overwrite})` | → `{ok, policy:"fail"|"rename"|"overwrite", error?}` | 默认 fail；`overwrite:true`→overwrite；false→fail；与显式 onConflict 一致可接受、矛盾拒绝（`CONFLICTING_PARAMS`）；非法枚举拒绝 |
| `classifyArtifactType({outputs})` | 输出描述数组 → `"file"|"directory"|"multi_file"|"unknown"` | 单普通文件→file；含目录→directory；≥2 文件→multi_file；空/含未知→unknown；不根据工具名 |
| `validatePolicyForArtifact({policy, artifactType})` | → `{ok, error?:{code,message,suggestion}}` | 文件三种允许；directory/multi_file/unknown + overwrite 拒绝（code `OVERWRITE_NOT_ALLOWED_FOR_DIRECTORY`，suggestion 仅 rename）；fail/rename 允许 |
| `conflictError({targetPath, artifactType, policy})` | → 结构化错误 {code:"DESTINATION_EXISTS", message, suggestions[]}` | 文件建议含 rename/overwrite；目录/多文件仅 rename；路径信息明确 |
| `renameCandidate({originalPath, index, platform})` | 原路径、序号 1..N → 新路径 | 保留扩展名、无扩展名、多点名、目录名；名称长度上限截断 stem；空 stem/隐藏文件；Windows 保留设备名/非法字符/NFC；序号递增；platform 注入 path.win32/posix |
| `resolveConflictTarget({requestedPath, artifactType, policy, exists, platform, maxIndex?})` | 存在性回调（纯注入）→ `{ok, finalPath, renamed, index, error?}` | fail+不存在→原路径；fail+存在→DESTINATION_EXISTS；rename+存在/不存在→首个空闲名并标记 renamed；overwrite+文件→原路径；overwrite+目录→拒绝；exists 恒真→`RENAME_EXHAUSTED`；第 100 次后触发上限 |
| `classifyExistingTarget({lstat})`（或 `describeExistingTarget({exists, isFile, isDirectory, isSymlink})`） | 观测形状 → `"none"|"file"|"directory"|"symlink"|"other"`（纯输入，不调 fs） | 符号链接按非普通文件处理（拒绝/rename）；目录单列 |

### 4.2 `lib/policy/checksum.js`

| 函数 | 输入 → 输出 | 测试要点 |
| --- | --- | --- |
| `CHECKSUM_ALGOS`（冻结注册表） | algo → {hexLength, weak, recommended} | 仅 sha256(64,false,true)、md5(32,true,false)；未来可扩展 |
| `normalizeChecksum({checksum, sha256})` | → `{ok, algo, value(lowercase), weakAlgo, source:"request"} | 字符串默认 sha256；对象 algo/value；旧 sha256 等价；大小写归一；空白处理；两者一致/冲突；空值；非 hex/长度错/未知算法/缺字段全部 `INVALID_CHECKSUM`（未知算法可细码） |
| `normalizeVerifyMode({verify, hasChecksum})` | → `{ok, mode:"on-demand"|"always"}` | 默认 on-demand；非法值拒绝；checksum 存在时仍 on-demand 但必校验（见下函数） |
| `decideVerificationPlan({checksum, verify, upstreamDigest})` | → `{required, algo, expected, expectedSource:"request"|"upstream"|null, trusted, statusIfSkipped:"not_requested"|"computed", weakAlgo, note?}` | 请求 checksum→required 最高优先；无请求但可信 upstream digest→required+source；无任何预期 + on-demand→required false/not_requested；无预期 + always→required? 计算为 computed、verified 预期 false 且 note 明确无预期；upstream 不可信/格式错不当作预期；verify 非法拒绝 |
| `compareDigest({algo, expected, actual})` | → `{ok, match, status:"verified"|"mismatch", weakAlgo, expected, actual}` | 大小写不敏感；长度规范化；不同算法长度拒绝；不匹配返回 mismatch；常数时间比较可选 |
| `formatVerification({algo, expected, actual, status, source, verifiedAt?})` | → 统一 verification 结果对象 | 仅 status=verified 时 verified=true；computed/not_requested/size_only 绝不 verified；包含 weakAlgo 标注 |
| `isTrustedUpstreamDigest({source, algo, value})`（若上游对象） | → boolean | 仅官方来源白名单+合法算法/hex 才可信；否则 false |

### 4.3 `lib/policy/idempotency.js`

| 函数 | 输入 → 输出 | 测试要点 |
| --- | --- | --- |
| `canonicalizeUrl(raw)` | → `{ok, value}|{ok:false,code}` | scheme/host 小写、默认端口、去 fragment、保留 path/query 顺序；不排序/不删除参数；非法 URL 拒绝；userinfo 保留还是脱敏？键用原值仅内部比较 |
| `canonicalizeDestLexical({dest, destDir, url, platform})`（词法规范化；Phase 1 在调用前做 `realResolve`） | → canonical string/error | 缺省 dest 推导；路径分隔符/大小写（Windows）/相对路径；拒绝空；保留原始与规范化两字段的输出由上层处理 |
| `normalizeTaskParams({request, config, platform})` | → `{ok, key:{sessionId,urlCanonical,destCanonical}, content:{special, checksum, mirrors}, execution:{timeoutMs, onConflict}, verify, refreshBaseline, ...}` 或错误 | 各项默认值；`mirrors` 生效值；checksum 归一；special null；overwrite/onConflict 归一；timeoutMs 合法化；`executionMode/waitBudgetMs/force/reverify` 不入指纹；冲突参数拒绝 |
| `buildIdempotencyKey({sessionId,urlCanonical,destCanonical})` | → 稳定字符串（含 session） | 同输入稳定；不同 session 不同；URL/dest 变化不同；按用户要求仅见 session+url+dest |
| `isActiveState(state)` / `isTerminalState(state)` | → boolean | 与状态机一致（queued/inspecting/probing/running/verifying/recovering 为 active） |
| `compareTaskParams({existing, incoming, scope:"active"|"completed"})` | → `{compatible, differing:[field], reasons}` | active 比内容+执行（含 timeoutMs/onConflict）；completed 比内容+校验要求+refreshBaseline，不因 timeoutMs/onConflict 不同而拒绝复用；严格不一致列出字段；规范化等价（大小写 hex、null special、默认 mirrors）判定一致 |
| `decideReuse({existing, incoming, now, config, platform})` | → `{action:"reuse_active"|"reuse_completed"|"param_conflict"|"create_new"|"reject", taskId?, reason, differing?}` | 活跃兼容→reuse_active；活跃不兼容→param_conflict（不新建）；completed 兼容且 TTL 内且无 force 且 refreshBaseline=false→reuse_completed；TTL 过期/关闭/force/参数不符→create_new；failed/canceled→create_new；force+active→reuse_active（不双执行）；reuse 关闭时 completed→create_new |
| `evaluateCompletedReuse({task, incoming, fileIdentity, verificationCompatible, identityConfig, reverify, now, config, platform})` | → `{eligible, reason, identityCheck:"passed"|"failed"|"unavailable", requiresReverify, artifactStatus?}` | size+mtime+fileId 三项全匹配且 reliable 才 passed；fileId 不可得/不存在/非常规文件/符号链接→不可复用；reverify=true 要求可信预期（否则 CHECKSUM_REQUIRED）；校验要求不兼容→不复用；TTL 过期→不复用；不读取 fs（fileIdentity 由上层提供）；身份通过不等于校验通过；输出 artifact 状态而非覆盖历史 completed |
| `normalizeTimeoutPolicy({request, config})`（见 4.4） | → 拆分的三种超时 | — |

### 4.4 `lib/policy/timeouts.js`

| 函数 | 输入 → 输出 | 测试要点 |
| --- | --- | --- |
| `resolveTaskTimeoutMs({request, config})` | → 合法正整数（默认 600000，可配） | 非法/≤0/超上限拒绝或按契约；不读取时钟 |
| `resolveWaitBudgetMs({request, config})` | → 合法非负整数（默认 30000，可配） | 超出工具上限截断/拒绝并标记 waitBudgetCapped；与任务超时独立 |
| `planWaitPolicy({executionMode, waitBudgetMs, estimatedSeconds, confidence, config})` | → `"wait"|"background"` + 原因（仅纯策略；Phase 0 可先简约供契约用） | sync/background/auto 基本规则；预算耗尽不取消任务；不依赖 EWMA 实现（预测值由入参提供） |

### 4.5 `lib/task/task-store.js`（接口定义，不是实现）

导出 `TASK_STORE_METHODS = Object.freeze(['create','get','update','list','delete','recover','cleanup'])`、状态常量/合法迁移表、JSDoc typedef（`TaskRecord, Lease, CreateOptions, UpdateOptions, ListQuery, RecoverResult, CleanupResult`）、`assertTaskStoreShape(store)`（检查方法存在，供契约测试）；无 I/O、无生产存储实现。

---

## 5. TaskStore 接口定义与契约测试清单（Phase 0 只定义接口 + 可执行契约测试；生产 FileTaskStore 在 Phase 1）

### 5.1 接口（D2 的七个方法，方法内保证原子语义；不提前冻结内部存储）

```ts
// 所有方法返回 Promise；所有写操作通过 store 内部单写者队列/CAS 保证原子；读返回副本
create(record, opts?) → Promise<TaskRecord>
  // record: 完整初始 TaskRecord（含 taskId 唯一、sessionId、state="queued"、idempotencyKey、destinationClaim、version=0）
  // 原子唯一：taskId 重复→DUPLICATE_TASK_ID；非终态 idempotencyKey 重复→DUPLICATE_ACTIVE_KEY；
  // 非终态 destinationClaim 重复→DESTINATION_CLAIM_CONFLICT；先持久化后返回；写入临时文件+rename（File 实现）
get(taskId, opts?: {sessionId?}) → Promise<TaskRecord|null>   // 会话不匹配按不存在处理
update(taskId, patch, opts) → Promise<TaskRecord>
  // opts: {expectedVersion, sessionId?, expectedStates?, leaseOwner?, leaseTimeoutMs?}
  // CAS：版本不符→STALE_VERSION；状态迁移必须合法（状态机表）；终态不可变（仅允许白名单元数据？Phase 1 明确：终态不可变）
  // 原子 claim：patch.state="inspecting"，opts.expectedStates=["queued"] + lease{owner,pid,host,leaseUntil} 成功仅一个
  // 心跳/续租：leaseOwner 必须匹配当前 owner，否则 LEASE_OWNED_BY_OTHER；过期后按 recover 处理
  // 每次成功 update version+1、updatedAt 更新
list(query?) → Promise<{items: TaskRecord[], nextCursor?: string}>
  // query: {sessionId?, states?, idempotencyKey?, destinationClaim?, leaseExpiredBefore?, limit?, cursor?}
  // 稳定排序（createdAt, taskId）；默认必须带 sessionId 除非显式 admin 调用（契约允许 internal listAll 仅测试）
delete(taskId, opts) → Promise<void>
  // 仅允许终态任务（活跃→TASK_NOT_TERMINAL，除非显式 opts.force 供 cleanup？Phase 0 定义仅终态可删）；不删用户最终文件；不删仍被活跃任务占用的临时文件
recover(opts: {now, leaseTimeoutMs, workerId?}) → Promise<{interrupted:string[], recoverable:string[], skipped:string[], corrupt:string[]}>
  // 启动/定期扫描：未过期有效 lease 跳过；过期/无 lease 的非终态任务先转 interrupted 再置 recovering（或返回可恢复）；并发 recover 仅一个执行迁移（CAS）；幂等；损坏状态文件隔离到 corrupt 不静默当成功
cleanup(opts: {now, retentionDays?, retentionMs?, dryRun?}) → Promise<{removedTasks:string[], removedTempDirs:string[], skippedActive:string[], errors:[]}>
  // 仅删除超过保留期的终态任务记录与任务临时目录；绝不删除用户下载的最终文件；活跃任务不清理；幂等；dryRun 不写
```

> 语义补充：Task id 由 TaskService 用 `crypto.randomUUID()` 生成（唯一、稳定、跨重启保留）；store 必须拒绝重复 id。`create` 的活跃唯一约束覆盖并发去重（同进程队列 + 可选跨进程锁 / SQLite 事务/部分唯一索引）。`version` 单调递增用于 CAS。租约字段 `owner = {workerId, pid, host, leaseUntil, heartbeatAt}`；`heartbeat` 用 `update` 带 `leaseOwner` 续期；过期由 `recover` 或 `update` 在锁内判定。

### 5.2 契约测试清单（可执行；Phase 0 用测试专用 `MemoryTaskStore` 参考实现跑通；Phase 1 FileTaskStore/SQLite 必须不改测试套件直接通过）

测试文件：`test/task-store-contract.mjs`（导出/运行 `runTaskStoreContract({createStore, tmpDir})`）+ `test/fixtures/memory-task-store.mjs`（仅测试参考实现，注入 `now` 时钟；不是生产 FileTaskStore）。

1. **接口形状**：七方法存在且返回 Promise；无 DSH 依赖；仅 Node 内置（Memory 测试夹具无外部依赖）。
2. **create**：创建成功可读；id/重复 id 拒绝（`DUPLICATE_TASK_ID`）；非终态同 `idempotencyKey` 第二个 create 拒绝（`DUPLICATE_ACTIVE_KEY`）；非终态同 `destinationClaim` 冲突（`DESTINATION_CLAIM_CONFLICT`）；已完成旧任务同 key 允许创建新任务（force/重新下载场景）；返回记录为副本（外部修改不影响 store）；初始 `version=0`、state=queued。
3. **get**：按 id 可取；不存在返回 null；跨 `sessionId` 返回 null；返回副本不可写穿。
4. **update/CAS/状态机**：`expectedVersion` 匹配成功且 version+1/updatedAt 更新；过旧版本 `STALE_VERSION`；patch 不改 id/sessionId/createdAt；非法状态迁移拒绝（`ILLEGAL_TRANSITION`，含 completed/failed/canceled 不可回到 running）；`expectedStates` 不匹配拒绝（`ILLEGAL_TRANSITION` 或 `STATE_CONFLICT`，契约固定一个码）。
5. **原子 claim（并发）**：同一 queued 任务两个并发 worker 用 `update` claim → 恰好一个成功，另一个失败；成功者写 `lease{owner,pid,host,leaseUntil}`；后续其他 owner 更新被拒 `LEASE_OWNED_BY_OTHER`。
6. **lease/心跳**：owner `update` 续租延长 `leaseUntil`/更新 heartbeat；非 owner 续租/释放拒绝；租约过期由 `recover` 检测。
7. **并发 create 去重**：N 个并发 `create` 同活跃 `idempotencyKey` → 恰 1 成功，其余 `DUPLICATE_ACTIVE_KEY`；并发同 `destinationClaim` → 恰 1 成功；并发不同 key/claim 均成功且 taskId 唯一无碰撞。
8. **并发 update CAS**：N 个并发 update 同 expectedVersion → 恰 1 成功其余 `STALE_VERSION`；无撕裂写（get 见旧或新完整记录，不出现半截 JSON/字段丢失）。
9. **list**：按 `sessionId` 过滤（不泄露其他会话）；按 `states` 过滤；分页稳定（`limit/cursor` 不重不漏）；排序稳定；`idempotencyKey`/`destinationClaim`/`leaseExpiredBefore` 查询；空结果 shape。
10. **delete**：终态任务删除后 get=null/list 不再出现；活跃任务删除拒绝 `TASK_NOT_TERMINAL`；删除不影响其他会话任务；不触碰外部用户文件路径（测试放一个哨兵文件验证不被删）。
11. **recover**：空库返回空结果；有效未过期 lease 不接管；过期 lease 被转 `interrupted→recovering` 并只一次（重复 recover 幂等）；无 lease 的 queued/running 处理规则一致；并发 recover 仅一个执行迁移/claim；终态任务不动；损坏状态文件（File 实现用坏 JSON 测试）进入 `corrupt`、不静默丢弃、不伪造 completed；recover 返回结构完整。
12. **cleanup**：超过 retention 的终态记录/任务临时目录被删；未过期终态保留；活跃任务无论多旧不清理；用户最终文件哨兵不被删；`dryRun` 不修改任何内容；TTL/关闭复用配置不影响本方法清理边界（cleanup 按 retention，不复用 TTL）；重复 cleanup 幂等。
13. **版本/并发组合**：create 后 update 完成；并发 claim + heartbeat + recover 混合场景不出现两个有效 owner；过期 owner 在 recover 后不能继续写（lease 校验）。
14. **契约扩展点**：`runTaskStoreContract` 不依赖具体存储技术/路径布局；Phase 1 的 FileTaskStore 与可选 SQLite 用同一套断言；测试可注入固定时钟（不依赖真实 sleep）。

---

## 6. Phase 0 执行步骤（待确认后实施）

1. 开始前检查两仓库 `git status` 与基线提交（当前仅未跟踪 `CON` 与工作区文档）；为两仓库打基线标签/记录提交哈希，保证独立回滚。
2. 提交设计文档到核心仓库 `docs/`（四份）；不实现文档中的后续功能。
3. 实现纯函数模块 `lib/policy/{conflict,checksum,idempotency,timeouts,errors}.js` 与 `lib/task/task-store.js` 接口定义；为每个函数写单测（覆盖 4.x 中列出的边界）。
4. 实现测试专用 `test/fixtures/memory-task-store.mjs` 与 `test/task-store-contract.mjs`（第 5.2 全部用例）；跑通契约测试。
5. 修正测试基础设施：
   - 核心 `test.mjs`：移除因沙箱管道 EPERM 产生的 `skip` 路径（CLI 冒烟改用 `--result <tempfile>` + 读取文件，不再依赖 pipe），保证失败就是失败；保留并跑通原 60 项断言；`test-e2e.mjs` 迁移为使用共享 `test/fixtures/local-http-server.mjs`（保持 6 项断言不变，增加离线可控 fixture 能力：Range/206/ETag/重定向/截断/超时可按路由配置）。
   - 插件 `test-contract.mjs`：找不到真实内核（`DL_KERNEL_INDEX`/并列目录/`node_modules`）时输出明确错误并 `process.exit(1)`，不再静默 skip；现有 12 项权限契约继续跑通。
6. 更新测试脚本：核心 `package.json` 的 `scripts.test` 串联原测试 + 新策略测试 + 契约测试 + fixture 自检；不引入新依赖；不改 `engines`（Phase 0 保持 Node>=18；D6 提升留到实际需要 SQLite 时再处理）。
7. 更新 `CHANGELOG.md`（Unreleased/Phase 0 条目：设计文档、纯函数、接口/契约测试、测试基础设施修复），必要时 README 指向 `docs/`；不改现有运行代码路径（`router.js`/`transport.js`/`dsh/index.js`/`client.js` 均不动）。
8. 运行：核心 `node test.mjs`、`node test-e2e.mjs`、新策略测试、`task-store-contract.mjs`、`local-fixture.mjs`；插件 `node test.mjs`、`node test-client.mjs`、`node test-contract.mjs`（缺内核场景单独验证 exit 1）。汇报结果/文件/兼容性影响/已知风险，等待确认后再进入“前置修复”。
9. 每仓库独立提交（或明确两个提交+回滚哈希），Phase 0 可单独回滚：仅移除新增 `docs/`、`lib/policy/`、`lib/task/`、`test/*`、还原 `test.mjs`/`test-e2e.mjs`/`test-contract.mjs`/`package.json`；无数据/运行行为迁移。

---

## 7. 预计修改/新增文件（Phase 0）

### 7.1 核心仓库 `download-router`（multiroute-dl）

| 动作 | 文件 | 说明 |
| --- | --- | --- |
| 新增 | `docs/ARCHITECTURE.md`、`docs/TASK-LIFECYCLE.md`、`docs/API-CONTRACT.md`、`docs/PREDICTION-ENGINE.md` | 四份设计文档 |
| 新增 | `lib/policy/conflict.js`、`lib/policy/checksum.js`、`lib/policy/idempotency.js`、`lib/policy/timeouts.js`、`lib/policy/errors.js` | 纯函数/错误码常量 |
| 新增 | `lib/task/task-store.js` | TaskStore 接口/typedef/方法常量/断言辅助（无生产实现） |
| 新增 | `test/policy-conflict.mjs`、`test/policy-checksum.mjs`、`test/policy-idempotency.mjs`、`test/policy-timeouts.mjs`、`test/task-store-contract.mjs`、`test/local-fixture.mjs` | 纯函数/契约/fixture 测试 |
| 新增 | `test/fixtures/memory-task-store.mjs`、`test/fixtures/local-http-server.mjs` | 测试夹具（仅测试，不发布生产路径） |
| 修改 | `test.mjs` | 移除 CLI 子进程 skip（改用 --result 文件）；保留旧断言 |
| 修改 | `test-e2e.mjs` | 使用共享本地 fixture（可加路由配置），保留 6 项断言 |
| 修改 | `package.json` | `scripts.test` 加入新测试；不增依赖、不改 engines（Phase 0） |
| 修改 | `CHANGELOG.md`（必要时 `README.zh-CN.md`/`README.md` 指向 docs） | 记录 Phase 0；文档指针 |

### 7.2 DSH 适配仓库 `dsh-download-router`（dsh-multiroute-dl）

| 动作 | 文件 | 说明 |
| --- | --- | --- |
| 修改 | `test-contract.mjs` | 缺真实内核时明确失败 exit 1（去静默 skip）；12 项契约保留 |
| 修改 | `CHANGELOG.md`（可选小条目） | 记录测试地基修复 |
| 新增（可选） | `docs/ADAPTER-DSH.md` | DSH 适配层与市场索引说明（若确认需要；四份核心文档在核心仓库） |
| 不修改 | `dsh/index.js`、`client/client.js`、`market/index.json`、`cordis.patch.yml`、`package.json`、`test.mjs`、`test-client.mjs`、`lib/index.legacy.js` | Phase 0 不动运行代码/市场索引/配置/依赖 |

### 7.3 Phase 0 明确不做（防止范围蔓延）

- 不实现完整 TaskService/Worker/TaskStore 生产实现（FileTaskStore/SQLite）/lease 运行链路/取消工具/新 MCP 工具/EWMA/路由评分/熔断/动态换线/来源适配器。
- 不修改 `router.js`、`transport.js`、`special.js`、`guard.js`、`dsh/index.js`、`client/client.js` 等运行路径（前置安全修复在下一阶段单独做且有独立测试）。
- 不删除任何文件（`lib/index.legacy.js`/`CON` 等不动；D7 只允许后续标 deprecated）。
- 不引入第三方依赖、不新增 npm 包、不改市场索引。

---

## 8. Phase 0 验收标准与风险

**验收**：
1. 四份设计文档完成并互相一致（D1–D8/R1–R8 口径一致：host-agnostic 核心归属、参数默认值、错误码、状态机、TaskStore 契约、文件身份/校验/复用/TTL 关系、超时拆分）。
2. `lib/policy/` 纯函数有完整单测；零 I/O/零网络/零时钟依赖（可注入）；node>=18 可运行。
3. `test/task-store-contract.mjs` 可执行且对测试参考实现全部通过；契约覆盖 create/get/update/list/delete/recover/cleanup 及原子 claim/lease/心跳/过期恢复/并发去重/状态一致性（第 5.2）。
4. `test-contract.mjs` 缺内核明确失败；原有全部测试通过（内核原 60 项+e2e 6 项；插件 35+5+12 项）；无跳过必要测试、无降低断言/伪造成功。
5. `test/fixtures/local-http-server.mjs` 可离线自检；不访问公共网络/第三方服务。
6. 仅 Phase 0 范围内的文件被改动；无生产行为改变；每个仓库可独立回滚。

**已知风险/待确认**：
- 核心归属（放内核仓库）为本计划基于 D1 的提案；如果你希望放插件仓库或新建包，确认时指出即可调整。
- 文件身份 `fileId` 在不同 OS/文件系统的可获得性（Windows 可能无法用 Node 内置稳定取得）已在设计中要求“不可靠则不通过快速身份检查、不伪造匹配”；具体可用的平台 API 在 Phase 1 实现前验证。
- DSH 会话身份/面板切换 API 尚未验证（R7 前置调查，不在 Phase 0 代码范围）。
- 参数兼容矩阵中 `timeoutMs/onConflict` 对 active 与 completed 的差异处理已在 3.2 明确；若你希望 completed 也严格比较执行参数请指出。
- 文档放在核心仓库 `docs/`、插件仓库仅可选 ADAPTER 文档；如需在插件仓库镜像四份文档需确认避免双份维护。

**当前状态：等待你确认本 Phase 0 实施计划（含第 1 节目录归属提案与第 3 节矩阵/校验/复用关系），确认后才开始修改代码；在此之前不动任何项目源代码。**
