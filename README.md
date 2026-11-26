# 夸克网盘场景归档 Skill

> 用 Codex 整理本地和夸克网盘文件，按场景分组、逐轮审批，再生成正式归档目录的思维导图。

[快速安装](#快速安装) · [归档流程](#归档流程) · [使用示例](#使用示例) · [Skill 源文件](SKILL.md)

支持照片与视频、录音、文档、软件与资源包。用 SQLite 在本地记录来源、校验值和云端文件 ID。已有网盘文件的移动和改名通过夸克官方 CLI 执行。

## 目录

- [快速安装](#快速安装)
- [归档流程](#归档流程)
- [使用示例](#使用示例)
- [数据与安全](#数据与安全)
- [仓库文件](#仓库文件)
- [反馈与参考](#反馈与参考)

## 快速安装

本地归档引擎需要 **Node.js 22 或更高版本**。操作网盘前，单独安装并授权 [夸克网盘官方 Skill 与 CLI](https://github.com/quark-clouddrive/quarkclouddrive_offical)。

### 一行安装到 Codex

使用 `skills` 安装器时需要 Node.js 22.20 或更新版本。下列命令将 Skill 安装到当前项目。

```bash
npx skills add 781292368-pixel/quark-scenario-archive --skill quark-scenario-archive --agent codex --copy
```

如需预览仓库中可安装的 Skill，运行 `npx skills add 781292368-pixel/quark-scenario-archive --list`。如需在各项目中共用，安装时加 `-g`。 [Skills 安装器文档](https://github.com/vercel-labs/skills)

### 手动安装

```bash
git clone https://github.com/781292368-pixel/quark-scenario-archive.git
```

将 `quark-scenario-archive` 文件夹放到 `~/.agents/skills/`，或放到单个项目的 `.agents/skills/`。保留 `SKILL.md`、`references/` 和 `scripts/` 的相对位置。 [Codex Skill 安装位置](https://learn.chatgpt.com/docs/build-skills#where-codex-loads-local-skills)

## 归档流程

| 环节 | 场景层级 | 执行方式 |
| --- | --- | --- |
| 第一轮 · 初级整理 | 领域 → 场景 | 在网盘根目录的「第一轮 初级整理」下按材料分组。场景目录直接存放文件，保留原名，成套目录单列待确认。 |
| 第二轮 · 待确认 | 领域 → 场景 | 先展示拟移入「待确认」区的清单，再移动获批文件。 |
| 第三轮 · 最终整理 | 领域 → 场景 → 事项 | 展示正式目标与拟定文件名，经独立确认后归档。完成后用思维导图展示已核实的目录。 |

生活照片和录音直接进入第三轮预览。视频、截图、扫描图、文档和可归类的单文件资源包按三轮处理。

以下是同一份访谈纪要的示例路径。轮次入口和材料分支位于场景层级之外。

```text
第一轮 初级整理 / 文档 / 工作 / 客户沟通 / 访谈纪要.docx
第一轮 初级整理 / 文档 / 待确认 / 工作 / 客户沟通 / 访谈纪要.docx
第三轮 最终整理 / 文档 / 工作 / 客户沟通 / 项目需求访谈 / 项目需求访谈_文档_纪要-v01.docx
```

## 使用示例

在 Codex 里调用 `$quark-scenario-archive` 并指定范围，例如：

> 用 $quark-scenario-archive 整理夸克网盘「项目资料」文件夹。先展示第一轮分类和拟移动清单。

> 用 $quark-scenario-archive 整理这批访谈照片和录音，给我第三轮正式归档预览。

## 数据与安全

- **查重**：新文件上传前可计算 SHA-256 并查询本地 SQLite 台账。若命中已有记录，确认其指向的网盘文件仍有效，再复用归档。历史文件可用夸克 FID 追踪对象身份。
- **审批**：第二轮和第三轮分别确认。已有网盘文件的批量移动按夸克官方 CLI 的预览、确认和撤回流程执行。删除本地或网盘文件须获得用户明确批准。
- **本地数据**：台账默认位于 `~/.quark-archive/ledger.db`。网盘授权由单独安装的夸克官方 CLI 管理。

## 仓库文件

| 文件 | 用途 |
| --- | --- |
| [`SKILL.md`](SKILL.md) | Skill 入口、操作流程和审批边界 |
| [`references/archive-rules.md`](references/archive-rules.md) | 材料分类、目录层级、命名和去重规则 |
| [`references/quark-cli.md`](references/quark-cli.md) | 夸克授权、提案校验和执行接口 |
| [`scripts/archive-engine.mjs`](scripts/archive-engine.mjs) | 本地查重、台账、提案和思维导图生成 |

## 反馈与参考

可以在 [GitHub Issues](https://github.com/781292368-pixel/quark-scenario-archive/issues) 提交问题或改进建议。

- [Agentic Awesome Skills](https://github.com/sickn33/agentic-awesome-skills) · README 结构参考
- [Skills 安装器](https://github.com/vercel-labs/skills)
- [夸克网盘官方 Skill](https://github.com/quark-clouddrive/quarkclouddrive_offical)
