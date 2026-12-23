# FILE-CHANGE-MAP（规划稿 · 未实施）

> 配套：`AUDIT-REPORT.md` / `IMPLEMENTATION-PLAN.md`  
> 说明：本表是**预计**改动清单，不是已实施变更。审计阶段未修改、未删除、未新增任何项目源码文件；本表用于你确认范围、逐项批准后再进入实施。路径相对各仓库根：  
> - 插件 = `E:\dsh-home\plugins\dsh-download-router`（包名 dsh-multiroute-dl）  
> - 内核 = `E:\dsh-home\plugins\download-router`（包名 multiroute-dl）

---

## 1. 预计新增文件

### 1.1 插件仓库（dsh-download-router）

| 新文件 | 所属阶段 | 用途 / 原因 | 影响模块 | 潜在兼容问题 | 对应测试 |
| --- | --- | --- | --- | --- | --- |
| `dsh/task/store.js`（TaskStore 接口 + 文件型实现：任务目录、原子 state、events、lease） | Phase 1 | 持久化任务生命周期，替代仅内存的展示任务表；统一 tasks.json 旧数据只读导入 | dsh/index.js 工具、面板 API | 旧 `tasks.json` 路径/格式需兼容读取；数据目录必须已过权限收窄（沿用 buildRuntime 的 dataDir） | `test-task-store.mjs` |
| `dsh/task/state-machine.js` | Phase 1 | 状态机/迁移表/终态守卫；单测纯函数 | TaskStore、Worker 协调 | 旧状态 running/done/failed 映射（done→completed、running→interrupted） | `test-state-machine.mjs` |
| `dsh/task/worker-bridge.js`（或 worker-client.js） | Phase 1 | 拉起/重连 detached Worker、文件协议通信、心跳/lease 观察、取消标志、进程树终止调用 | dsh/index.js、内核 worker | 沙箱管道不可用：必须文件协议；Worker 进程生命周期需决策 D3；Windows 与非 Windows 差异 | `test-worker-bridge.mjs` |
| `dsh/task/service.js`（submit/wait/status/cancel/result、幂等、预算等待） | Phase 1 | 统一任务服务；同步与异步只差等待方式 | dsh/index.js 四个工具、HTTP 任务接口 | 旧工具同步语义默认需保持（executionMode 默认 auto 需可回退 sync）；返回值新增字段但保留 text/ok/path | `test-task-service.mjs` |
| `dsh/task/policy.js`（或 `dsh/prediction.js`） | Phase 1 | 分流策略（阈值/置信度/等待预算/显式模式）纯函数；预测入口封装（预测器本体在内核 lib/prediction.js 或共享模块，见下） | TaskService | 无预测样本时保持旧同步行为（决策 D5） | `test-policy.mjs` |
| `dsh/task/format.js` | Phase 1/3 | 结构化结果 + 精简 text 渲染、错误码→提示、URL 脱敏输出 | download/status/probe 返回 | 旧文本摘要保留兼容；工具 output schema 扩展（additionalProperties:false 需同步改） | `test-format.mjs` |
| `dsh/redact.js`（或放内核并共享） | Phase 1 安全 | URL query/userinfo/cookie/proxy 凭据脱敏工具 | TaskStore、日志、构建结果、内核 history | 旧 tasks.json/history.jsonl 已含未脱敏旧数据：读取展示时需脱敏，不回写删除 | 安全/脱敏测试 |
| `test-task-store.mjs` / `test-state-machine.mjs` / `test-worker-bridge.mjs` / `test-task-service.mjs` / `test-policy.mjs` / `test-prediction-contract.mjs` / `test-recovery.mjs` / `test-integration.mjs` | Phase 1 | 新功能配套测试（纯函数 + 本地 HTTP + 真实 worker/杀进程/恢复） | — | 需保证离线可跑；缺内核时契约测试必须失败（不再静默 skip） | 自身 |
| `docs/ARCHITECTURE.md` / `docs/TASK-LIFECYCLE.md` / `docs/PREDICTION-ENGINE.md` / `docs/API-CONTRACT.md`（或放会话/仓库 docs，按团队习惯） | Phase 0 | 方案文档第 10 节要求的设计文档；冻结接口/状态机/参数/兼容边界 | 全部 | 无运行时代码影响 | 评审通过 |
| `docs/CHANGELOG 更新由现有 CHANGELOG.md` 承担，不新建 | — | — | — | — | — |

