# Phase 0 交付文档（2026-12-24）

本目录是下载路由架构审计与 Phase 0 实施的完整交付文档，随插件测试仓库一起发布。

- 插件测试仓库：<https://github.com/Elgwia-dsh/dsh-download-router-test>
- 插件生产仓库：<https://github.com/Elgwia-dsh/dsh-download-router>
- 内核仓库：<https://github.com/Elgwia-dsh/download-router>（生产 `main` `70e4b85`，含 Phase 0 与前置安全修复）
- 插件生产仓库 `main` 已包含本交付文档与 Phase 0/前置安全修复交付记录（本目录随生产推送更新）

## 快速入口

- [Phase 0 设计冻结全集（7 份交付物合并文档）](<05_Phase0设计冻结/Phase0-设计冻结全集.md>)
- [Phase 0 实施报告](<06_Phase0实施报告/Phase0-实施报告.md>)
- [Phase 0 验收审查报告](<07_Phase0验收审查报告/Phase0-验收审查报告.md>)（实现偏差、状态边界、C01–C14 覆盖与文档冲突审查）
- [Phase 0 D1–D6 冲突修订记录](<08_Phase0修订记录/Phase0-D1-D6修订记录.md>)（舰长决定落地、代码/测试/文档同步与验证结果）
- [前置安全修复实施与测试报告](<09_前置安全修复/前置安全修复实施与测试报告.md>)（专项修复、独立回归测试、兼容性与回滚）
- [后续更新计划](<10_后续更新计划/后续更新计划.md>)（下次更新从 Phase 1 1.2 开始）
- [Phase 1 实施与测试报告](<11_Phase1实施/Phase1实施与测试报告.md>)（核心架构已实现；明确列出未收口的 1.6/1.7 项）
- [架构审计报告](<01_架构审计文档/AUDIT-REPORT.md>)
- [D1–D8 决策记录与 D5 四项策略技术设计](<02_决策与策略设计/D1-D8决策记录与D5四项策略技术设计.md>)
- [Phase 0 详细实施计划](<03_Phase0实施计划/Phase0-详细实施计划.md>)

## 完整目录

### 说明

- [说明.md](<说明.md>)

### 01 架构审计文档

- [AUDIT-REPORT.md](<01_架构审计文档/AUDIT-REPORT.md>)
- [IMPLEMENTATION-PLAN.md](<01_架构审计文档/IMPLEMENTATION-PLAN.md>)
- [FILE-CHANGE-MAP.md](<01_架构审计文档/FILE-CHANGE-MAP.md>)

### 02 决策与策略设计

- [D1-D8决策记录与D5四项策略技术设计.md](<02_决策与策略设计/D1-D8决策记录与D5四项策略技术设计.md>)

### 03 Phase 0 实施计划

- [Phase0-详细实施计划.md](<03_Phase0实施计划/Phase0-详细实施计划.md>)

### 04 Phase 0 设计文档修订

- [00_修订对照.md](<04_Phase0设计文档修订/00_修订对照.md>)
- [ARCHITECTURE.md](<04_Phase0设计文档修订/ARCHITECTURE.md>)
- [TASK-LIFECYCLE.md](<04_Phase0设计文档修订/TASK-LIFECYCLE.md>)
- [API-CONTRACT.md](<04_Phase0设计文档修订/API-CONTRACT.md>)
- [PREDICTION-ENGINE.md](<04_Phase0设计文档修订/PREDICTION-ENGINE.md>)

### 05 Phase 0 设计冻结

- [Phase0-设计冻结全集.md](<05_Phase0设计冻结/Phase0-设计冻结全集.md>)
- [01_Phase0设计冻结档案.md](<05_Phase0设计冻结/01_Phase0设计冻结档案.md>)
- [02_Policy模块接口冻结.md](<05_Phase0设计冻结/02_Policy模块接口冻结.md>)
- [03_TaskStore接口冻结.md](<05_Phase0设计冻结/03_TaskStore接口冻结.md>)
- [04_MemoryTaskStore测试契约.md](<05_Phase0设计冻结/04_MemoryTaskStore测试契约.md>)
- [05_测试类别与测试目标.md](<05_Phase0设计冻结/05_测试类别与测试目标.md>)
- [06_Phase0文件清单.md](<05_Phase0设计冻结/06_Phase0文件清单.md>)
- [00_冻结说明与规则对照.md](<05_Phase0设计冻结/00_冻结说明与规则对照.md>)

### 06 Phase 0 实施报告

- [Phase0-实施报告.md](<06_Phase0实施报告/Phase0-实施报告.md>)

### 07 Phase 0 验收审查报告

- [Phase0-验收审查报告.md](<07_Phase0验收审查报告/Phase0-验收审查报告.md>)

### 08 Phase 0 D1–D6 修订记录

- [Phase0-D1-D6修订记录.md](<08_Phase0修订记录/Phase0-D1-D6修订记录.md>)

### 09 前置安全修复

- [前置安全修复实施与测试报告.md](<09_前置安全修复/前置安全修复实施与测试报告.md>)

### 10 后续更新计划

- [后续更新计划.md](<10_后续更新计划/后续更新计划.md>)

### 11 Phase 1 实施

- [Phase1实施与测试报告.md](<11_Phase1实施/Phase1实施与测试报告.md>)

## 状态

- Phase 0 已冻结并完成 D1–D6 修订（内核 `8e10851`）；前置安全修复已完成并提交（内核 `70e4b85`，169 项内核测试 + 52 项插件测试通过），内核生产 `main` 已推送，插件生产 `main` 随本交付推送。Phase 1 核心架构已落地（内核 `f912ff9`/`8e28c72`/`287519c`/`4afdeb7`，插件 `7bc7336`/`48a8cea`；225 项内核 + 62 项插件测试通过），但任务专属暂存目录、发布后终态前崩溃补齐、资源限制、只读零系统临时写、真实样本预测等收口项未完成；详见 `11_Phase1实施/Phase1实施与测试报告.md`，不宣称 Phase 1 全量验收通过。
- 核心仓库中的 `docs/ARCHITECTURE.md`、`docs/TASK-LIFECYCLE.md`、`docs/API-CONTRACT.md`、`docs/PREDICTION-ENGINE.md` 与本目录 05 中的冻结设计文档对应。
