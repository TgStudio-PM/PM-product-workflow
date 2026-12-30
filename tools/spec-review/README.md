# 需求条款变更评审 · PM Spec Review

复审时，我们需要知道上一次评审通过的哪条规则被改了，改动是否影响角色入口、草稿恢复、状态流转或导出，以及谁来跟进。这个离线工具对照两份 Markdown，保留变更前后原文、行号和 PM 的处置决定。

本工具随 [PM-product-workflow](../../README.md) 维护。问题反馈与改动请提交到[主仓 Issues](https://github.com/TgStudio-PM/PM-product-workflow/issues)。

**打开工具**　[下载主仓源码 ZIP](https://github.com/TgStudio-PM/PM-product-workflow/archive/refs/heads/main.zip)，完整解压后双击 `tools/spec-review/index.html`。下方命令均在 `tools/spec-review/` 目录执行。需要单文件交付时，运行 `node tools/build-offline.cjs PM-Spec-Review.html`。

![逐条并列显示旧稿及本版的变更行，并记录负责人处置](examples/workbench.png)

## 用一轮评审试用

1. 在本工具目录双击 `index.html`，点击「体验印样评审示例」。
2. 示例中有三条差异。P-11 从备注选填改为说明必填，并保留历史草稿保存能力。P-13 移除纸质签收，P-14 新增导出清单。
3. 选择 P-11，在影响核对区查看提示。选择「需修改」，填入负责角色以及「补充旧草稿继续保存的验收用例」，保存本条处置。
4. 可以按处置状态筛选待办。「导出 Markdown」保留所有差异和处置。「保存评审 JSON」同时保存两份完整输入、规则和评审进度。下次打开后点「继续已有评审」载入。
5. 开始自己的评审时，展开「版本与输入文件」，读取两份 UTF-8 Markdown，也可粘贴正文。填写不同的版本名称，再点击「开始对照」。未保存的处置仅在本页留存。

## 条款如何匹配

建议跨轮维护的条款使用稳定编号，例如 `## [P-11] 提交校对`。编号支持字母、数字、下划线、点和短横线，首位为字母或数字。相同编号可以匹配改名或移到新章节的条款。无编号时使用完整标题路径，普通标题改名会列为「移除」和「新增」。遇到重复编号或同一路径重名，页面给出原文行号，请先补上唯一编号。

支持一至六级 ATX 标题、标题前的正文、普通段落及反引号或波浪号围栏。未使用 ATX 标题的文本整体对照。工具保留正文内换行，忽略 CRLF/LF 差异及条款末尾空行。同层条款单纯调序且内容未变时不会列为内容差异。每次开始对照使用新版本快照，继续处置旧版请导入该轮 JSON。

独立的 Markdown 注释只随原始输入保留。注释中的标题、规则表和注释文字变化都不进入本轮差异或需求 CSV。旧评审 JSON 已记录的注释草稿处置继续保存在原评审记录中。

## 如何使用影响提示

已有需求随 Git 管理时，可直接对照两个本地提交中的文件，输出供页面「继续已有评审」导入的 JSON。命令会记录两侧的完整提交号和仓库内相对路径，使用者当前工作树保持原状。将 `../my-project` 和文档路径换成实际项目即可。

```sh
node cli.js git ../my-project HEAD~1 HEAD docs/BUSINESS_RULES.md --format bundle --out review.json
node cli.js files examples/baseline.md examples/current.md --checks examples/checks.json --out review.md
node cli.js report review.json --format csv --out requirements.csv
```

文件改名时可加 `--before-path 旧路径`。支持本地已有的分支、标签或提交号，输入使用 UTF-8。默认新建输出文件，需替换时显式添加 `--replace`。完整参数见 `node cli.js --help`。

### 用公开工作流中的一次真实改动试跑

使用包含历史提交的主仓 Git 克隆，在本工具目录执行下方命令，对照两个固定提交里的「前后端说法不同，哪些结果可以签收？」一节。第一次核对的是新加入的共同复现条件，第二次核对整条路径签收条件是否保留。

```sh
node cli.js git ../.. 5d3714068bae95a42390198f4d49516758c4e2a7 5c9a991dba262d1660a531ab4639838299028353 docs/product/PROTOTYPE_ITERATION.md --checks examples/workflow-review-checks.json --out workflow-review.md
```

报告应有一处章节修改。第一项在基线找不到指定措辞，在候选版本命中；第二项在两版均命中。可以沿报告中的原文行回到公开提交，核对两个变化的业务含义。

复审会上已有明确决定时，展开「核对已有决定的原文表述」，选择目标条款、要保留或排除的原文片段，再写明决定依据。工具在指定条款中逐行查找，分别列出两版命中的原文行。目标条款不存在、标题路径重名、表述未找到都单独提示。文字命中只说明文本条件成立，仍需评审人核对适用范围。清单可单独导入导出，完整评审 JSON 也会保留。打开印样示例后可导入[示例核对清单](examples/checks.json)。

**沿用现有工作流模板**　含「编号」和「规则」列的 Markdown 表格会逐行对照，兼容 PM-product-workflow 的 `BUSINESS_RULES.md`。同号规则的状态、范围、依据变化均可单独定位，调换行序或列序不会产生规则差异。结果显示该行及对应表头。重复编号将提示修正。

核对既有决定时，默认检查「条款正文或规则列」。若旧要求只出现在独立注释、围栏内的示例或规则表的依据列，工作台列出它的原文行并标明「范围外」。父标题下有按编号单列的规则时，选择具体规则即可检查其正文。若本轮要核对的恰好是示例或依据，可选择「完整条款」。导入未指定范围的旧清单时，沿用它原来的完整条款范围。

**交给验收同事**　「导出本版需求 CSV」收集当前版所有带编号的标题和规则行，包括未改动条款。输出 UTF-8 BOM 的 requirements.csv，含编号、标题、原文行、版本及表中已有的规则状态。普通无编号标题不参与此导出。可将该表交给[验收数据诊断](../acceptance-audit/README.md)，与实际用例、实际执行记录对照。

评审名称与接收方的实际版本不同时，在「CSV 交付版本」填验收方使用的版本，例如 `release-2`。留空时沿用本版名称。这个输入只作用于本次 CSV 导出，保存的评审 JSON 仍保留原本的版本名和提交来源。

本版有新增、修改的带编号条款时，CSV 会附上 `review_disposition`（本轮处置）与 `review_change`（评审变更）。未记录处置的变更按「待核对」交接，没有变化的条款在这两列留空。原文来源状态继续保留，负责人和备注留在评审记录。标题只有编号时，取首行正文作需求说明。注释和围栏示例不作正文。验收诊断会提醒继续处理「待核对」和「需修改」。

编号条款从候选移除后，其处置保留在本轮 Markdown 或评审 JSON。导出 CSV 时，若有未处理的移除项，网页和 CLI 会提示一并交接评审文件。CSV 仍只记录本版需求，验收结果查不到已移除条款时，回到同轮评审核对处置。CLI 提示写入标准错误，CSV 正文可直接重定向。

替换 Markdown 或编辑版本名称后，先完成对照或续审，再导出本轮 CSV。需要保留上一轮时，先保存该轮评审 JSON。

同一基线收到新候选时，打开上轮评审 JSON，保留基线原文，替换本版 Markdown 并填写不同的候选名称，点击「沿原基线续审」。仍有差异的编号条款会显示前轮负责人、处置和依据，既有决定核对清单随评审保留。本轮处置从「待核对」开始，由评审人确认后填写；导出的 Markdown 和评审 JSON 区分两轮记录。基线已更新时使用「开始对照」，需要追溯已退出差异范围的旧条款时查上一轮 JSON。

```sh
node cli.js report review.json --format csv --delivery-version release-2 --out requirements.csv
```

关键词同时检查差异条款的新旧标题和正文，因此能提示已移除的行为。展开「查看命中行」，可看到基线和本版的原文与行号。改动行上的核对词与仅出现在未改上下文中的词会分别列出，Markdown 交接稿也保留这些位置。命中只生成核对问题，实际影响由 PM 判断。可在「自定义核对问题」填写规则数组：

```json
[
  {
    "area": "存量草稿",
    "keywords": ["草稿", "旧记录"],
    "question": "历史草稿能否继续保存，在哪一步执行校验？"
  }
]
```

无需服务器、账号或第三方依赖。Node.js 20+ 下运行 `node --test` 复验解析、条款匹配、规则和导出。示例材料位于 [examples](examples/)。可配合 [PM-product-workflow 的影响分析](https://github.com/TgStudio-PM/PM-product-workflow) 使用。项目采用 [MIT 许可证](LICENSE)。

维护者可复跑离线浏览器检查。执行 `npm ci --prefix checks`，再运行 `node checks/node_modules/playwright-core/cli.js install chromium firefox`。分别用 `node checks/offline.cjs chromium` 和 `node checks/offline.cjs firefox` 从本地文件入口复验。日常使用工作台只需解压并打开 index.html。
