# Phase 0 实施报告（2026-12-24）

> 状态：**Phase 0 实施完成，已分别提交到两个仓库；等待舰长审阅确认后，才进入前置修复与 Phase 1**。  
> 本轮未修改生产运行时代码，未实现 TaskService / Worker / FileTaskStore / EWMA / 调度 / 新 MCP 工具。

## 1. 提交与回滚点

| 仓库 | 路径 | Phase 0 提交 | 回滚基线 | 说明 |
| --- | --- | --- | --- | --- |
| 内核 multiroute-dl | `E:\dsh-home\plugins\download-router` | `ede89dd` `phase0: 冻结设计文档、纯策略模块与 TaskStore 契约测试` | `8bc7356` | 24 files changed, 4960 insertions(+), 65 deletions(-) |
| DSH 适配插件 dsh-multiroute-dl | `E:\dsh-home\plugins\dsh-download-router` | `c75b7b0` `phase0: 内核缺失时契约测试明确失败` | `36df0e0` | 2 files changed, 9 insertions(+), 3 deletions(-) |

- 两仓库均未 push；各自 `git status --short` 仅剩原先未跟踪的 `CON`（未修改、未暂存、未删除）。
- 回滚：在对应仓库 `git revert <Phase0提交>` 或 `git reset --hard <回滚基线>`。
- Phase 0 提交均未触碰基线已有的 `lib/router.js`、`transport.js`、`special.js`、`guard.js`、`permission.js`、`config.js`、`bin/dl.js`、`lib/index.js`、插件 `dsh/index.js`、`client/client.js`、`market/index.json`、`cordis.patch.yml`、插件 `package.json`。

## 2. 新增/修改文件清单

### 2.1 内核仓库（按提交顺序）

**新增**

- 设计文档（来自设计冻结档案，标题/状态标注为 Phase 0 冻结稿）：`docs/ARCHITECTURE.md`、`docs/TASK-LIFECYCLE.md`、`docs/API-CONTRACT.md`、`docs/PREDICTION-ENGINE.md`。
- Policy 纯函数模块（零 I/O、零网络、无真实时钟依赖）：
  - `lib/policy/errors.js`（39 个注册错误码；含 API-CONTRACT §9 使用的 `TASK_NOT_FOUND`/`TASK_NOT_TERMINAL`）
  - `lib/policy/conflict.js`（冲突请求解析、产物类型、策略校验、rename 候选、目标解析、已有目标分类）
  - `lib/policy/checksum.js`（sha256/md5、严格 hex 校验、trustPolicy 上游信任判定、校验计划、摘要比较、结果格式化）
  - `lib/policy/idempotency.js`（URL/路径词法规范化、幂等键、参数兼容矩阵、复用决策、身份比较/稳定性/完成复用评估）
  - `lib/policy/timeouts.js`（任务超时 vs 调用等待预算、等待策略纯决策）
- TaskStore 七方法接口定义：`lib/task/task-store.js`（只有常量、JSDoc、`ALLOWED_TRANSITIONS`、`assertTaskStoreShape`；无生产实现）
- 测试与夹具：
  - `test/policy-conflict.mjs`（T01）
  - `test/policy-checksum.mjs`（T02）
  - `test/policy-idempotency.mjs`（T03）
  - `test/policy-timeouts.mjs`（T04）
  - `test/task-store-contract.mjs`（T05；导出可复用 `runTaskStoreContract({ storeFactory, tmpDir?, hooks? })`，覆盖 C01–C14）
  - `test/local-fixture.mjs`（T06）
  - `test/fixtures/memory-task-store.mjs`（仅测试用 MemoryTaskStore；非生产实现）
  - `test/fixtures/local-http-server.mjs`（127.0.0.1 本地 HTTP 夹具）

**修改**

- `test.mjs`：CLI 调用不再用 stdout/stderr 管道，改为 `--result` 临时文件（help/version 的 stdout 重定向到临时文件）；移除 EPERM 管道 skip，原有 60 项断言保留并让 4 项 CLI 测试真实执行。
- `test-e2e.mjs`：改用共享 `test/fixtures/local-http-server.mjs`，原有 6 项端到端断言保留。
- `package.json`：仅 `scripts.test` 串联原测试与 Phase 0 新测试；依赖、`exports`、`engines`（Node >=18）未变。
- `README.md`、`README.zh-CN.md`：新增指向 `docs/` 的设计文档说明。
- `CHANGELOG.md`：新增 Unreleased Phase 0 记录。

### 2.2 插件仓库

