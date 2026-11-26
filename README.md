# 夸克网盘场景归档 Skill

按材料类型、领域、场景和事项整理本地与夸克网盘文件。支持分轮审批、本地 SQLite 归档台账、SHA-256 查重和正式归档目录思维导图。

## 整理流程

1. 第一轮从网盘根目录的「第一轮 初级整理」入口开始，按材料、领域、场景初分。场景文件夹直接存放文件，成套目录单列待确认。
2. 第二轮展示移入「待确认」区的清单，经用户审批后移动。
3. 第三轮按材料、领域、场景、事项提交正式归档方案。生活照片和录音直接进入本轮待确认清单。正式移动完成后，根据核实的目录结果生成思维导图。

删除本地或云端文件须获得用户明确批准。已有网盘文件的批量移动使用夸克官方 CLI 的预览、确认和撤回流程。

## 安装和使用

需要 Node.js 22 或更新版本运行本地脚本。把仓库中的 `SKILL.md`、`references/` 和 `scripts/` 放入 Codex 的 `~/.codex/skills/quark-scenario-archive/`，或放入所使用客户端的相应 Skill 目录。在 Codex 中输入 `$quark-scenario-archive` 并说明要整理的文件范围。

操作网盘时请单独安装并授权 [夸克网盘官方 Skill 与 CLI](https://github.com/quark-clouddrive/quarkclouddrive_offical)。本项目提供归档规则和本地引擎。

- [Skill 入口](SKILL.md)
- [目录结构、命名和去重规则](references/archive-rules.md)
- [夸克官方 CLI 接入](references/quark-cli.md)
- [本地归档引擎](scripts/archive-engine.mjs)