### 1.2 内核仓库（download-router / multiroute-dl）

| 新文件 | 所属阶段 | 用途 / 原因 | 影响模块 | 潜在兼容问题 | 对应测试 |
| --- | --- | --- | --- | --- | --- |
| `lib/prediction.js` | Phase 1 | 可解释 EWMA 速度/耗时预测、置信度、动态重估纯函数；供 Worker/TaskService 调用 | router、worker | 纯新增，不影响旧 `download()`；需注意 kbps(KiB/s) 与 B/s 单位统一 | `test-prediction.mjs` |
| `lib/taskRunner.js` / `lib/worker.js` / `bin/dl-worker.js` | Phase 1 | 长生命周期 Worker：消费任务目录协议、lease/心跳、取消、进度/事件、调用内核执行；任务级临时文件管理 | bin/dl.js、router.js | 旧 CLI/库 API 保持；文件协议与旧 `--config/--result` 并存；沙箱无管道约束 | `test-worker.mjs` / `test-recovery.mjs` |
| `lib/taskStore-fs.js`（或内核侧轻量任务状态读写辅助，若 Worker 需要直接读写 state） | Phase 1 | 与插件 TaskStore 共享同一目录格式与 schema；避免两套写逻辑漂移 | Worker、router | 数据格式版本 `schemaVersion`；并发写只允许 lease 持有者 | `test-task-store.mjs`（与插件共用契约） |
| `lib/stateMachine.js`（若与插件分置，则共享同一状态表/测试向量） | Phase 1 | 状态合法迁移校验；内核侧事件类型映射 | Worker | 与插件状态机保持同构，契约测试校验 | 状态机测试向量 |
| `lib/sources.js` | Phase 2 | URL 规则 + 响应探测得到来源类型/适配器；不再仅靠扩展名 | router、adapters | 旧 `classify` 保留（站点分类用于代理优先级）；分类语义不混淆 | `test-sources.mjs` |
| `lib/adapters/index.js` + `lib/adapters/http.js` | Phase 2 | 统一适配器接口与注册表；HTTP 适配器包装现有 transport/routes | router、transport | 旧 special/镜像行为保留；HTTP 适配器输出需兼容旧结果最小字段 | `test-adapters-http.mjs` |
| `lib/adapters/git.js` / `ytdlp.js` / `github.js` / `huggingface.js` / `package-registry.js` | Phase 2（按需拆分/先后） | 各来源适配器：detect/inspect/estimate/execute/resume/cancel/verify 能力声明；不支持项显式 `UNSUPPORTED` | special.js、routes.js | 旧 `--special` 与镜像规则必须继续可用；不改变“Git 是目录、视频是页面”语义；GitHub/HF/npm 仅在识别确定时启用 | 各适配器独立测试 + `test-special-no-fallback.mjs` |
| `lib/routeStats.js` | Phase 2 | 域名×线路×代理×适配器×模式的统计仓库与持久化（原子写、节流、时间衰减） | scheduler、baseline | 旧 baseline.*.json 保留并可作初始统计源；统计文件新格式带版本 | `test-route-stats.mjs` |
| `lib/scheduler.js` | Phase 2 | smart 评分/归一化/熔断/半开/选择记录；`legacy` 模式走旧函数 | router（planRoutes/judgeProbe/rankCandidates/floorCandidates 保留） | **默认 legacy** 保证行为不变；smart 需开关；导出旧函数签名不变 | `test-scheduler.mjs` |
| `lib/resume.js`（或并入 transport/http 适配器） | Phase 2 | 资源身份（ETag/Last-Modified/Content-Length/Accept-Ranges）探测与比对、If-Range、Content-Range 校验、安全续传/拒绝拼接 | transport.js、router.js | 旧 nodeFetch 的 `.part` 续传行为改为任务唯一临时文件，旧路径兼容策略需确认；默认 no-clobber 影响旧行为（D5） | `test-resume.mjs` |
| `lib/security/url.js` / `cidr.js` / `redact.js`（可并入 guard.js，但建议独立便于测试） | Phase 1/2 安全 | DNS 解析（可注入 resolver）、完整 CIDR 校验、重定向每跳校验、IP 绑定 lookup、脱敏 | guard.js、transport.js、所有适配器 | 导出旧 `validateTarget/validateRedirect/validateDest/checkDownload` 签名与基本行为兼容；测试需要可注入 resolver，生产路径不可被绕过 | `test-security-url.mjs` / `test-cidr.mjs` / `test-redact.mjs` |
| `lib/proc.js`（进程树终止/取消 helper） | Phase 1 | 统一 Windows taskkill /T /F 与 POSIX 进程组终止；内层超时/取消也杀树；spawn 清理 | detect.js、special.js、transport.js | 替换内层 `child.kill()`；保留旧函数行为语义（超时返回错误） | `test-proc-tree.mjs`（Windows 实测 + 可用时 POSIX） |
| `test-prediction.mjs` / `test-sources.mjs` / `test-adapters-*.mjs` / `test-route-stats.mjs` / `test-scheduler.mjs` / `test-resume.mjs` / `test-security-url.mjs` / `test-cidr.mjs` / `test-proc-tree.mjs` / `test-worker.mjs` / `test-recovery.mjs` / `test-contract-matrix.mjs` | 各阶段 | 新能力配套测试；本地 HTTP fixture、假工具脚本（yt-dlp/git/aria2 桩）、故障注入；CI 缺真实内核/缺依赖失败 | — | 不删除旧测试；明确 skip 条件只在环境能力缺失并写入报告 | 自身 |