- `test-contract.mjs`：内核缺失时由 `skip + exit 0` 改为 `FAIL + exit 1`；已有 12 项权限契约测试保留。
- `CHANGELOG.md`：新增 Unreleased Phase 0 记录。

## 3. 关键实现口径

- **错误处理**：Policy 预期内失败统一返回 `{ ok:false, error:{ code, message, retryable, category, details? } }`，不抛异常；成功返回 `{ ok:true, ... }`；输入不 mutate（测试用 deep freeze 校验）。
- **冲突策略**：显式 `onConflict` 优先，`overwrite` 为显式别名，`onConflictSource` 区分 `explicit` / `explicit-alias` / `config` / `default`；矛盾组合 `CONFLICTING_PARAMS`；目录/多文件/unknown 的 overwrite 一律 `OVERWRITE_NOT_ALLOWED_FOR_DIRECTORY` 且只建议 rename；Windows 保留名/非法字符/尾点空格/NFC/长度与 POSIX 字节上限均有测试。
- **校验与信任**：仅 sha256/md5；`upstream_official` 必须由本地可信 `trustPolicy` 白名单 + host/apiEndpoint + `tlsVerified===true` + 完整产物绑定判定；`trustPolicy` 中 `requireTls:false` 视为非法，不能关闭 TLS 要求；自报 `official/trustLevel/trustPolicy` 一律忽略；`verify:always` 无预期只计算摘要且 `verified:false`；`formatVerification` 仅 `status=verified`、可信来源、预期/实际齐全且摘要一致时 `verified:true`，不一致归为 `mismatch`。
- **幂等与状态**：`interrupted` 不是 active 但不是终态，继续占用 `idempotencyKey`/`destinationClaim`；`recovering` 与 `interrupted` 在 `decideReuse` 中只能 `await_recovery` / `param_conflict` / `reject`，绝不 `create_new`；仅终态释放占用。URL 仅归一协议/主机/默认端口/去 fragment，保留查询顺序、重复键、编码、签名/token、path 大小写与 userinfo。
- **复用与身份**：completed 复用默认 TTL 30 天；`force`/`refreshBaseline`/参数不兼容/TTL 过期或关闭→不复用；快速身份要求 size/mtimeMs/fileId 且 `reliable`/`fileIdAvailable` 为真；reverify 前后稳定性要求 `regular_file`、`reliable`、`fileIdAvailable`、`changeTimeAvailable`、`handleMatchesPath` 全为真且 size/mtimeMs/fileId/changeTimeMs 全等，否则 fail closed。**Phase 0 只做纯快照判断，不实现真实文件句柄、fstat/lstat、ctime 采集、文件锁或流式哈希链路（Phase 1 实现）。**
- **超时与等待**：任务执行 `timeoutMs` 与调用等待预算 `waitBudgetMs` 独立；`waitBudgetMs` 超限默认 `WAIT_BUDGET_TOO_LARGE`，仅显式 `clampWaitBudget:true` 才截断并 `capped:true`；`planWaitPolicy` 只做纯决策，不读时钟、不取消任务；安全余量兼容 `safetyMarginMs` 与 `safetyMarginSeconds`。
- **TaskStore**：七方法接口固定；原子唯一性/占用按 non-terminal 状态；`update` 的版本/状态/claim/lease 均在串行原语内完成，终态只允许 `artifact/verification/result` 白名单更新；`recover` 只接管过期/缺失 lease，不释放占用，幂等；`cleanup` 只清理终态过期记录与任务暂存目录，dryRun 不修改，绝不触碰用户最终文件；Memory 夹具用注入时钟、深拷贝、串行队列，不调用真实 sleep。
- **测试基础**：原内核 `test.mjs` 由 60 通过 + 4 skip 变为 64 通过 + 0 skip；`test-e2e.mjs` 6 项保持；插件缺失内核已验证 exit 1。

## 4. 实际测试命令与输出（最终提交前运行）

### 4.1 内核 `npm test`（工作目录 `E:\dsh-home\plugins\download-router`）

```text
> multiroute-dl@1.0.5 test
> node test.mjs && node test-e2e.mjs && node test/policy-conflict.mjs && node test/policy-checksum.mjs && node test/policy-idempotency.mjs && node test/policy-timeouts.mjs && node test/task-store-contract.mjs && node test/local-fixture.mjs

test.mjs:              64 passed, 0 failed
test-e2e.mjs:           6 passed, 0 failed
test/policy-conflict:  12 passed, 0 failed
test/policy-checksum:  12 passed, 0 failed
test/policy-idempotency: 17 passed, 0 failed
test/policy-timeouts:   7 passed, 0 failed
test/task-store-contract: 18 passed, 0 failed（C01–C14，部分类别含多个测试项）
test/local-fixture.mjs: 6 passed, 0 failed
EXIT 0
```

