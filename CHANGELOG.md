# Changelog

## [Unreleased] — Phase 1 核心架构（2026-12-24，进度）

### Added

- **持久任务链路**：插件 `download` 接入内核 `TaskService + 独立 Worker + FileTaskStore`，新增 `executionMode`（auto/sync/background）、`waitBudgetMs`（上限 840000ms，低于工具超时）、`checksum`（sha256/md5）、`verify`、`force`、`reverify`；旧参数与返回 `text/ok/path` 保持。
- **`download_cancel` 工具**：按会话取消任务，终止 Worker 进程树并清理尝试产物；终态任务不变。
- **`download_status` 扩展**：可选 `task_id`、`limit`、`offset`、`cursor`，只读查询本会话任务；原状态/路径表/近期任务信息保留。
- **可信 reverify**：`reverify:true` 在同一只读句柄上流式重算摘要并检查前后文件身份；不下载、不新建、不改写文件；不匹配/变化/身份不可得 fail closed。
- **凭据脱敏**：URL userinfo 与敏感查询参数在插件面板、旧历史 hydrate、探测展示、CLI 输出中脱敏；代理凭据改经环境变量/受限临时配置，不出现在 curl/wget/aria2c/yt-dlp/git/PowerShell argv。

### Verified

- 内核 `npm test`：225 passed, 0 failed；插件 `npm test`：62 passed, 0 failed。
- 这是阶段进度：任务专属暂存目录、发布后崩溃补齐、资源限制、只读零系统临时写、真实样本预测等仍未完成，详见交付报告 `11_Phase1实施/Phase1实施与测试报告.md`；不宣称 Phase 1 全量验收通过。

## [Unreleased] — 前置安全修复（2026-12-24）

### Changed

- **内核前置安全修复随本次交付入库**：内核仓库提交 `70e4b85`（基线 `8e10851`）完成 special 失败不回落、sha256 完整性判定、完整 CIDR/DNS/IP 绑定、续传资源身份校验、默认不覆盖 + 目标锁 + 安全发布、内层进程树终止；插件运行时代码 `dsh/index.js`、`client/client.js`、`market/index.json`、`package.json` 未改，依赖仍为 `multiroute-dl ^1.0.5`。
- **默认不覆盖既有目标**：插件 `download` 复用内核默认 no-clobber；目标存在返回 `DESTINATION_EXISTS`，不会探测或写入。显式覆盖目前只在内核 CLI/库提供（`--overwrite` / `overwrite:true`），插件工具暂不暴露覆盖参数。
- **公网路径收敛**：默认 `allowPrivateHosts:false` 下只使用能绑定已校验 IP 的路径（node 直连/代理、python 直连、curl 直连）；不可绑定栈/代理路径默认 fail-closed。需要本地/内网时显式设置 `security.allowPrivateHosts:true`。
- **文档与计划**：新增前置安全修复实施与测试报告、后续更新计划，纳入 `delivery/09_…`、`delivery/10_…`；后续更新按计划从 Phase 1 的 1.2 FileTaskStore + 状态机开始。

### Verified

- 内核 `npm test`：169 passed, 0 failed（含新增安全回归）；插件 `npm test`：35 + 5 + 12 = 52 passed, 0 failed。
- 正式推送按舰长指示执行；npm 版本号与 npm 发布未在本轮变更。

## [Unreleased] — Phase 0（2026-12-24）

### Changed

- **`test-contract.mjs` 找不到内核时明确失败（exit 1）**：不再打印 skip 后以 exit 0 静默通过；设置 `DL_KERNEL_INDEX` 或把 `download-router` 放在旁边即可运行。已有 12 项权限契约测试保持不变。
- Phase 0 仅调整测试契约的失败语义并补充记录；插件运行时代码（`dsh/index.js`、`client/client.js`）、`market/index.json`、`package.json` 均未修改。
## [1.2.2] — 2026-12-24

补齐 dsh-plugin 社区插件市场收录所需的 README 声明与安装命令。

### Changed