---

## 2. 预计修改文件

### 2.1 插件仓库（dsh-download-router）

| 修改文件 | 所属阶段 | 修改原因 / 内容 | 影响模块 | 潜在兼容性问题 | 对应测试 |
| --- | --- | --- | --- | --- | --- |
| `dsh/index.js` | Phase 1/3 | 接入 TaskService（初始化/关闭、存储目录、Worker 桥）；download 工具新增 `executionMode/waitBudgetMs/checksum` 参数与结构化输出 schema；status 支持 `task_id/分页`；新增 `download_cancel` 注册（四工具旧名/旧语义保留）；结果格式化改用 `format.js`；任务 HTTP 接口增加详情/操作并保持旧字段；权限计算输出不可变 `effectivePolicy` 并传给内核 | 全部工具、面板 API、权限 | **核心兼容风险点**：默认同步语义、旧参数/返回字段、`additionalProperties:false` schema、注册工具数量断言（test.mjs:382-394 需更新为新工具数并保留旧四工具断言）；不得改变 `mode` 含义；`buildRuntime` 测试断言必须继续通过 | `test.mjs` 扩展 + 新 TaskService 测试 + 契约 |
| `client/client.js` | Phase 3 | 面板消费 TaskStore/TaskService 视图：分区（进行中/排队/完成/失败）、ETA、线路、校验/续传状态、取消/重试/复制等按钮按能力显示；轮询退避；保持旧 API 字段与 slots/id/order | UI | 旧按钮/面板行为保留；需重启 DSH 宿主才加载新 client（既有事实）；响应字段只增不删 | `test-client.mjs` 扩展（桩需增强） |
| `test.mjs` | Phase 1/3 | 现有权限/任务表测试保留；任务表若被 TaskStore 替代需改写为适配层测试；新增工具 schema/返回/取消测试；工具数断言更新 | — | 不得删除已有测试；旧断言（四工具名称）保留并追加新工具断言 | 自身 |
| `test-contract.mjs` | Phase 1/2 | **缺内核时由 skip 改为 exit 1**（方案要求）；增加 TaskStore/TaskService ↔ Worker/内核的 schema 契约、版本范围、新权限模型、`executionMode`/结果字段兼容测试 | — | 在无内核的独立仓库开发环境会失败——按方案要求如此，需配套说明 DL_KERNEL_INDEX；本机有内核可通过 | 自身 + CI |
| `test-client.mjs` | Phase 3 | 适配新面板状态/按钮/退避轮询；保持老字段渲染断言 | — | 仅测试桩 | 自身 |
| `package.json` | Phase 1 | 版本号递增（如 1.3.0 起，按发布节奏）；`scripts.test` 增加新测试/契约（确保失败传播）；若采纳 SQLite/提升 Node 则改 engines（需 D2/D6 决策）；不升级无关依赖 | 构建/发布 | engines.dsh 范围在 DSH 正式版可能需同步（既有风险）；dependencies `multiroute-dl` 版本范围需与内核兼容矩阵一致 | CI/发布检查 |
| `cordis.patch.yml` | Phase 1/2 | 新增配置默认项（taskStore 路径/保留期/并发初值、prediction 阈值、executionMode 默认、scheduler 开关等）；**不覆盖用户 profile patch，不改旧键语义** | 配置 | 旧键（destDir/proxy/probeConcurrency/failRatio/floorRatio/baselineTtlHours/mirrors）原样保留；新键有默认值 | 配置测试 |
| `README.zh-CN.md` / `README.md` / `CHANGELOG.md` | 每阶段 | 同步真实行为：修掉 README 与实现不一致处（aria2 -x/-s、只读 probe/status 临时文件等，见审计 9.11）；记录新增工具/参数/行为/兼容矩阵/回滚说明 | 文档 | 文档滞后会误导后续审计；不把规划写成已实现 | — |

