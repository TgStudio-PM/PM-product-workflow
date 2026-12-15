# 产品工作流入口

本产品面向政务与复杂 B 端产品经理，支持与 Coding Agent、开发者协作进行桌面 Web 原型开发和持续迭代。已有原型优先；也可从明确需求建立首版原型。方法不要求特定框架、设计系统或工具。

## 从本轮需求开始

阅读[原型需求迭代与接续指南](PROTOTYPE_ITERATION.md)，把本轮目标、需求来源和可访问的项目路径提供给 Agent。沿用项目现有入口、技术栈、设计约束和组件，先查影响，再实现本轮原型改动并按业务路径验收。

如从需求开始建立初版原型，先确认目标用户、角色与流程、设计约束及技术栈。对缺失的关键规则、字段、接口和运行条件提出待确认项，不在此工作流中承诺开箱可运行的应用脚手架。需要面向前端、后端或 QA 整理开发需求时，可按需使用 [`gov-requirements-doc-writer`](../../.agents/skills/gov-requirements-doc-writer/SKILL.md)；它只写作、更新或评审文档，不代替原型开发或业务验收。

## 本轮准备哪些输入

1. **要改什么**：本轮目标、范围、期望结果和禁止事项。
2. **从哪里接手**：项目已有入口、当前版本、本轮相关页面和事实记录路径；保留未提交工作。
3. **依据是什么**：需求来源或确认责任人、已有设计约束，以及还需确认的缺口。

未知信息标为待确认。将这些输入填入[主指南的提示词](PROTOTYPE_ITERATION.md#coding-agent-提示词)，即可围绕明确部分开始工作；不以安装 Skills 或创建整套模板为前提。具体阶段和业务验收按主指南执行。

确定性改动需要交给开发者或执行型 Coding Agent 时，可按需使用[可选执行任务包模板](../../templates/optional/AGENT_TASK.md)锁定输入、文件边界和验收；它不替代需求决策与产品验收，也不是必填流程。

可选地复制[项目入口模板](../../templates/project/AGENTS_TEMPLATE.md)，只补足真实路径指针；已有入口不要覆盖。项目和模块模板按需选择，不要求为每次迭代新建全部文档。

## 工作流资源

- 调研阶段可用[需求调研笔记](https://github.com/TgStudio-PM/pm-research-notebook)将访谈原文和反例交给评审人。开发交回后，可用[原型路径复验](https://github.com/TgStudio-PM/pm-journey-check)在候选版复跑同一业务路径，留存截图和执行记录。两项工具独立维护。
- 验收页面登记、实时导出和历史留档时，可用独立项目 [Lotshift 产线质检交班台](https://github.com/TgStudio-PM/lotshift-quality)的虚构工位演练。两轮复检后先留档再结单，接班人仍可核对交接时的件数与状态。解压[交班留档复验示例](https://github.com/TgStudio-PM/lotshift-quality/releases/download/v0.5.0/Lotshift-Archived-Handoff-Example.zip)，打开 `report.html` 可查看实际下载核对的步骤。
- 需求复审时，用[条款变更评审](../../tools/spec-review/README.md)对照两版规则。交付时，用[验收数据诊断](../../tools/acceptance-audit/README.md)读取本轮 Excel 或 CSV 并定位缺项。两个工具均可单独打开。

- 根据本轮是否需要事实同步、界面评审/调整、会话接续、开发文档或交付，按 [Skills 使用说明](USING_SKILLS.md)选用对应工具；不要求逐一调用。
- 可选协作角色：[Tg Studio 执行型 Agent](../../templates/optional/EXECUTOR_ROLE.md)，与既有任务包配合使用。
- 项目/模块事实模板：`templates/project/`、`templates/module/`。
- 可选政务与复杂 B 端预设：[gov-enterprise-cn](../../profiles/gov-enterprise-cn/PROFILE.md)。
- 需要向接收方交付时，按[打包说明](PACKAGING.md)复制并定制交付配置模板。

需求确认、原型观察和已核对实现分别记录。不得从代码推断已确认需求；未知业务或技术契约保持待确认。

## 验收与接续

产品负责人检查本轮业务路径、状态和边界。代码检查、构建、包审计、浏览器操作分别记录；仅在目标交付要求离线使用时，才需在接收方目标环境检查 `file://` 入口和核心路径，并独立验包。根据接收方选择必要交付，不要求每轮都生成包。

主任务是原型需求开发/迭代、业务验收、事实同步和可用接续。AI 静态阅读或机器检查不能代替实际业务验收。