- **README（中英文）加入收录声明**：写明本项目授权 [DSH Plugin](https://dsh-plugin.org/)
  收录本仓库并在该站展示插件信息，链接指向 https://dsh-plugin.org/。
- **默认安装方式改为 DSH 插件 CLI**：`dsh plugin --profile web add dsh-multiroute-dl`；
  桌面版把 profile 换成 `desktop`。原 `npm i -g` 不再作为 DSH 安装方式展示。
- 运行时代码、依赖 `multiroute-dl ^1.0.5` 与 `engines.dsh ^0.4.0-alpha.1` 均保持不变；
  1.2.2 用于把更新后的 README 同步到 npm。

### Verified

- 仓库公开、已有 GitHub topic `dsh-plugin`；根目录 `package.json` 声明包名与版本，
  `dsh/index.js` 导出 `apply(ctx)`。
- `npm test` 全通过：35 + 5 + 12；`npm pack --dry-run` 8 files。

## [1.2.1] — 2026-12-24

适配 DSH 0.4.0-alpha.1；运行时代码无需改动，更新版本声明与发布资料。

### Changed

- **`engines.dsh` 提升到 `^0.4.0-alpha.1`**：旧声明 `^0.3.0-rc.1` 按 SemVer
  不接 0.4.x 预发布，会被宿主标成 `incompatible-version`。包与市场索引统一到新范围。
- 依赖保持 `multiroute-dl ^1.0.5`，Node 要求保持 `>=18`。

### Verified

- 按安装包 `docs/upgrade-guide/README.md` 核对 `v0.4.0-alpha.1` 全部 11 项升级指南：
  本插件只使用 `tools.register`、`webServer.register`、`sandboxPolicy.resolve`
  与客户端 `slots` / `locale`，未命中改名或移除；`inject` 也未使用关联服务的旧点号键名。
- DSH 0.4.0-alpha.1 实测：插件行 active；四个工具均已注册；`download_status` 正常回报内核 1.0.5；
  客户端 `conversation.session.header.actions`（order 110）与 `shell.overlay`（order 21）均为 active。
- `npm test` 全通过：35 + 5 + 12。

## [1.2.0] — 2026-12-23

### Added

- **`download_probe` 工具**：只探测不下载，排障 / 选镜像 / 验证网络时用。调用内核
  `--probe <url>`，返回每条路径 × 镜像候选的可用性、速度、与基准的比值；支持
  `refresh`（可写会话先重测基准，只读会话不写基准）。插件现在注册四个工具。
- **任务历史持久化**：任务表最近 30 条写到当前会话数据目录的 `tasks.json`（原子写入，
  失败不影响下载），插件启动时按「配置数据目录 → DSH_HOME → 工作区 → cwd」依次找回来；
  上次遗留的 `running` 任务在重载后标记为失败（「宿主重启或插件重载，任务已中断」），
  面板重启后仍能看到最近的下载记录。
- `summaryText` 显示 BITS 兜底说明（`lastResort` + `note`）。

### Changed

- 依赖 `multiroute-dl` 提升到 `^1.0.5`（进度写盘节流、重定向逐跳校验、`.part` 清理、BITS 兜底）。
- 新增契约测试 `test-contract.mjs`（12 项）：同一份 policy+config 同时喂给插件
  `buildRuntime` 与内核 `resolveConfig`，断言 allowedDestRoots / destDir / dataDir /
  权限模式完全一致，防止两端权限逻辑漂移。`npm test` 现在包含三套测试。
- 自检 34 项（新增任务历史 hydrate / 文件读写 / 候选路径 / 四工具注册 / 探测结果排版）。

## [1.1.2] — 2026-12-23

### Fixed

- **数据目录与最终允许根一致**：`buildRuntime` 先把白名单收窄/完整权限白名单算完，
  再校验 `dataDir` 是否落在最终允许根内；不在就搬到工作区（工作区不在允许根内时用
  第一个允许根）下的 `.dsh-download-router`。以前只对照宿主可写根，白名单收窄到子目录
  时插件把临时交接文件写在外面、内核却把数据目录搬到里面，两边不一致。
- **CLI 超时结束整棵进程树**：Windows 上 `child.kill()` 只结束 CLI 自身，正在跑的
  curl / wget / python 会变成孤儿进程继续占用链接与带宽；超时改用 `taskkill /T /F`
  结束整个进程树（失败再退回 `child.kill()`）。
- **spawn 同步异常不再抛出**：`runCli` 里 `spawn` 抛错时转为 `{ ok:false, error }` 结果并清理临时文件。

### Added

- `download_status` 首行显示内核版本（`download-router <version>`），排障时一眼对账。
- 依赖 `multiroute-dl` 提升到 `^1.0.4`（小文件判定、兜底 sha256 校验、`--no-mirrors` 等修复）。
- 自检新增 2 项：白名单收窄时 `dataDir` 搬进允许根（受限会话与完整权限两种）。

## [1.1.1] — 2026-12-17

### Fixed

- **下载面板位置跟随触发按钮**：无论全屏还是窗口模式，面板都贴在会话头部
  「下载面板」按钮正下方（左边缘与按钮对齐，自动限制在窗口范围内）；
  拖动后仍以手动位置为准，`⟲` 复位回到按钮下方。
- 依赖 `multiroute-dl` 提升到 `^1.0.3`，保证安装后具备 `DL_PROGRESS_FILE` 实时进度上报。

## [1.1.0] — 2026-12-16

### Added

- **可视化下载面板**：会话头部「ComfyUI 面板」按钮右侧新增「下载面板」触发按钮（order 110），
  点击打开浮动面板，显示当前/最近下载任务的下载地址、落盘路径、速度、进度（字节数、
  百分比、阶段、路径/镜像、平均速度、失败原因与降级提示）。新任务出现时自动弹出。
- **宿主任务表与同源接口** `GET /api/download-router/tasks`：`download` 工具执行期间维护内存任务表，
  通过内核写入的进度快照（`DL_PROGRESS_FILE`）实时更新，结束后保留最近任务供面板查看。
- 插件新增客户端半边 `client/client.js`（`dsh.client` 声明 + `./client` 导出）与离线自检 `test-client.mjs`。
- 内核 `download-router` 1.0.3：可选进度上报 `lib/progress.js`（`DL_PROGRESS_FILE`），包含阶段、字节、
  总大小、速度与文件大小监视；未设置环境变量时零行为变化。

### Notes

- 客户端半边需要重启一次 DSH 宿主才能加载（宿主的 client-modules 对非客户端包有启动期负面缓存）。

## [1.0.5] — 2026-12-15

### Fixed

- **过时的 `security.allowedDestRoots` 不再锁死当前工作区**：`workspace-write` 下，白名单与当前
  工作区完全不重叠（或全部落在宿主可写根之外）时，工作区根仍然保留；命中的宿主可写根仍按白名单收窄。
  白名单指向工作区内子目录时照常收窄。
- **`destDir` 按最终允许根校验**：不在允许根内时退回允许根（工作区可写时 `<工作区>/downloads`，
  否则第一个允许根），不再出现「落盘目录看着能用、下载时才被 guard 拒」。
- **诊断信息**：`download_status` 多一行「落盘白名单」，检测到过期白名单或不可用 `destDir` 时输出
  ⚠ 提示；`download` 的结果也附带同样的提示。

### Changed

- 工具描述把联网装包（pip / npm）纳入流程：先 `download_status`，再用 `download` 把 wheel /
  安装包 / 仓库下到工作区，最后离线安装（`pip install --no-index --find-links <目录>`），
  不要在 `ops_bash` 里直接联网 `pip install` / `npm install`。

## [1.0.4] — 2026-12-14

适配 DSH 0.3.0-rc.1。代码没改，只补了版本声明。

### Added

- **`engines.dsh` 声明补上**：`^0.3.0-rc.1`。此前本包没有这项声明，所以宿主换版本时它照旧加载，
  但市场索引里的 `engines.dsh` 还停在 `>=0.2.1-rc.5 <0.3.0-0` —— 在 DSH 0.3.0-rc.1 上装市场版会被标成不兼容。
  现在包与市场索引两边一致。

### Verified

- 0.3.0-rc.1 实测：插件行 active，`download` / `download_status` / `download_baseline` 三个工具都在，
  `download_status` 正常回报后端与基准；`npm test` 通过。

## [1.0.3] — 2026-12-12

修复另一台机器部署时踩到的两个坑。

### Fixed

- **包内置 patch 的 `name` 写成了仓库名**：`cordis.patch.yml` 里是 `dsh-download-router`，
  而 npm 包名是 `dsh-multiroute-dl`。后者才是 profile `node_modules` 里的目录名，
  于是加载时报 `ERR_MODULE_NOT_FOUND` / `bundle application: failed`。现在写包名。
  （1.0.2 及以前装完是坏的；profile 层用同 id 条目也改不了 `name`，只能改包内文件。）
- **默认落盘目录**：`destDir` 留空、或配了一个天花板外的路径（宿主 cwd 在 profile 目录时很常见），
  第一次下载直接被拒。现在受限会话里自动落到 `<工作区>/downloads`，只有完整权限才沿用配置。
- **环境变量兜底不再拿宿主 cwd 顶替工作区根**：没有 `DSH_WORKSPACE_ROOT` 时按只读处理，
  不会因为 cwd 恰好可写就把文件下到 profile 目录里。

### Changed

- 拒绝原因更具体：区分「只读」「只写工作区但没给根」「权限未知」三种。
- `download_status` 多一行「落盘目录」。

## [1.0.2] — 2026-12-12

权限以宿主为上限，参数不能提权，只读会话拒绝写入。

### Added

- 从宿主的 `sandboxPolicy` 服务取**当前会话**策略（`resolve({ session })`，每次调用现取）；
  取不到再退回 `DSH_PERMISSION_MODE`，两样都没有按只读处理。服务走 `ctx.get`，
  组合里没有它时插件照常加载。
- `buildRuntime(policy, config)`：纯函数，由「宿主策略 + 插件配置」算出这次调用能不能写、写到哪。
- 只读会话在进 CLI 之前就拒绝：下载与测速都不 spawn，不建临时文件、不落盘。
- `download_status` 在只读会话也能用：配置走 `DL_CONFIG_JSON`、结果走 stdout，不再需要临时文件。
- 状态输出首两行说明权限与数据目录。

### Changed

- 工具参数 `mode` 与 CLI `--mode` 只能更严：请求 `full` 在受限会话里自动降成 `sandbox`。
- 数据目录必须落在可写根内，否则搬到工作区下的 `.dsh-download-router`。
- 配置里的 `security.allowedDestRoots` 只在权限天花板内生效，天花板外的根直接丢弃。
- 权限通过 `DL_HOST_MODE` / `DL_HOST_ROOTS` 传给内核的进程环境；配置文件里的 `permission`
  内核一律忽略。

### Fixed

- 会话在运行中被切到只读时，插件不再按启动时的 `DSH_PERMISSION_MODE` 继续写（那是过期的）。

## [1.0.1] — 2026-12-11

### Added

- 跟随 DSH 会话权限：受限会话只写工作区，受限时传给内核 `mode=sandbox`。

## [1.0.0] — 2026-11-30

首个版本：把内核拆到独立的 `download-router` 包，本包只保留 DSH 适配层。

### Added

- 三个工具：`download` / `download_status` / `download_baseline`。
- CLI 定位三级回退：`DL_ROUTER_CLI` → `node_modules/download-router` → 并列目录 `../download-router`。
- 配置翻译：profile patch 的 config 会写成临时 JSON 传给 CLI，不污染通用版配置。

### Changed

- 内核不再内嵌；`bin/` 与 `lib/` 已移入通用版仓库。
- 工具结果仍走临时文件交接（兼容低权限沙箱的管道限制）。

### Fixed

- 旧入口 `lib/index.js` 不再作为主入口；`main` 指向 `dsh/index.js`。
  （保留一个转出 shim 以兼容已缓存的旧 manifest，发布包里不包含它。）
