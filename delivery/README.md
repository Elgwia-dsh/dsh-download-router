# Phase 0 交付文档（2026-12-24）

本目录是下载路由架构审计与 Phase 0 实施的完整交付文档，随插件测试仓库一起发布。

- 插件测试仓库：<https://github.com/Elgwia-dsh/dsh-download-router-test>
- 插件生产仓库：<https://github.com/Elgwia-dsh/dsh-download-router>
- 内核仓库：`E:\dsh-home\plugins\download-router`（本地 Phase 0 提交 `ede89dd`，生产 `origin` 尚未推送）

## 快速入口

- [Phase 0 设计冻结全集（7 份交付物合并文档）](<05_Phase0设计冻结/Phase0-设计冻结全集.md>)
- [Phase 0 实施报告](<06_Phase0实施报告/Phase0-实施报告.md>)
- [Phase 0 验收审查报告](<07_Phase0验收审查报告/Phase0-验收审查报告.md>)（实现偏差、状态边界、C01–C14 覆盖与文档冲突审查）
- [Phase 0 D1–D6 冲突修订记录](<08_Phase0修订记录/Phase0-D1-D6修订记录.md>)（舰长决定落地、代码/测试/文档同步与验证结果）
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

## 状态

- Phase 0 已完成并分别提交到内核与插件仓库；2026-12-24 验收审查发现的问题已按舰长 D1–D6 决定完成修订（见 08 修订记录，内核修订提交 `8e10851`），代码/测试/冻结文档已同步，**当前等待舰长最终确认，未进入前置修复或 Phase 1**。
- 核心仓库中的 `docs/ARCHITECTURE.md`、`docs/TASK-LIFECYCLE.md`、`docs/API-CONTRACT.md`、`docs/PREDICTION-ENGINE.md` 与本目录 05 中的冻结设计文档对应。
