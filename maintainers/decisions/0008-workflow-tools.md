# ADR 0008 · 条款评审和验收诊断的维护归属

2026-12-12，已确认。

## 背景

条款复审消费本轮需求版本并输出影响处置，验收诊断消费需求、用例和执行表并输出待核对项。两项操作直接对应现有迭代指南。需求调研人员和测试人员则可以在各自的工作中独立使用调研笔记与路径复验。

## 决定与理由

| 能力 | 源码、测试与问题归属 |
| --- | --- |
| 对照需求条款 | [本仓条款评审](../../tools/spec-review/README.md) |
| 检查版本验收依据 | [本仓验收诊断](../../tools/acceptance-audit/README.md) |
| 维护调查材料、核对引文 | [独立调研笔记](https://github.com/TgStudio-PM/pm-research-notebook) |
| 在浏览器复现业务操作 | [独立路径复验](https://github.com/TgStudio-PM/pm-journey-check) |

前两项在本仓评审变更并执行测试，使用者可按当轮需要打开工具。后两项由各自仓库管理问题与版本。四项之间以 Markdown、JSON 和 CSV 交接。

## 迁移与兼容

迁入基线为同一组织以 MIT 发布的[条款评审 v0.1.0](https://github.com/TgStudio-PM/pm-spec-review/releases/tag/v0.1.0)及[验收诊断 v0.1.0](https://github.com/TgStudio-PM/pm-acceptance-audit/releases/tag/v0.1.0)。两仓旧版供历史下载和复现。原格式、离线入口、测试和[工作簿读取组件的再分发声明](../../tools/acceptance-audit/vendor/README.md)随代码保留。

本决定补充 [ADR 0005](0005-workflow-only-product.md) 中的可选工具。原型开发、业务路径验收和负责人签收仍依照使用者项目的实际要求进行。
