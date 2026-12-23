# Phase 1 核心架构实施与测试报告（阶段进度，不是全量验收声明）

> 日期：2026-12-24  
> 范围：Phase 1 的 1.2–1.6 核心链路，以及 1.7 的凭据脱敏/代理凭据不入 argv 部分。  
> 结论：**核心链路已实现、测试通过并提交；Phase 1 尚有 1.6/1.7 收口项未完成，不宣称 Phase 1 全部验收通过。**

## 1. 提交基线

- 内核 `download-router`：基线 `70e4b85`（前置安全修复）→ `f912ff9`（1.2 FileTaskStore）→ `8e28c72`（1.2b 只读查询与 Windows 锁竞争加固）→ `287519c`（1.3–1.6 Worker/TaskService/取消恢复/可信 reverify）→ `4afdeb7`（1.7a 凭据脱敏与代理凭据不入 argv）。
- 插件 `dsh-download-router`：基线 `29f2d9a` → `7bc7336`（1.4 download 接入 TaskService/Worker，新增 download_cancel 与状态任务查询）→ `48a8cea`（1.7a 面板/探测展示脱敏）。
- 本轮未发布 npm，未改 npm 版本号；两仓库除原有未跟踪 `CON` 外干净。

## 2. 已完成项

### 2.1 FileTaskStore（1.2 / 1.2b）

- 新增 `lib/task/file-task-store.js`，七方法 `create/get/update/list/delete/recover/cleanup`，不增不减；`<dataDir>/tasks/<taskId>/state.json` 同目录临时文件 + rename 原子替换；每次操作从磁盘重读，读方法返回深拷贝。
- 同实例单写者队列；跨进程 `locks/store.lock` 短锁（`wx` 创建、同机死 PID 回收、活锁超时 `STORE_BUSY`）；Windows 并发创建/删除锁的 `EPERM/EACCES` 竞争重试与解锁重试，绝不删除他人活锁。
- 终态释放幂等键/目标声明；非终态（含 interrupted/recovering）占用；CAS/租约所有权/状态机/终态白名单与 Phase 0 语义一致。
- `readOnly:true` 供状态查询：不创建目录/文件、不加写锁、所有写方法拒绝 `STORE_IO_ERROR`。
- 测试：`test/file-task-store.mjs` 原样运行 C01–C14 契约断言（不改断言）通过，并追加 F01–F06（跨实例持久化、半写/损坏隔离、活锁拒绝、死锁回收、cleanup 不删用户文件、readOnly 零写）；`test/file-task-store-cross-process.mjs` 用真实 OS 子进程验证并发 create/CAS claim/recover 唯一性、STORE_BUSY 与死锁回收（X01–X04）。

### 2.2 Worker 与文件协议（1.3）

- 新增 `bin/dl-worker.js`：每次任务独立 Node 进程，detached、stdio ignore、不通过管道传数据；以 TaskStore 为唯一状态权威。
- 启动按状态 claim（queued→inspecting、recovering/interrupted 接管），带 workerId/pid/host/leaseUntil 租约，定时 heartbeat 更新 lease 与 progress；失去租约停止状态写。
- 任务目录写 `progress.json`、`events.jsonl`、`runtime.json`、`cancel.flag`；阶段文件含进度/线路/错误；终态清 lease。
- 取消：queued 重新启动前检查 cancel.flag 直接 canceled；运行中由 TaskService 写 flag、用 `lib/proc.js` 终止整棵进程树、清理尝试产物并将任务 CAS 到 canceled（终态保持）；verifying/queued 取消有测试。
- 测试：独立内核集成套件 P01–P17（见下）覆盖真实 Worker 完成、同键复用、摘要失败、默认不覆盖、运行中取消、queued/过期租约恢复、双真实 Worker 竞争（仅一个 claimed）、强杀 Worker 后租约过期前不接管/过期后 recover→recovering→新 Worker 完成。

### 2.3 TaskService 与插件工具接入（1.4）