总计：**142 passed, 0 failed, 0 skipped**。

### 4.2 插件 `npm test`（工作目录 `E:\dsh-home\plugins\dsh-download-router`）

```text
> dsh-multiroute-dl@1.2.2 test
> node test.mjs && node test-client.mjs && node test-contract.mjs

test.mjs:          35 passed, 0 failed
test-client.mjs:    5 passed, 0 failed
test-contract.mjs: 12 passed, 0 failed
EXIT 0
```

总计：**52 passed, 0 failed**。

### 4.3 内核缺失时的插件契约测试（隔离临时目录实测）

```text
EXIT 1
[stderr] FAIL 契约测试：找不到内核（设 DL_KERNEL_INDEX，或把 download-router 放到旁边）
```

### 4.4 MemoryTaskStore 限制声明

契约测试输出明确打印：`NOTE MemoryTaskStore is a TEST-ONLY fixture: no persistence, cross-process locks, crash recovery, disk-full/permission or Windows filesystem semantics are proven here.` Phase 0 通过不等于生产 TaskStore 验收；Phase 1 FileTaskStore 必须不改断言通过同一套 `runTaskStoreContract`，并另行通过真实并发、跨进程、崩溃恢复、磁盘满/权限、Windows 文件语义专项测试。

## 5. 设计决策与实现边界

- 核心仓库与插件仓库保持 D1 边界：核心放 `download-router`，插件只做适配层与市场索引；本轮未新建包、未移动既有文件。
- 死文件/无效键（如 `lib/index.legacy.js`、`shards`）保留 deprecated，不删除（D7）。
- Policy 纯函数不读文件/网络/真实时钟；FileTaskStore 与真实文件校验链路按顺序留到 Phase 1，EWMA/调度留到 Phase 2，不提前实现（D8/R8）。
- `docs/` 位于仓库但未加入 npm `files` 白名单（按“package 结构不变”约束）；如需随 npm 发布设计文档，需另行确认调整 `files`。
- Phase 0 测试套件在 C09/C10 的损坏记录/清理失败注入通过测试专用 helper 或 `runTaskStoreContract` 的 `hooks` 提供（Memory 夹具已提供 `__injectCorrupt`/`__setTempDir`/`__failCleanup`；Phase 1 需提供等价故障注入钩子）；不提供钩子时测试直接失败，不静默跳过。

## 6. 兼容性影响与已知风险

- **运行时行为**：无变化。新增 `lib/policy/` 与 `lib/task/task-store.js` 尚未被 `router.js`/`bin/dl.js`/插件运行时引用；`package.json` 依赖、exports、engines 未改。
- **测试行为**：`test.mjs` 现在会真实执行 4 项 CLI 测试，不再因沙箱管道 EPERM 跳过；`test-contract.mjs` 在内核缺失时由 exit 0 变为 exit 1（预期修正）。
- **已知边界**：`reverify` 与 completed 复用决策的编排属于 TaskService/Phase 1 职责；按冻结设计，`reverify:true` 必须在复用/新建决策前单独分支（TASK-LIFECYCLE §4.2），不得把 `decideReuse` 的 `create_new` 直接当作下载指令而绕过 reverify。Phase 0 只验证纯策略与契约，不实现该编排。
- **已知边界**：可信 `trustPolicy` 的加载路径（仅核心可信本地配置/代码内置默认值）、适配器 provenance 采集与隔离、只读句柄 fstat/lstat/ctime 采集均需 Phase 1 落地并由集成测试验证；Phase 0 只冻结并测试纯函数判定。
- **尚未验证**：Memory 夹具无法证明持久化、跨进程锁、真正崩溃恢复、磁盘满/权限拒绝、Windows 文件锁/rename 行为；这些全部留给 Phase 1 专项测试，不在本轮声称满足。

## 7. 结论与下一步

Phase 0 范围（设计文档入库、五个 Policy 模块、TaskStore 接口定义、T01–T06 测试与夹具、原有测试地基修正、插件缺失内核失败语义）已完成并通过上述实际测试。**当前停在等待舰长审阅确认；确认后才进入前置修复阶段，不自动进入 Phase 1。** 后续继续按“前置修复 → Phase 1 → Phase 2 → Phase 3 → Phase 4”顺序，每阶段独立提交、完整测试、汇报并保留回滚点；不降低断言、不跳过必要测试、不伪造成功。
