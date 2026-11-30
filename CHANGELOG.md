# Changelog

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