---
name: quark-scenario-archive
description: 整理本地或夸克网盘文件。顶层按材料类型拆开（照片与视频/录音/文档/软件与资源包），第一轮按两级场景初分，第二轮审批移入待确认区，第三轮按三级场景确认归档；照片和录音直达第三轮。内置本地 SQLite 去重与提案脚本，完成后输出思维导图。
---

# 文件整理与确认

按 [归档规则](references/archive-rules.md) 组织用户指定的材料。涉及夸克网盘操作时，读 [官方 CLI 接入](references/quark-cli.md)。

**省钱与防错原则**：盘点去重、SHA-256 校验、材料分流、编号递增、重名与长度检查、生成官方 `proposal-v4.json` 和生成思维导图**全部由本地脚本 `scripts/archive-engine.mjs` 确定性完成（0 Token）**；大模型只负责读取压缩后的分组摘要并判断领域、场景和事项。

## 第一轮 · 初级整理

> 在没有我的允许与批准下不允许删除电脑本地与云盘任意文件！

1. 本地新文件上传前，先执行 `node scripts/archive-engine.mjs hash-check --files <路径>` 查重（命中 SQLite 台账即复用，不重传）。
2. 网盘盘点优先跳过受保护目录（`我的备份`、`隐私空间`、`隐藏空间`、`第三轮 最终整理`、`第一轮 初级整理`），把官方 CLI 查询得到的 JSONL 交给 `node scripts/archive-engine.mjs ingest-browse --input ...`。
3. 读取脚本输出的精简分组 `to_classify.json`，为普通文件（视频、文档、普通图片/截图/扫描件、软件与资源包）标出 `一级领域 / 二级场景`、重要性与归类把握，写入台账（`apply-classification`）。
4. 在夸克网盘根目录使用 `第一轮 初级整理 / 材料分支 / 领域 / 场景`。轮次入口不计入场景层级。场景下直接放原名文件。普通文件夹展开后按内容编排。成套目录保留原处，单列待确认；已有压缩包可作为单文件归入场景。**生活照片和录音直达第三轮**。

## 第二轮 · 待确认

> 在没有我的允许与批准下不允许删除电脑本地与云盘任意文件！

1. 运行 `node scripts/archive-engine.mjs build-proposal --round R2` 生成按「材料分支 / 领域 / 场景」分组的审批清单与 `proposal-R2.json`。
2. 向用户展示分组数量、当前路径、拟移入位置、存疑项与预计腾空文件夹提示。
3. **只将用户审批通过的文件**，通过官方 `file-organize check` 与 `apply` 移入 `第一轮 初级整理 / 材料分支 / 待确认 / 领域 / 场景`。场景目录直接存放文件，成套目录继续单列待确认。
4. 移动完成后对目标目录做局部 `browse` 并运行 `sync-fids` 和 `mark-applied --round R2`，刷新云端最新 FID。

## 第三轮 · 最终整理

> 在没有我的允许与批准下不允许删除电脑本地与云盘任意文件！

1. 汇总已入第二轮的普通文件与直达本轮的照片、录音，补全三级 `事项日期 事项名` 与材料角色后写入 `apply-classification`。
2. 运行 `node scripts/archive-engine.mjs build-proposal --round R3` 生成正式预览与 `proposal-R3.json`（文档用 `-vNN` 版本，照片/录音用 `-NN` 序号；整套软件/游戏包保留内部结构不改名）。
3. 用户独立确认后，通过官方 `file-organize check` 与 `apply` 移入 `第三轮 最终整理 / 材料分支 / 领域 / 场景 / 事项`。
4. 运行 `mark-applied --round R3` 与 `render-mindmap`，输出最终思维导图（Mermaid 与可折叠 HTML）及可手动清理的空文件夹提示清单。