### 2.2 内核仓库（download-router / multiroute-dl）

| 修改文件 | 所属阶段 | 修改原因 / 内容 | 影响模块 | 潜在兼容性问题 | 对应测试 |
| --- | --- | --- | --- | --- | --- |
| `bin/dl.js` | Phase 1/2/3 | 增加 `--capabilities`（version/contractVersion/features/limits）与结果顶层 `contractVersion`；可新增 worker 启动/一次性任务子命令（保持旧 `url/--status/--baseline/--probe` 完全兼容）；下载调用接入 `executeTask` 或保持旧 `download()` 包装；参数上限/单位校验；`emit` 在只读 `--result` 写文件仍属有意行为需评估 | CLI/插件 | 旧参数解析、退出码、JSON 字段保留；新增字段只增不改；插件可能按旧 JSON 解析 | `test.mjs` 扩展 + 契约 |
| `lib/router.js` | Phase 1/2 | **修 special 失败回落**（yt-dlp/git 失败必须返回失败或不落到通用 HTTP）；sha256 校验逻辑（r.sha256 缺失不得静默成功；校验独立为 verify 阶段/返回 verified 状态）；任务唯一临时文件与 `cleanupAttemptArtifacts` 策略调整；接入 `executeTask(taskCtx)`（保留 `download(opts)` 兼容包装）；smart 调度接入（legacy 默认）；进度/事件 sink；资源限制（maxBytes/minFreeBytes 初版）；结果增加 `contractVersion`/`taskId`/`errorCode`/`verification`（只增） | 全部执行路径 | **最大兼容风险**：`download(opts)` 返回值/行为是插件、CLI、现有测试的契约；`rankCandidates/judgeProbe/floorCandidates/cleanupAttemptArtifacts/bitsFallbackRoute` 导出纯函数被测试断言；no-clobber 与强制校验会改变用户可观察行为（需 D5）；旧 special 成功路径保持 | `test.mjs` + `test-e2e.mjs` 扩展（新增 special no-fallback、sha 缺失、并发同目标）+ `test-resume.mjs` |
| `lib/transport.js` | Phase 1/2 | 修 nodeFetch 续传：Content-Range 起始/总数、ETag/If-Range、资源身份传入；任务唯一临时文件路径（由 ctx 传入而非固定 `dest.part`，旧路径可配兼容）；校验按需/独立；统一 `proc` 取消与超时；Python 栈续传与清理；所有栈大小一致性校验（curl/wget/aria2/iwr/bits）；BITS 重定向处理（决策：受限/移出自动兜底）；代理凭据不进 argv；ip 绑定 hook | 所有传输栈 | 旧 fetchToFile/probe 签名与返回字段只增；旧 `.part` 兼容策略需确认；BITS/特殊栈行为变化需说明；测试现有 e2e 必须继续通过 | `test-transport-*.mjs`（本地 HTTP 矩阵）+ 现有 e2e |
| `lib/pyfetch.py` | Phase 2 | 续传（Range/If-Range/Content-Range）、失败清理 `.part`、总超时/取消、代理凭据不经 argv（如需）；保持 probe/fetch 协议字段兼容 | python 栈 | 旧协议 `request/result` 字段保留；需 Python 3 兼容 | `test-pystack.mjs` |
| `lib/special.js` | Phase 1/2 | 失败产物清理；进程树终止/取消；git 已有仓库 `fetch` 后语义明确；yt-dlp 输出文件名/`.part` 处理；能力移到适配器后可保留兼容包装（旧 `ytdlpDownload/gitClone` 导出保留或标记 deprecated） | 特殊路径 | 旧 `--special ytdlp|git` 行为必须延续；**失败不再回落通用 HTTP 是对缺陷的修复（返回值变化：失败而非假成功）** | `test-special*.mjs` |
| `lib/guard.js` | Phase 1 安全 | `validateTarget` 增加可注入 DNS 解析 + 完整 IPv4/IPv6 CIDR（含 fe80::/10 全段、NAT64/6to4 等）；`validateRedirect` 同步；导出签名与既有成功/失败用例兼容（公网域名需仍通过——测试用固定解析器）；新增 IP 绑定辅助 | 全部下载入口 | 旧测试 `validateTarget('https://github.com/...')` 不传解析器时需决定：默认在真实解析可用时解析（测试可能依赖无网络？现有测试未断网要求但需稳定）→ 设计可注入 resolver 并保留离线确定性测试；行为更严是安全意图 | `test.mjs` 保留旧例 + `test-security-url.mjs` |
| `lib/paths.js` / `lib/guard.js` `validateDest` | Phase 1 | 与安全打开/独占临时文件/no-clobber 协同；TOCTOU 缓解；权限根校验不变 | 权限/路径 | 旧 `../`、符号链接拒绝用例必须通过；行为更严 | 安全/路径测试 |
| `lib/permission.js` / `lib/config.js` | Phase 1 | 统一与插件的最终允许根计算（可由插件传完整快照，内核校验一致）；修 `pickWritableDir` 回退 tmpdir 到允许根内（或只读不落盘/允许根）；`tempDir` 不再固定系统 tmp（任务/探测临时文件放允许根或受控位置）；新增配置节（tasks/prediction/scheduler/limits/adapters），旧键保留默认；`shards` 标注 deprecated | 权限/配置/所有写路径 | 旧 `resolveConfig` 返回值/字段与测试断言必须保留；read-only 行为更严（status/probe 不再写 tmp）可能影响“只读也能 probe”的现有能力——需设计成内存/允许根下临时文件以保留能力；契约测试扩展 | `test.mjs` + `test-contract.mjs` 扩展 |
| `lib/detect.js` | Phase 1 | `runToFiles` 超时/取消改进程树终止（调用 `proc.js`）；清理 out/err 与子进程；检测仍缓存 60s（保持） | 环境探测/所有栈 | `detectAll` 输出字段保留；行为增强 | `test-proc-tree.mjs` / 现有测试 |
| `lib/baseline.js` | Phase 2 | 基准文件继续兼容读取；作为初始 routeStats 数据源导入；不改 baseline.<mode>.json 格式（或只增字段） | 调度/预测 | 旧文件与 CLI `--baseline` 输出字段保留 | 现有 + 新测试 |
| `lib/routes.js` | Phase 2 | 保留 `ROUTES/SPECIAL_ROUTES/classify/planRoutes/mirrorCandidates/routeUsable/BENCH_TARGETS` 导出与行为；新增来自适配器/来源的候选合并逻辑（smart 模式） | 调度/适配器 | 旧测试断言（13 路由/classify/镜像）必须继续通过；`hit` 中 `h.endsWith(s)` 的宽松匹配（如 evilgithub.com）建议顺手收紧但属行为变化需说明 | 现有 + 新测试 |
| `lib/progress.js` | Phase 1 | 进度 reporter 继续兼容 `DL_PROGRESS_FILE`；增加事件 sink/取消检查点可选；watcher 基于任务唯一临时文件 | 进度/面板 | 现有进度节流测试必须保持通过 | 现有 + 新测试 |
| `lib/index.js` | Phase 1/2 | 导出新增模块（prediction/scheduler/adapters/taskRunner 等）；保留旧导出 | 库 API | 只增导出不改旧签名 | 契约 |
| `lib/index.legacy.js` | 不修改（候选后续删除） | 未被引用的旧插件入口（引用不存在 `../cli.js`）；**本次不删**，建议先标 deprecated；删除需你批准（D7）并确认无外部引用 | — | 删除可能影响未知外部使用；零引用不等于零风险 | — |
| `test.mjs` / `test-e2e.mjs` | 各阶段 | 保留全部旧断言；新增特殊路径失败不回落、sha 缺失、并发同目标、恢复/取消、DNS/重定向 IP 校验、各传输栈（有工具时）与本地 fixture；CLI skip 条件明确；e2e 覆盖多栈/故障注入 | — | 不删除旧测试；更新仅针对被修复的缺陷用例（如 special 失败预期结果改变需新增而非削弱旧用例） | 自身 |
| `package.json` | Phase 1/2 | 版本递增（如 1.1.0 起）；`scripts.test` 加新测试；如采纳 SQLite/新语法再改 engines（D2/D6）；`files` 加入新 lib/adapter 文件（发布不遗漏）；deps 保持零依赖除非决策 | 发布 | 版本矩阵；旧 CLI 行为兼容 | CI/发布检查 |
| `README.zh-CN.md` / `README.md` / `CHANGELOG.md` | 每阶段 | 同步真实行为（修掉审计指出的 README 不一致：只读零写、断点续传、并发等）；记录新接口/配置/兼容矩阵/回滚；不把规划写成已实现 | 文档 | — | — |