- 新增 `lib/task/service.js`：`submit/waitForTask/getTask/listTasks/cancelTask/resumePending`；参数规范化、幂等复用决策、创建 TaskRecord、写 runtime.json、拉起 Worker；不维护第二份任务状态。
- 等待预算与任务执行预算分离：`background` 立即 accepted；`sync` 最多等待 `waitBudgetMs` 后返回同一 `task_id` 且不取消；`auto` 无可靠估计时按冻结策略回退 background（`estimate_unavailable`）。预算到期/转后台不重启、不重复执行器。
- 插件 `download` 新参数：`executionMode`、`waitBudgetMs`（0–840000，低于 15 分钟工具超时）、`checksum`（字符串或 `{algo:sha256|md5,value}`）、`verify`（on-demand/always）、`force`、`reverify`；保留旧 `sha256`/`dest`/`timeoutMs`/`mode`/`special`/`refreshBaseline` 与旧返回 `text/ok/path`。
- 新增 `download_cancel` 工具；`download_status` 支持可选 `task_id`、`limit/offset/cursor`，按调用方 session 过滤只读查询（任务不存在或不属于本会话不泄露存在性）；原无参数状态输出/路径表保留并附近期任务。
- output schema 扩展已声明全部返回字段；凭据不进工具文本。
- 测试：内核 P01–P17；插件 `test-tasks.mjs` T01–T09 用真实内核 + 独立 Worker + 本地 HTTP 验证 background/sync/auto、sha256/md5、不匹配不落坏文件、completed 同 task_id 复用、force + 默认不覆盖、取消、会话隔离、旧参数兼容、reverify 工具链路、状态分页。

### 2.4 保守预测（1.5）

- 新增 `lib/prediction.js`，`estimate` 纯函数、模型名 `ewma-v1`，无文件/网络/真实时钟依赖；使用调用方传入 total/probe/history/retryStats/config，支持 EWMA 历史、样本量/变异系数置信度、保守速度系数、启动/校验/重试开销；无输入返回不可估计与 confidence 0。
- 当前 TaskService 尚无真实 probe/历史统计注入，所以 `auto` 始终走保守 background；PR01–PR05 验证公式/边界/不 mutate/可解释字段。没有真实样本，不宣称 P50/P90、误超时率或分流准确率达到任何指标；路由统计/评分/熔断/动态换线留 Phase 2。

### 2.5 恢复与可信 reverify（1.6 已实现部分）

- Worker lease 过期接管与强杀恢复见 P08/P17；TaskService `resumePending` 对 queued/recovering 拉起，活跃租约跳过。
- 新增 `lib/task/identity.js`：只读句柄 fstat + 路径 lstat，记录 presence/size/mtimeMs/fileId/changeTimeMs/可靠标志/handleMatchesPath；不可得 fail closed。
- 新增 `lib/task/reverify.js`：同一只读句柄流式（1 MiB 缓冲）计算摘要，校验前后身份快照；身份不可靠、路径与句柄不一致、尺寸/mtime/fileId/changeTime 变化都返回 unverified 与明确错误，不返回 verified:true。
- TaskService reverify 真实链路：只对已存在 completed 任务；不下载/不新建/不改写文件；可沿用记录内可信预期（request/upstream_official），无预期返回 `CHECKSUM_REQUIRED`；与 force/refreshBaseline 冲突 `CONFLICTING_PARAMS`；不因 TTL/reuseCompleted=false 阻断；匹配则更新 verification/artifact/result 并返回 `reverified:true`、同一 task_id；不匹配保留 completed 状态但标记 verification=mismatch、result.ok=false/verified=false、返回 CHECKSUM_MISMATCH；文件缺失/不可靠/变化 fail closed；不延长 TTL。
- 测试 P09–P14 覆盖通过/外部 touch 身份 mismatch 仍按哈希 verified/篡改 mismatch/无预期/冲突与活动任务/文件缺失，以及普通重提不再复用且受默认不覆盖保护。

### 2.6 安全加固已完成部分（1.7a）

