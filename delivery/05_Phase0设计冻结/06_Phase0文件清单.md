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