---

## 3. 预计删除文件

**第一阶段（本次改造）预计不删除任何文件。** 删除必须有明确理由并经你批准（任务书要求）。候选（仅列出，未执行）：

| 候选文件/项 | 理由 | 风险/前置条件 | 建议 |
| --- | --- | --- | --- |
| 内核 `lib/index.legacy.js` | 未被引用；引用不存在的 `../cli.js`；旧插件入口（三工具）已由 `dsh/index.js` 替代 | grep 无引用，但外部使用者未知；删除可能破坏某个旧脚本 import | 先标 deprecated 并在 README/CHANGELOG 声明，跨一个版本后若确认无引用再删（D7） |
| 内核配置键 `shards` / `shardThresholdBytes`（仅键，不是文件） | 声明了但全仓库无实现 | 用户配置可能仍写着这些键；删除键会导致未知键/混淆 | 保留键并标注 deprecated；不删除；若未来实现分片再重用或迁移 |
| 两仓库未跟踪文件 `CON` | 来历不明、非本任务产物、未入库 | **不是我们创建的，不得擅自删除** | 报告给用户由其决定；本次不动 |
| 旧 `tasks.json` / `history.jsonl` / `baseline.*.json` | 旧数据格式，将被新存储替代 | 用户历史数据 | **不删除**，只读迁移/保留；新版本能读旧格式 |

