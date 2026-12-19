# 验收数据诊断 · PM Acceptance Audit

交付会上，我们需要回答两个具体问题。每条需求有没有可执行的验收场景？标记为通过的用例，能否追溯到**本次交付版本**的一条执行记录？这个小工具读取一个 Excel 工作簿或三张 CSV，将遗漏、歧义和缺失依据列到具体文件、工作表、对象和行号。

本工具随 [PM-product-workflow](../../README.md) 维护。问题反馈与改动请提交到[主仓 Issues](https://github.com/TgStudio-PM/PM-product-workflow/issues)。

**打开工具**　[下载主仓源码 ZIP](https://github.com/TgStudio-PM/PM-product-workflow/archive/refs/heads/main.zip)，完整解压后双击 `tools/acceptance-audit/index.html`。下方命令均在 `tools/acceptance-audit/` 目录执行。需要单文件交付时，运行 `node tools/build-offline.cjs PM-Acceptance-Audit.html`。

![按版本列出缺用例、缺执行依据和无效关联的对象及行号](examples/workbench.png)

## 产品经理怎么用

1. 在本工具目录双击 `index.html`。页面可离线使用，无需账号。
2. 点击「体验示例」。虚构的样书借阅项目有 3 条需求、4 条用例。检查 v1.2 会得到 5 项待核对事项。C-03 在 v1.1 已经通过，到 v1.2 仍需执行。
3. 参照 [示例文件](examples/) 整理自己的三张表，保存为 UTF-8 CSV。按栏选择文件并输入本次版本，点击「检查文件」。
4. 通过「筛选问题」分配复验。在「逐条核对需求、用例与执行依据」内搜索编号，可以查看通过用例引用的具体依据及原表行号，也能看到旧版的执行版本。保存完整 Markdown 报告交接，修正源表后重新选择文件并检查。

| 文件 | 必需列 | 约定 |
| --- | --- | --- |
| requirements.csv | requirement_id, title | 每条需求一个唯一编号 |
| cases.csv | case_id, requirement_id, scenario | 每条用例关联一条需求 |
| runs.csv | case_id, version, result, evidence | 每版每用例一条最终结论，依据可填说明、记录编号或路径 |

列可重排，可添加自用列。编号区分大小写，去除首尾空白。支持双引号转义、带逗号或换行的字段。行号对应原 CSV 记录的起始行，包含表头。版本按完整字符串匹配。

已有中文表头时可直接使用「需求编号、需求标题」「用例编号、需求编号、验收场景」「用例编号、交付版本、执行结果、执行依据」。结果也支持通过、失败、阻塞、待执行。中英文表头可以混用，同一语义列须唯一。页面每页显示 50 条，导出保留完整结果。

原表使用其他列名时，在选好文件或工作表后展开「已有表格使用了其他列名」，读取原表列名，为每个必需字段选择它对应的列。可将列配置导出为 JSON，下次同格式直接导入。配置只含列名与列位置。重新排序或改名后，工具会提示重新核对，避免把两列错接。CSV 默认严格读取 UTF-8，也可读取带 BOM 的 UTF-16。Windows 旧式中文 CSV 可在编码栏选择 GB18030 / GBK。

**读数口径**　需求覆盖统计编号唯一、说明已填写且至少关联一条编号唯一并有场景的用例的需求。有依据的通过用例还要求关联的需求说明齐备、该版本只有一条执行结论、结果为 passed 且依据非空。分母为源表数据行数。工具检查记录的填写与关联，证据内容和业务验收由负责人核对。

**结果值**　passed（通过）、failed（失败）、blocked（阻塞）、pending（待执行）。缺版本会单列提醒，其他版本的执行记录只计数。同版重复结论需要负责人整理，系统不会替选。

**接收需求评审结果**　[需求条款变更评审](../spec-review/README.md)导出的 requirements.csv 可直接使用。可选列 version（交付版本）、source_status（需求状态）、source_line（条款原文行）保留来源。提供版本列时，空值或与目标版本不同均会提示。填写了状态时，已确认、Confirmed、Confirmed（已确认）或 Confirmed(已确认) 视为已确认，大小写均可。其他原始状态留给 PM 核对。版本不符或状态待核对的需求不计入「有依据的通过用例」，明细保留实际执行结果。

需求表含 `review_disposition`（评审处置）时，填写「已处理」或「接受变更」按原有验收条件检查。其余明确填写的处置显示为「本轮评审待处理」。执行通过的原始结论仍可查，待处理条目暂不计入有依据的通过。空白列沿用原有诊断口径。

## 接收路径复验的证据包

收到[原型路径复验](https://github.com/TgStudio-PM/pm-journey-check)生成的证据 ZIP 时，可解压后展开「核对原型复验证据包」，选择直接含 `report.json` 的目录，再检查三张表。工具对照目标版本的批次、用例、需求、路径版本和执行结论，并读取最终画面与步骤截图。新证据包逐图核对 SHA-256，旧包检查文件是否存在及 PNG 标识。缺图、错批或记录不一致定位到执行表行，对应条目不计入有依据的通过。会议记录等其他形式依据由验收人核对。

收到多批证据时，把每批保留在各自的解压目录，再选择它们的上一级目录。工具用执行表的批次号选择对应报告，重复的批次号会提示核对。未提供证据包的其他批次保留原结论并标为「其他批次待核对」，接手者可补齐后用同一张执行表重验。

CLI 可在原命令后加 `--evidence-dir "解压后的目录"`，收到多批时逐一指定。附件检查针对当前目标版本。文件摘要用于比对画面与同包记录，图中业务内容由验收人判断。

保存的验收快照会记下本次核对了哪些依据。两轮对照中，SHA-256 核对、仅查 PNG 文件标识和仅核对执行记录之间的变化会列在相应用例上。早期快照缺少这些信息时，查看全部记录可看到「快照未记录画面核验范围」。

## 命令行与复验

**两轮的需求或用例清单也变了**　第一次检查后点「保存本轮快照」。下次选择新表及目标版本，在「与上轮需求和用例清单对照」中打开这个 JSON。结果按稳定编号列出新增、移出、改属需求、场景变化、路径修订、执行状态和依据变化。上一轮通过但本轮没有执行记录的用例显示「未执行」。执行结果仍是通过，但本轮的需求版本、路径或证据不符合诊断条件时，用例会在变化列表中标注「本轮通过依据待核对」。早期快照若未记录依据状态，会在对应行注明。重复或空编号保留原表行号，交给负责人核对。可导出 Markdown 交接；快照 JSON 含需求和场景文字、执行依据及批次名。命令行用 `snapshot` 格式导出，再用 `--previous-snapshot` 读入。

```sh
node cli.js round-a v1 snapshot > round-a.json
node cli.js round-b v2 md --previous-snapshot round-a.json
```

**核对两版执行差异**　可选填「对照基线」，例如本版 v1.2、基线 v1.1。「两版执行对照」展示同号用例的原始结果、行号、依据和执行批次。没有路径版本的人工记录按编号比对。用例及执行表可提供 case_revision（路径版本），执行表还可提供 run_id（执行批次）。两版路径不同或执行与当前用例的路径版本不符时，工具会提示复验。可直接接收[原型路径复验](https://github.com/TgStudio-PM/pm-journey-check)导出的两个表。这项对照针对执行记录，历史版本的需求覆盖需要该版本的需求和用例快照。

**手里是 Excel 或 WPS 工作簿时**　打开网页，在输入方式中选「一个 Excel 工作簿」，选择本地 .xlsx。工具会在每个工作表的前 50 行查找所需表头，建议匹配的工作表及表头行。多个候选时可手动选择，三个角色各选不同工作表。数据从表头下一行读取，忽略空行，诊断行号使用 Excel 的原始行号。可以使用[带中文表头的示例工作簿](examples/sample-acceptance.xlsx)直接体验，检查版本为 v1.2。文本编号可完整保留前导零，数值单元格使用实际储存值。公式字段请用已经核对、保存的结果值。支持未加密的 .xlsx。

Node.js 20 或更新版本，零第三方依赖。在本工具目录执行：

```sh
node cli.js examples v1.2 md
node cli.js examples v1.2 json
node cli.js examples v1.2 md --compare-to v1.1
node cli.js my-csv v2 md --columns acceptance-columns.json --encoding gb18030
node --test
```

命令行接收 CSV 目录，与网页共用同一诊断函数。退出码 0 表示没有发现项，1 表示完成且有待核对项，2 表示输入或参数有误。示例预期返回 1。可把标准输出保存为版本评审附件。网页读取 Excel 的组件已随仓库提供，可离线打开，许可见[第三方组件说明](vendor/README.md)。

可配合 [PM-product-workflow 的业务路径验收](https://github.com/TgStudio-PM/PM-product-workflow) 使用。项目采用 [MIT 许可证](LICENSE)。

维护者可复跑离线浏览器检查。执行 `npm ci --prefix checks`，再运行 `node checks/node_modules/playwright-core/cli.js install chromium firefox`。分别用 `node checks/offline.cjs chromium` 和 `node checks/offline.cjs firefox` 从本地文件入口复验。日常使用工作台只需解压并打开 index.html。
