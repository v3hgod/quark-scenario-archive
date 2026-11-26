# 夸克网盘官方 CLI 接入规范

第一、二轮以夸克网盘根目录（FID `0`）为锚点，落入根目录下的「第一轮 初级整理」。移入方案只包含单文件。普通目录先读取内部文件再分类，必须保留原有结构的成套目录单列待确认。校验目标路径中领域、场景各为一个目录名。

官方仓库：[quarkclouddrive_offical](https://github.com/quark-clouddrive/quarkclouddrive_offical)。实际操作网盘时，必须调用独立安装的官方 `quarkclouddrive` Skill（位于 `$CODEX_HOME/skills/quarkclouddrive` 或 `~/.codex/skills/quarkclouddrive`），严格遵循其 `references/file-batch-organize.md`、`references/file-search.md` 与 `references/file-upload.md` 契约。

## 1. 公共参数与授权检查

- 每次对话首次调用前按官方规范执行安装检查与 `get-user-info`，未授权时触发官方 `login`（支持 `--token <授权码>`）。
- 调用官方 `quark-drive.cjs` 时必须携带 `--session-input`（用户原始提问）与 `--session-id`（`{timestamp}-{random}` 同对话复用）。

## 2. 写操作强制走官方 `file-organize`（保障 WAL 与 30 天撤回）

- **禁止绕过 WAL**：所有网盘目录创建（批量整理内）与文件移动/改名，**必须**通过官方 `file-organize init` → `check` → `apply` 执行，禁止自己拼 `create-folder` + `move` 替代整理任务，否则会丢失 30 天撤回能力。
- 本地脚本 `scripts/archive-engine.mjs build-proposal` 生成的标准 `proposal-R1.json` / `proposal-R2.json` / `proposal-R3.json` 已符合官方 `version: 4` 格式（含 `new_folders` 与 `operations`）。
- 每次正式移动前必须先执行官方 `check`，向用户展示预览与统计后再 `apply`。执行完成后必须运行 `mark-applied` 记录 `task_dir`（供 30 天内 `file-organize undo --task-dir <dir>` 撤回）。

## 3. 多轮移动后的 FID 刷新与超 5000 断点续扫

- 官方 `file-organize apply` 只返回汇总计数和 `detail_url`，不返回逐文件新 FID。
- 第一轮或第二轮 `apply` 成功后，如果需要继续把这批文件推进到下一轮，必须先针对这批目标目录执行一次只读 `browse --all`，然后调用 `node scripts/archive-engine.mjs sync-fids --input ...` 刷新 SQLite 中的 `full_fid` 和 `parent_fid`，再生成下一轮提案。
- 全盘扫描遇到单次 **5,000 文件上限** 时，立即停止派发新查询，通过 `ingest-browse` 将未展开子目录存入 SQLite `scan_queue`，向用户如实报告已扫描数量和未展开目录数，分批接续。

## 4. 本地单文件/文件夹上传

- 上传桌面或本地新文件时：先跑 `archive-engine.mjs hash-check` 查重 → 确认未重复后，按官方 `file-ops.md` 核对/补建目标三级目录 FID（当用户未指定目标路径时严格遵守官方不擅自填 `"0"` 的约束；已确定在「第三轮 最终整理」下时传入核对后的三级目录 FID）→ 调用官方 `upload` → 成功后执行 `register-upload` 写入台账。