---

## 4. 按阶段归类的文件清单（便于批准与回滚）

| 阶段 | 插件新增/修改 | 内核新增/修改 | 测试 | 删除 |
| --- | --- | --- | --- | --- |
| Phase 0 设计+测试地基 | docs/* 4 份（新建）、test-contract.mjs（缺核失败） | docs/*（同左）、test 基础设施 | 契约/本地 fixture | 无 |
| Phase 1 核心架构 | `dsh/task/store.js, state-machine.js, worker-bridge.js, service.js, policy.js, format.js, redact.js`；`dsh/index.js`；`package.json`、`cordis.patch.yml`、README/CHANGELOG；测试 6–8 个新文件 | `lib/prediction.js, taskRunner.js, worker.js, bin/dl-worker.js, taskStore-fs.js, stateMachine.js, proc.js`；`lib/router.js, transport.js, special.js, guard.js, paths.js, permission.js, config.js, detect.js, progress.js, index.js`；`bin/dl.js`；`package.json`、README/CHANGELOG；测试 6–8 个新文件 | 单测+本地集成+恢复/取消/同步转后台/安全回归 | 无 |
| Phase 2 性能 | `dsh/task/*（调度配置/结果字段扩展，若需要）`；`dsh/index.js`（配置/结果）；`test-contract.mjs` | `lib/sources.js, adapters/{index,http,git,ytdlp,github,huggingface,package-registry}.js, routeStats.js, scheduler.js, resume.js`；`lib/router.js, transport.js, pyfetch.py, special.js, baseline.js, routes.js, config.js, permission.js, guard.js`；`bin/dl.js`；`package.json`（files 字段） | 新增适配器/调度/续传/安全/IP 绑定测试；现有全量回归 | 无 |
| Phase 3 产品化 | `dsh/index.js`（status 参数/取消/结果工具/精简返回）；`client/client.js`；`test-client.mjs`；README | `bin/dl.js`（capabilities/contract）、`lib/router.js`（结果字段）、诊断/日志模块（新增 `lib/diagnostics.js` 可选） | 面板桩测试、结果精简快照、端到端 agent 流程 | 无 |
| Phase 4 生态 | 独立 MCP 适配层（新仓库/新目录，具体待定）；SDK/CLI 文档 | 更多适配器（Google Drive 等）；CLI/SDK 文档 | 跨 Agent 契约/平台矩阵 | 无（旧文件仍保留） |

> 注：Phase 2/3/4 的具体文件名可能随设计文档评审调整；调整时更新本表，不改变“先审计、后确认、小步提交、保留兼容层、不随意删除”的约束。

---

## 5. 改动申请的呈现方式（待你批准时）

进入实施前，我会按你确认的批次，逐项提交：
1. 该批次的文件清单（对照本表）+ 预期 diff 摘要；
2. 影响的旧接口/配置/数据格式及兼容处理；
3. 新增/更新的测试及运行命令；
4. 回滚点（提交哈希/标签）与回滚步骤；
5. 实施后汇报：完成项、修改文件、新接口、受影响旧接口、测试命令与结果、尚存问题、是否能进入下一阶段、如何回滚。

**当前状态：以上均为计划，尚未修改任何项目源代码；等待你的确认（AUDIT-REPORT 第 10 节的 D1–D8 与是否批准某一批次）。**
