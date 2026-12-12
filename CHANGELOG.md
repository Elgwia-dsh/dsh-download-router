# Changelog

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