- 新增 `lib/redact.js`：URL userinfo、敏感查询键（token/access_token/key/sig/signature/password/cookie/credential/session/…）值替换为 `***`，普通 URL 原样返回；文本替换 URL 凭据与 Bearer/Basic；对象深度脱敏不改原对象。
- 新增 `lib/proxy-env.js`，代理凭据改由子进程环境变量；curl/wget 移出 argv；yt-dlp/git 移出 `--proxy`/`-c http.proxy`；PowerShell/BITS 脚本只引用 `$env:DSH_DL_PROXY`；aria2c 写入每次调用独立临时配置文件（mode 0o600）并在 finally 清理，argv 只出现路径。
- history.jsonl 新写入整体脱敏；Worker 错误文本脱敏；CLI JSON/人类文本输出脱敏；插件面板/旧 tasks.json hydrate/探测展示脱敏（旧历史读取展示时脱敏，不回写删除旧数据）。
- 测试 `test/redact.mjs` R01–R05（URL 矩阵、文本、对象、代理环境/argv 构造器回归、history 写入脱敏）；插件 test.mjs 增加展示脱敏断言。

## 3. 测试结果

- 内核 `npm test`：**225 passed, 0 failed**。分组：既有 169 + 新 FileTaskStore 契约/持久化 18+7、跨进程 4、预测 5、TaskService/Worker 17、脱敏 5（与旧测试分组累计）。
- 插件 `npm test`：**62 passed, 0 failed**（原 52 + TaskService 工具集成 9 + 展示脱敏 1）。
- 测试均在本机 Windows + Node v24.22.1 执行；测试命令：`npm test`（内核 `E:\dsh-home\plugins\download-router`，插件 `E:\dsh-home\plugins\dsh-download-router`）。

## 4. 明确未完成/未证明项（不得当作完成）

1. **任务专属暂存目录未落地**：Worker 仍调用 `router.download({dest: 最终目标})`，HTTP 栈使用目标旁 `.part`；`<destParent>/.dsh-dl-staging/<taskId>/` 的布局与清理接口存在，但 Worker 未在该目录下载/发布。取消时靠 `cleanupAttemptArtifacts(dest)` 清 `.part` 等，不是完整任务暂存协议。
2. **发布后终态前崩溃补齐未实现**：Worker 已完成最终文件发布但尚未写 completed 时被杀，抢占 Worker 会重新下载并可能得到 `DESTINATION_EXISTS`，没有“识别本任务已发布并补齐终态”的事务日志/对账。
3. **崩溃/文件系统专项不完整**：缺少真实断电/磁盘满/权限拒绝专项、fsync/目录同步保证、Orphan 暂存完整生命周期与 Windows rename 失败注入；现有 F/X/P 测试不能等同这些验收。
4. **资源限制未实现**：`maxBytesPerTask/minFreeBytes/maxRedirects/maxTaskSeconds` 等配置化执行、探测字节/超时上限、并发任务/同域并发限制尚未完成；重定向仍有硬编码上限。
5. **只读 status/probe 零系统临时写未完成/未证明**：CLI 状态探测与传输栈仍可能使用系统临时目录缓冲；`pickWritableDir` 仍回退到 `tmpdir()`，未做到所有数据/临时目录都在允许根内。
6. **权限快照为部分实现**：插件把宿主策略算成 runtime cfg 传给 TaskService，Worker 通过 env 继承；但仍有上述 tmpdir 回退，且未完成冻结要求的全部统一快照/越权专项。插件工具 schema 已拒绝未知字段（含 trustPolicy 等外部传入），核心内部 trustPolicy 未扩展。
7. **预测没有真实回放/验收分布**；`auto` 目前保守恒 background，Phase 2 才做真实统计/评分/熔断/动态换线。
8. **special（yt-dlp/git）经 Worker 的端到端、目录产物校验/取消与摘要处理未专项验证**；前置安全修复的 special 不回落测试仍通过。
9. 未发布 npm、未改版本号；插件依赖仍 `multiroute-dl ^1.0.5`。

## 5. 回滚与下一步

- 回滚点：内核 `70e4b85`（前置安全修复）、`f912ff9`（仅 FileTaskStore）；插件 `29f2d9a`（工具尚未接入 TaskService）。各步为独立提交，可按 commit 回滚。
- 下一步优先顺序：① 1.6 任务暂存目录 + 发布事务/恢复补齐；② 1.7 资源限制、只读零系统临时写、pickWritableDir 收口与专项安全测试；③ 补崩溃/文件系统测试后再宣告 Phase 1 完成；④ 再按计划进入 Phase 2。
