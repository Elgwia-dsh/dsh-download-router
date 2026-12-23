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