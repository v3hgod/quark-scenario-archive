#!/usr/bin/env node
/**
 * 夸克网盘场景化归档本地确定性引擎 (零大模型 Token 消耗)
 * 运行要求: Node.js >= 22 (使用内置 node:sqlite, node:crypto, node:fs, node:path)
 * 安全原则: 本脚本永远不调用任何本地或云盘文件删除操作。
 */

import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';

const DEFAULT_DB_PATH = path.join(os.homedir(), '.quark-archive', 'ledger.db');

const PROTECTED_DIR_NAMES = new Set([
  '我的备份',
  '来自：我的备份',
  '隐私空间',
  '隐藏空间',
  '第一轮 初级整理',
  '第三轮 最终整理',
]);

const EXT_SETS = {
  image: new Set([
    '.jpg', '.jpeg', '.png', '.webp', '.heic', '.heif',
    '.raw', '.cr2', '.nef', '.arw', '.dng', '.bmp', '.gif', '.tif', '.tiff',
  ]),
  video: new Set(['.mp4', '.mov', '.mkv', '.avi', '.wmv', '.flv', '.m4v', '.ts', '.webm']),
  audio: new Set(['.m4a', '.mp3', '.wav', '.aac', '.flac', '.ogg', '.amr', '.wma', '.opus']),
  doc: new Set([
    '.pdf', '.md', '.markdown', '.doc', '.docx', '.xls', '.xlsx',
    '.ppt', '.pptx', '.txt', '.xmind', '.csv', '.rtf', '.odt', '.ods', '.odp',
    '.pages', '.numbers', '.key', '.epub',
  ]),
  package: new Set([
    '.zip', '.rar', '.7z', '.tar', '.gz', '.bz2', '.xz',
    '.apk', '.exe', '.msi', '.dmg', '.pkg', '.iso', '.ipa', '.deb', '.torrent',
  ]),
};

const NON_PHOTO_KEYWORDS = [
  '扫描', 'scan', '还原word', '截图', 'screenshot', 'screen_shot', 'snip',
  '壁纸', 'wallpaper', '合同', '发票', '证件', '身份证', '护照', '营业执照',
  '白板', '承诺书', '协议', '结算', '报表', '奖状', '二维码', 'qrcode',
];

const PHOTO_PATH_KEYWORDS = ['dcim', '相册', 'camera', 'photos', '手机相册'];
const PHOTO_NAME_REGEX = /^(IMG|DSC|PXL|MVIMG|VID|wx_camera|Photo)[_-]?\d/i;

/** 提取夸克 FID 最后一个 '|' 后的非空尾串；无有效尾串则返回完整 FID */
function getFidTail(fid) {
  if (!fid || typeof fid !== 'string') return '';
  const idx = fid.lastIndexOf('|');
  if (idx >= 0 && idx < fid.length - 1) {
    const tail = fid.slice(idx + 1);
    if (tail.length > 0) return tail;
  }
  return fid;
}

/** 1024 进制格式化容量，单位严格使用 GB / MB / KB / B */
function formatBytes(bytes) {
  const n = Number(bytes || 0);
  if (n <= 0) return '0 B';
  if (n >= 1024 ** 3) return `${(n / 1024 ** 3).toFixed(2)} GB`;
  if (n >= 1024 ** 2) return `${(n / 1024 ** 2).toFixed(2)} MB`;
  if (n >= 1024) return `${(n / 1024).toFixed(2)} KB`;
  return `${n} B`;
}

/** 解析命令行参数，支持重复参数收集为数组 */
function parseArgs(argv) {
  const opts = { _: [] };
  for (let i = 0; i < argv.length; i += 1) {
    const tok = argv[i];
    if (tok.startsWith('--')) {
      const eqIdx = tok.indexOf('=');
      let key;
      let val;
      if (eqIdx > 2) {
        key = tok.slice(2, eqIdx);
        val = tok.slice(eqIdx + 1);
      } else {
        key = tok.slice(2);
        const next = argv[i + 1];
        if (next !== undefined && !next.startsWith('--')) {
          val = next;
          i += 1;
        } else {
          val = true;
        }
      }
      if (opts[key] === undefined) {
        opts[key] = val;
      } else if (Array.isArray(opts[key])) {
        opts[key].push(val);
      } else {
        opts[key] = [opts[key], val];
      }
    } else {
      opts._.push(tok);
    }
  }
  return opts;
}

function toArray(val) {
  if (val === undefined || val === false) return [];
  return Array.isArray(val) ? val : [val];
}

function ensureDir(dirPath) {
  fs.mkdirSync(dirPath, { recursive: true });
}

/** 打开并初始化 SQLite 台账 */
function openDb(dbPath = DEFAULT_DB_PATH) {
  ensureDir(path.dirname(dbPath));
  const db = new DatabaseSync(dbPath);
  db.exec(`
    PRAGMA journal_mode = WAL;
    CREATE TABLE IF NOT EXISTS matters (
      matter_id TEXT PRIMARY KEY,
      domain TEXT NOT NULL,
      scene TEXT NOT NULL,
      matter_date TEXT DEFAULT '',
      matter_name TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
    CREATE UNIQUE INDEX IF NOT EXISTS idx_matters_unique
      ON matters(domain, scene, matter_date, matter_name);

    CREATE TABLE IF NOT EXISTS files (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      sha256 TEXT,
      fid_tail TEXT,
      full_fid TEXT,
      parent_fid TEXT,
      source_device TEXT DEFAULT 'cloud',
      origin_path TEXT DEFAULT '',
      origin_name TEXT NOT NULL,
      current_path TEXT DEFAULT '',
      size INTEGER DEFAULT 0,
      ext TEXT DEFAULT '',
      is_folder INTEGER DEFAULT 0,
      is_whole_package INTEGER DEFAULT 0,
      material_branch TEXT NOT NULL,
      media_subtype TEXT NOT NULL,
      route_mode TEXT NOT NULL,
      stage TEXT NOT NULL DEFAULT 'scanned',
      matter_id TEXT,
      domain TEXT DEFAULT '',
      scene TEXT DEFAULT '',
      matter TEXT DEFAULT '',
      matter_date TEXT DEFAULT '',
      role TEXT DEFAULT '',
      version TEXT DEFAULT '',
      seq_no INTEGER,
      variant TEXT DEFAULT '',
      importance TEXT DEFAULT '待判断',
      confidence TEXT DEFAULT '待确认',
      proposed_name TEXT DEFAULT '',
      attr_title TEXT DEFAULT '',
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_files_sha256 ON files(sha256);
    CREATE INDEX IF NOT EXISTS idx_files_fid_tail ON files(fid_tail);
    CREATE INDEX IF NOT EXISTS idx_files_stage ON files(stage);
    CREATE INDEX IF NOT EXISTS idx_files_matter ON files(matter_id);

    CREATE TABLE IF NOT EXISTS scan_queue (
      fid TEXT PRIMARY KEY,
      path TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending',
      reason TEXT DEFAULT '',
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS approvals (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      round TEXT NOT NULL,
      task_dir TEXT DEFAULT '',
      proposal_file TEXT DEFAULT '',
      item_count INTEGER NOT NULL,
      approved_at TEXT NOT NULL,
      summary_json TEXT DEFAULT '{}'
    );
  `);
  return db;
}

/** 流式计算本地文件 SHA-256（大文件低内存） */
function computeSha256(filePath) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    const stream = fs.createReadStream(filePath);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('end', () => resolve(hash.digest('hex').toUpperCase()));
    stream.on('error', reject);
  });
}

function walkLocalFiles(targetPath, acc = []) {
  const stat = fs.statSync(targetPath);
  if (stat.isFile()) {
    acc.push({ path: targetPath, size: stat.size });
  } else if (stat.isDirectory()) {
    for (const entry of fs.readdirSync(targetPath, { withFileTypes: true })) {
      walkLocalFiles(path.join(targetPath, entry.name), acc);
    }
  }
  return acc;
}

/** 判定材料分支与流转路径（直达第三轮 vs 第一二三轮） */
function classifyRoute(item, sourcePath = '') {
  const isFolder = String(item.file_type) === '0' || item.category === 0;
  const name = item.filename || '';
  const ext = isFolder ? '' : path.extname(name).toLowerCase();
  const combinedLower = `${sourcePath}/${name}`.toLowerCase();

  if (isFolder) {
    return {
      isFolder: true,
      ext: '',
      materialBranch: '软件与资源包',
      mediaSubtype: '整夹待判',
      routeMode: 'r1_r2_r3',
    };
  }

  if (EXT_SETS.audio.has(ext)) {
    return {
      isFolder: false,
      ext,
      materialBranch: '录音',
      mediaSubtype: '录音',
      routeMode: 'direct_r3',
    };
  }

  if (EXT_SETS.video.has(ext)) {
    return {
      isFolder: false,
      ext,
      materialBranch: '照片与视频',
      mediaSubtype: '视频',
      routeMode: 'r1_r2_r3',
    };
  }

  if (EXT_SETS.image.has(ext)) {
    const hitsNonPhoto = NON_PHOTO_KEYWORDS.some((kw) => combinedLower.includes(kw));
    if (hitsNonPhoto) {
      return {
        isFolder: false,
        ext,
        materialBranch: '照片与视频',
        mediaSubtype: '普通图片',
        routeMode: 'r1_r2_r3',
      };
    }
    const hasPhotoMeta = Boolean(item.l_shot_at || item.shoot_device || item.shoot_address);
    const hasPhotoPath = PHOTO_PATH_KEYWORDS.some((kw) => combinedLower.includes(kw));
    const hasPhotoName = PHOTO_NAME_REGEX.test(name);
    if (hasPhotoMeta || hasPhotoPath || hasPhotoName) {
      return {
        isFolder: false,
        ext,
        materialBranch: '照片与视频',
        mediaSubtype: '照片',
        routeMode: 'direct_r3',
      };
    }
    return {
      isFolder: false,
      ext,
      materialBranch: '照片与视频',
      mediaSubtype: '普通图片',
      routeMode: 'r1_r2_r3',
    };
  }

  if (EXT_SETS.doc.has(ext)) {
    return {
      isFolder: false,
      ext,
      materialBranch: '文档',
      mediaSubtype: '文档',
      routeMode: 'r1_r2_r3',
    };
  }

  return {
    isFolder: false,
    ext,
    materialBranch: '软件与资源包',
    mediaSubtype: '资源包',
    routeMode: 'r1_r2_r3',
  };
}

/** 提取分组键：把同目录同模式的序号文件折成一组，极大减少大模型 Token */
function extractGroupKey(filename, ext) {
  const stem = ext ? filename.slice(0, -ext.length) : filename;
  const normalized = stem
    .replace(/([_-]|\s)?\(?\d{1,4}\)?$/g, '')
    .replace(/第\s*\d+\s*[集期话课章讲]/g, '第N集');
  return normalized || stem;
}

function extractHints(filename) {
  const dateMatch = filename.match(/(20\d{2})[-._年]?(0[1-9]|1[0-2])?(?:[-._月]?(0[1-9]|[12]\d|3[01]))?/);
  let detectedDate = '';
  if (dateMatch) {
    detectedDate = dateMatch[1];
    if (dateMatch[2]) detectedDate += `-${dateMatch[2]}`;
    if (dateMatch[3]) detectedDate += `-${dateMatch[3]}`;
  }
  const verMatch = filename.match(/(?:^|[_.\s-])v(\d{1,2})(?:$|[_.\s-])/i);
  const detectedVersion = verMatch ? `v${String(Number(verMatch[1])).padStart(2, '0')}` : '';
  return { detectedDate, detectedVersion };
}

function isProtectedPath(fullPath, name, customExcludes) {
  const segments = fullPath.split('/').filter(Boolean);
  for (const seg of segments) {
    if (PROTECTED_DIR_NAMES.has(seg) || customExcludes.has(seg)) {
      return `命中隔离目录「${seg}」`;
    }
  }
  if (PROTECTED_DIR_NAMES.has(name) || customExcludes.has(name)) {
    return `命中隔离目录「${name}」`;
  }
  return null;
}

/** 子命令 1: hash-check — 本地上传前 SHA-256 零 Token 查重 */
async function cmdHashCheck(opts) {
  const db = openDb(opts.db || DEFAULT_DB_PATH);
  const targets = [...toArray(opts.files), ...opts._];
  if (targets.length === 0) {
    throw new Error('请通过 --files 指定至少一个本地文件或目录');
  }
  const allFiles = [];
  for (const t of targets) {
    if (!fs.existsSync(t)) throw new Error(`路径不存在: ${t}`);
    walkLocalFiles(t, allFiles);
  }
  const stmt = db.prepare(
    `SELECT id, full_fid, current_path, origin_name, stage, matter_id FROM files WHERE sha256 = ? LIMIT 1`
  );
  const duplicates = [];
  const newFiles = [];

  for (const f of allFiles) {
    const sha256 = await computeSha256(f.path);
    const hit = stmt.get(sha256);
    if (hit) {
      duplicates.push({
        local_path: f.path,
        size: f.size,
        sha256,
        existing_fid: hit.full_fid,
        existing_cloud_path: hit.current_path || hit.origin_name,
        stage: hit.stage,
      });
    } else {
      newFiles.push({ local_path: f.path, size: f.size, sha256 });
    }
  }

  const result = {
    checked_count: allFiles.length,
    duplicate_count: duplicates.length,
    new_count: newFiles.length,
    duplicates,
    new_files: newFiles,
  };
  if (opts.out) {
    ensureDir(path.dirname(opts.out));
    fs.writeFileSync(opts.out, JSON.stringify(result, null, 2), 'utf8');
  }
  console.log(JSON.stringify(result, null, 2));
}

/** 子命令 2: ingest-browse — 吞入 CLI browse/search JSONL，去重+隔离+分流+分组压缩 */
function cmdIngestBrowse(opts) {
  const db = openDb(opts.db || DEFAULT_DB_PATH);
  const inputs = toArray(opts.input);
  if (inputs.length === 0) throw new Error('请通过 --input 指定至少一个 JSONL 文件');

  const pathMap = opts['path-map'] && fs.existsSync(opts['path-map'])
    ? JSON.parse(fs.readFileSync(opts['path-map'], 'utf8'))
    : {};
  const customExcludes = new Set(
    toArray(opts.exclude).flatMap((s) => String(s).split(',')).map((s) => s.trim()).filter(Boolean)
  );
  const outDir = opts['out-dir'] || path.join(os.homedir(), '.quark-archive', 'work');
  ensureDir(outDir);

  const seenTails = new Set();
  const exclusions = {};
  const discoveredFolders = [];
  const groupsMap = new Map();
  const now = new Date().toISOString();

  let totalRaw = 0;
  let alreadyArchived = 0;
  let skippedDup = 0;
  let ingestedFiles = 0;

  const findExisting = db.prepare(`SELECT id, stage FROM files WHERE fid_tail = ? LIMIT 1`);
  const insertFile = db.prepare(`
    INSERT INTO files (
      fid_tail, full_fid, parent_fid, source_device, origin_path, origin_name,
      current_path, size, ext, is_folder, material_branch, media_subtype,
      route_mode, stage, updated_at
    ) VALUES (?, ?, ?, 'cloud', ?, ?, ?, ?, ?, ?, ?, ?, ?, 'scanned', ?)
  `);
  const updateScannedFid = db.prepare(`
    UPDATE files SET full_fid = ?, parent_fid = ?, current_path = ?, updated_at = ? WHERE id = ?
  `);
  const upsertQueue = db.prepare(`
    INSERT INTO scan_queue (fid, path, status, reason, updated_at)
    VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(fid) DO UPDATE SET path = excluded.path, updated_at = excluded.updated_at
  `);

  for (const filePath of inputs) {
    const lines = fs.readFileSync(filePath, 'utf8').split(/\r?\n/).filter((l) => l.trim());
    for (const line of lines) {
      totalRaw += 1;
      const item = JSON.parse(line);
      const fid = item.fid || '';
      const tail = getFidTail(fid);
      if (!tail) continue;
      if (seenTails.has(tail)) {
        skippedDup += 1;
        continue;
      }
      seenTails.add(tail);

      const parentPath = pathMap[item.parent_fid] || '';
      const fullPath = parentPath ? `${parentPath}/${item.filename}` : item.filename;
      const protectReason = isProtectedPath(fullPath, item.filename, customExcludes);
      if (protectReason) {
        exclusions[protectReason] = (exclusions[protectReason] || 0) + 1;
        continue;
      }

      const route = classifyRoute(item, parentPath);
      const existing = findExisting.get(tail);
      if (existing && existing.stage === 'r3_archived') {
        alreadyArchived += 1;
        continue;
      }

      let dbId;
      if (existing) {
        updateScannedFid.run(fid, item.parent_fid || '', fullPath, now, existing.id);
        dbId = existing.id;
      } else {
        const res = insertFile.run(
          tail, fid, item.parent_fid || '', fullPath, item.filename, fullPath,
          Number(item.size || 0), route.ext, route.isFolder ? 1 : 0,
          route.materialBranch, route.mediaSubtype, route.routeMode, now
        );
        dbId = Number(res.lastInsertRowid);
      }

      if (route.isFolder) {
        discoveredFolders.push({
          file_id: dbId,
          fid,
          fid_tail: tail,
          parent_fid: item.parent_fid || '',
          name: item.filename,
          path: fullPath,
          include_items: item.includeItems ?? item.include_items ?? null,
        });
        upsertQueue.run(fid, fullPath, 'pending', '', now);
        continue;
      }
      ingestedFiles += 1;

      const stemKey = extractGroupKey(item.filename, route.ext);
      const groupKey = `${item.parent_fid || '0'}::${route.routeMode}::${route.materialBranch}::${stemKey}`;
      if (!groupsMap.has(groupKey)) {
        const hints = extractHints(item.filename);
        groupsMap.set(groupKey, {
          group_id: `grp_${groupsMap.size + 1}`,
          material_branch: route.materialBranch,
          media_subtype: route.mediaSubtype,
          route_mode: route.routeMode,
          parent_path: parentPath || '(未知父目录)',
          detected_date: hints.detectedDate,
          detected_version: hints.detectedVersion,
          count: 0,
          total_size: 0,
          sample_names: [],
          file_ids: [],
        });
      }
      const g = groupsMap.get(groupKey);
      g.count += 1;
      g.total_size += Number(item.size || 0);
      if (g.sample_names.length < 3) g.sample_names.push(item.filename);
      g.file_ids.push(dbId);
    }
  }

  const groups = Array.from(groupsMap.values()).map((g) => ({
    ...g,
    total_size_human: formatBytes(g.total_size),
  }));

  const compactPayload = {
    generated_at: now,
    stats: {
      total_raw_lines: totalRaw,
      duplicate_fid_skipped: skippedDup,
      excluded_by_reason: exclusions,
      already_archived_skipped: alreadyArchived,
      ingested_files: ingestedFiles,
      direct_r3_files: groups.filter((g) => g.route_mode === 'direct_r3').reduce((s, g) => s + g.count, 0),
      r1_r2_r3_files: groups.filter((g) => g.route_mode === 'r1_r2_r3').reduce((s, g) => s + g.count, 0),
      compressed_groups: groups.length,
      discovered_subfolders: discoveredFolders.length,
    },
    groups,
    discovered_folders: discoveredFolders,
  };

  const outPath = path.join(outDir, 'to_classify.json');
  fs.writeFileSync(outPath, JSON.stringify(compactPayload, null, 2), 'utf8');
  console.log(JSON.stringify({ out_file: outPath, stats: compactPayload.stats }, null, 2));
}

/** 构造规范文件名和属性标题（严格保证文档用版本，图片/录音用序号，长度 <= 255） */
function buildCanonicalNaming(row, matterName, matterDate, seqOrVer) {
  const prefix = matterDate ? `${matterDate}_${matterName}` : matterName;
  const typeLabel = row.media_subtype === '普通图片' ? '图片' : row.media_subtype;
  const role = row.role || '资料';
  const ext = row.ext || '';

  let suffix = '';
  let attrSuffix = '';
  if (row.media_subtype === '文档') {
    const ver = seqOrVer || 'v01';
    suffix = `-${ver}`;
    attrSuffix = ` ${ver}`;
  } else {
    const seq = String(seqOrVer || 1).padStart(2, '0');
    const variantPart = row.variant ? `_${row.variant}` : '';
    suffix = `-${seq}${variantPart}`;
    attrSuffix = ` ${seq}${row.variant ? ` ${row.variant}` : ''}`;
  }

  let fileName = `${prefix}_${typeLabel}_${role}${suffix}${ext}`;
  if (fileName.length > 255) {
    const fixedLen = `${prefix}_${typeLabel}_${suffix}${ext}`.length;
    if (fixedLen + 2 <= 255) {
      const trimmedRole = role.slice(0, 255 - fixedLen);
      fileName = `${prefix}_${typeLabel}_${trimmedRole}${suffix}${ext}`;
    } else {
      const safeRole = role.slice(0, 2);
      const maxPrefix = Math.max(4, 255 - `_${typeLabel}_${safeRole}${suffix}${ext}`.length);
      fileName = `${prefix.slice(0, maxPrefix)}_${typeLabel}_${safeRole}${suffix}${ext}`.slice(0, 255);
    }
  }
  const attrTitle = `${matterName}｜${typeLabel}｜${role}${attrSuffix}`;
  return { fileName, attrTitle };
}

/** 子命令 3: apply-classification — 写入 AI 语义分类并由本地程序确定性生成命名与冲突检测 */
function cmdApplyClassification(opts) {
  const db = openDb(opts.db || DEFAULT_DB_PATH);
  if (!opts.plan || !fs.existsSync(opts.plan)) {
    throw new Error('请通过 --plan 指定 AI 分类结果 JSON 文件');
  }
  const planData = JSON.parse(fs.readFileSync(opts.plan, 'utf8'));
  const entries = Array.isArray(planData) ? planData : (planData.items || planData.groups || []);
  const toClassifyPath = opts['to-classify'];
  const groupLookup = new Map();
  if (toClassifyPath && fs.existsSync(toClassifyPath)) {
    const tc = JSON.parse(fs.readFileSync(toClassifyPath, 'utf8'));
    for (const g of tc.groups || []) {
      groupLookup.set(g.group_id, g);
    }
  }

  const now = new Date().toISOString();
  const findMatter = db.prepare(
    `SELECT matter_id FROM matters WHERE domain = ? AND scene = ? AND matter_date = ? AND matter_name = ?`
  );
  const insertMatter = db.prepare(
    `INSERT INTO matters (matter_id, domain, scene, matter_date, matter_name, created_at) VALUES (?, ?, ?, ?, ?, ?)`
  );
  const getFileById = db.prepare(`SELECT * FROM files WHERE id = ?`);
  const getFileByTail = db.prepare(`SELECT * FROM files WHERE fid_tail = ?`);
  const getMaxSeq = db.prepare(
    `SELECT COALESCE(MAX(seq_no), 0) AS max_seq FROM files WHERE matter_id = ? AND media_subtype = ? AND role = ?`
  );
  const updateFile = db.prepare(`
    UPDATE files SET
      matter_id = ?, domain = ?, scene = ?, matter = ?, matter_date = ?,
      role = ?, version = ?, seq_no = ?, variant = ?, importance = ?, confidence = ?,
      material_branch = ?, route_mode = ?, is_whole_package = ?,
      proposed_name = ?, attr_title = ?, stage = 'r1_classified', updated_at = ?
    WHERE id = ?
  `);

  let updatedCount = 0;
  const collisions = [];
  const targetNames = new Set();
  const existingTargets = db.prepare(
    `SELECT id, material_branch, domain, scene, matter_date, matter, proposed_name
     FROM files WHERE proposed_name != '' AND stage IN ('r1_classified', 'r1_moved', 'r2_moved', 'r3_approved', 'r3_archived')`
  ).all();
  const dbTargetMap = new Map();
  for (const er of existingTargets) {
    const k = `${er.material_branch}/${er.domain}/${er.scene}/${er.matter_date ? `${er.matter_date} ` : ''}${er.matter}::${er.proposed_name}`;
    dbTargetMap.set(k, er.id);
  }

  for (const entry of entries) {
    const domain = entry.domain || '待归档';
    const scene = entry.scene || '事项待确认';
    const matterName = entry.matter || entry.matter_name || '';
    const matterDate = entry.matter_date || '';

    let matterId = '';
    if (matterName) {
      const mRow = findMatter.get(domain, scene, matterDate, matterName);
      if (mRow) {
        matterId = mRow.matter_id;
      } else {
        matterId = crypto.randomUUID();
        insertMatter.run(matterId, domain, scene, matterDate, matterName, now);
      }
    }

    let fileRows = [];
    if (entry.group_id && groupLookup.has(entry.group_id)) {
      fileRows = groupLookup.get(entry.group_id).file_ids.map((id) => getFileById.get(id)).filter(Boolean);
    } else if (Array.isArray(entry.file_ids)) {
      fileRows = entry.file_ids.map((id) => getFileById.get(id)).filter(Boolean);
    } else if (entry.fid_tail || entry.fid) {
      const row = getFileByTail.get(getFidTail(entry.fid_tail || entry.fid));
      if (row) fileRows = [row];
    }

    for (let idx = 0; idx < fileRows.length; idx += 1) {
      const row = fileRows[idx];
      const branch = entry.override_branch || row.material_branch;
      const route = entry.override_route || row.route_mode;
      const role = entry.role || (row.is_folder ? row.origin_name : '资料');
      const isWhole = entry.is_whole_package ? 1 : 0;

      let version = '';
      let seqNo = null;
      let proposedName = row.origin_name;
      let attrTitle = '';

      if (matterName && !isWhole) {
        if (row.media_subtype === '文档') {
          version = entry.version || extractHints(row.origin_name).detectedVersion || 'v01';
          const built = buildCanonicalNaming({ ...row, role }, matterName, matterDate, version);
          proposedName = built.fileName;
          attrTitle = built.attrTitle;
        } else {
          if (row.seq_no && row.matter_id === matterId && row.role === role) {
            seqNo = Number(row.seq_no);
          } else {
            const maxRow = matterId ? getMaxSeq.get(matterId, row.media_subtype, role) : { max_seq: 0 };
            seqNo = Number(maxRow.max_seq || 0) + 1;
          }
          const built = buildCanonicalNaming(
            { ...row, role, variant: entry.variant || '' },
            matterName,
            matterDate,
            seqNo
          );
          proposedName = built.fileName;
          attrTitle = built.attrTitle;
        }
      }

      const targetKey = `${branch}/${domain}/${scene}/${matterDate ? `${matterDate} ` : ''}${matterName}::${proposedName}`;
      const existingOwner = dbTargetMap.get(targetKey);
      if (targetNames.has(targetKey) || (existingOwner !== undefined && existingOwner !== row.id)) {
        collisions.push({ file_id: row.id, origin_name: row.origin_name, conflict_name: proposedName, targetKey });
      }
      targetNames.add(targetKey);
      dbTargetMap.set(targetKey, row.id);

      updateFile.run(
        matterId, domain, scene, matterName, matterDate,
        role, version, seqNo, entry.variant || '',
        entry.importance || '常规', entry.confidence || '高',
        branch, route, isWhole, proposedName, attrTitle, now, row.id
      );
      updatedCount += 1;
    }
  }

  console.log(JSON.stringify({ updated_count: updatedCount, collisions }, null, 2));
}

/** 子命令 4: build-proposal — 按轮次生成官方 file-organize proposal-v4.json 与可视化预览 */
function cmdBuildProposal(opts) {
  const round = (opts.round || 'R1').toUpperCase();
  const rootFid = String(opts['root-fid'] ?? '0');
  if ((round === 'R1' || round === 'R2') && rootFid !== '0') {
    throw new Error('第一、二轮须以网盘根目录（FID 0）为锚点');
  }
  const db = openDb(opts.db || DEFAULT_DB_PATH);
  const outDir = opts['out-dir'] || path.join(os.homedir(), '.quark-archive', 'proposals');
  ensureDir(outDir);

  const allowSkipR2 = Boolean(opts['allow-skip-r2']);
  const idsFilter = opts.ids && opts.ids !== 'all'
    ? new Set(String(opts.ids).split(',').map((s) => Number(s.trim())))
    : null;

  const allRows = db.prepare(`SELECT * FROM files WHERE is_folder = 0 OR is_whole_package = 1`).all();
  const selected = allRows.filter((r) => {
    if (idsFilter && !idsFilter.has(r.id)) return false;
    if (!r.domain || !r.scene) return false;
    if (round === 'R1') {
      return r.route_mode === 'r1_r2_r3' && ['scanned', 'r1_classified'].includes(r.stage);
    }
    if (round === 'R2') {
      return r.route_mode === 'r1_r2_r3' && ['r1_classified', 'r1_moved', 'r2_approved'].includes(r.stage);
    }
    if (round === 'R3') {
      if (!r.matter) return false;
      if (r.route_mode === 'direct_r3') {
        return ['scanned', 'r1_classified', 'r3_approved'].includes(r.stage);
      }
      const okStages = allowSkipR2
        ? ['r1_classified', 'r2_moved', 'r3_approved']
        : ['r2_moved', 'r3_approved'];
      return okStages.includes(r.stage);
    }
    throw new Error(`无效轮次: ${round}，应为 R1 / R2 / R3`);
  });

  const folderPlanMap = new Map();
  const opGroups = new Map();
  const unplanned = [];
  const depthReview = [];
  const previewRows = [];
  const sourceDirs = new Set();

  for (const r of selected) {
    if (!r.full_fid || !r.parent_fid || !r.origin_name) {
      unplanned.push({ name: r.origin_name || '(unknown)', fid: r.full_fid || '', reason: 'missing_parent_fid' });
      continue;
    }
    if (round !== 'R3' && r.is_folder) {
      unplanned.push({ name: r.origin_name, fid: r.full_fid, reason: 'other' });
      depthReview.push([r.current_path || r.origin_name, '成套目录须保留原结构，待单独确认']);
      continue;
    }
    const location = [r.material_branch, r.domain, r.scene];
    if (round === 'R3') {
      location.push(r.matter_date ? `${r.matter_date} ${r.matter}` : r.matter);
    }
    if (location.some((segment) => !segment.trim() || ['.', '..'].includes(segment.trim()) || /[/\\]/.test(segment))) {
      unplanned.push({ name: r.origin_name, fid: r.full_fid, reason: 'other' });
      depthReview.push([r.current_path || r.origin_name, '材料与各级场景必须各用一个目录名']);
      continue;
    }
    const [branch, domain, scene, matterFolder] = location;
    let relPath;
    if (round === 'R1') {
      relPath = `第一轮 初级整理/${branch}/${domain}/${scene}`;
    } else if (round === 'R2') {
      relPath = `第一轮 初级整理/${branch}/待确认/${domain}/${scene}`;
    } else {
      relPath = `第三轮 最终整理/${branch}/${domain}/${scene}/${matterFolder}`;
    }

    if (!folderPlanMap.has(relPath)) {
      folderPlanMap.set(relPath, `s_dir_${folderPlanMap.size + 1}`);
    }
    const planId = folderPlanMap.get(relPath);
    if (!opGroups.has(planId)) opGroups.set(planId, []);

    const itemObj = {
      fid: r.full_fid,
      parent_fid: r.parent_fid,
      origin_name: r.origin_name,
    };
    if (round === 'R3' && !r.is_whole_package && r.proposed_name && r.proposed_name !== r.origin_name) {
      itemObj.new_name = r.proposed_name;
    }
    opGroups.get(planId).push(itemObj);
    if (r.current_path && r.current_path.includes('/')) {
      sourceDirs.add(r.current_path.slice(0, r.current_path.lastIndexOf('/')));
    }
    previewRows.push({
      id: r.id,
      branch: r.material_branch,
      domain: r.domain,
      scene: r.scene,
      matter: r.matter,
      origin_path: r.current_path || r.origin_name,
      target_dir: relPath,
      new_name: itemObj.new_name || r.origin_name,
      attr_title: round === 'R3' ? r.attr_title : '—',
      importance: r.importance,
      confidence: r.confidence,
      size: r.size,
    });
  }

  const proposal = {
    version: 4,
    new_folders: Array.from(folderPlanMap.entries()).map(([p, planId]) => ({
      plan_id: planId,
      parent_fid: rootFid,
      path: p,
    })),
    operations: Array.from(opGroups.entries()).map(([toPlanId, items]) => ({
      op: 'move',
      to: toPlanId,
      items,
    })),
  };
  if (unplanned.length > 0) proposal.unplanned = unplanned;

  const proposalFile = path.join(outDir, `proposal-${round}.json`);
  fs.writeFileSync(proposalFile, JSON.stringify(proposal, null, 2), 'utf8');

  const totalBytes = previewRows.reduce((s, x) => s + Number(x.size || 0), 0);
  const mdLines = [
    `# 夸克网盘 ${round} 整理审批预览`,
    '',
    `- 纳入对象：**${previewRows.length} 项**（合计 **${formatBytes(totalBytes)}**）`,
    `- 目标目录声明：**${proposal.new_folders.length} 个**`,
    `- 未编排项：**${unplanned.length} 项**`,
    '',
    '## 拟迁往明细（前 100 项）',
    '',
    '| ID | 重要性 | 把握 | 原路径 | 目标目录 | 最终文件名 |',
    '|---|---|---|---|---|---|',
  ];
  for (const pr of previewRows.slice(0, 100)) {
    mdLines.push(`| ${pr.id} | ${pr.importance} | ${pr.confidence} | ${pr.origin_path} | ${pr.target_dir} | ${pr.new_name} |`);
  }
  if (depthReview.length > 0) {
    mdLines.push('', '## 目录层级待核对项', '');
    for (const [source, reason] of depthReview) mdLines.push(`- ${source}（${reason}）`);
  }
  if (sourceDirs.size > 0) {
    mdLines.push('', '## 移动后可能变空的源目录提示（仅供参考，脚本不删除）', '');
    for (const sd of Array.from(sourceDirs).slice(0, 50)) {
      mdLines.push(`- ${sd}`);
    }
  }
  const previewFile = path.join(outDir, `preview-${round}.md`);
  fs.writeFileSync(previewFile, mdLines.join('\n'), 'utf8');

  console.log(JSON.stringify({
    round,
    proposal_file: proposalFile,
    preview_file: previewFile,
    item_count: previewRows.length,
    new_folder_count: proposal.new_folders.length,
    unplanned_count: unplanned.length,
  }, null, 2));
}

/** 子命令 5: sync-fids — 移动完一轮后局部刷新云端最新 full_fid 与 parent_fid */
function cmdSyncFids(opts) {
  const db = openDb(opts.db || DEFAULT_DB_PATH);
  const inputs = toArray(opts.input);
  if (inputs.length === 0) throw new Error('请通过 --input 指定新 browse JSONL');
  const pathMap = opts['path-map'] && fs.existsSync(opts['path-map'])
    ? JSON.parse(fs.readFileSync(opts['path-map'], 'utf8'))
    : {};
  const now = new Date().toISOString();

  const updateStmt = db.prepare(`
    UPDATE files SET full_fid = ?, parent_fid = ?, current_path = COALESCE(?, current_path), updated_at = ?
    WHERE fid_tail = ?
  `);
  let updated = 0;
  for (const fp of inputs) {
    const lines = fs.readFileSync(fp, 'utf8').split(/\r?\n/).filter((l) => l.trim());
    for (const line of lines) {
      const item = JSON.parse(line);
      const tail = getFidTail(item.fid);
      if (!tail) continue;
      const pPath = pathMap[item.parent_fid] ? `${pathMap[item.parent_fid]}/${item.filename}` : null;
      const res = updateStmt.run(item.fid, item.parent_fid || '', pPath, now, tail);
      updated += res.changes;
    }
  }
  console.log(JSON.stringify({ synced_records: updated }, null, 2));
}

/** 子命令 6: mark-applied — 记录官方 apply 成功后的阶段与 task_dir 撤回线索 */
function cmdMarkApplied(opts) {
  const db = openDb(opts.db || DEFAULT_DB_PATH);
  const round = (opts.round || 'R3').toUpperCase();
  if (!opts.proposal || !fs.existsSync(opts.proposal)) throw new Error('请提供 --proposal 路径');
  const proposal = JSON.parse(fs.readFileSync(opts.proposal, 'utf8'));
  const taskDir = opts['task-dir'] || '';
  const now = new Date().toISOString();

  const nextStage = round === 'R1' ? 'r1_moved' : round === 'R2' ? 'r2_moved' : 'r3_archived';
  const planPathMap = new Map((proposal.new_folders || []).map((f) => [f.plan_id, f.path]));

  const updateStmt = db.prepare(`
    UPDATE files SET stage = ?, current_path = ?, updated_at = ? WHERE fid_tail = ?
  `);
  let count = 0;
  for (const op of proposal.operations || []) {
    const targetDir = planPathMap.get(op.to) || '';
    for (const item of op.items || []) {
      const finalName = item.new_name || item.origin_name;
      const newPath = targetDir ? `${targetDir}/${finalName}` : finalName;
      const res = updateStmt.run(nextStage, newPath, now, getFidTail(item.fid));
      count += res.changes;
    }
  }
  db.prepare(
    `INSERT INTO approvals (round, task_dir, proposal_file, item_count, approved_at, summary_json) VALUES (?, ?, ?, ?, ?, ?)`
  ).run(round, taskDir, opts.proposal, count, now, JSON.stringify({ stage: nextStage }));

  console.log(JSON.stringify({ round, updated_files: count, stage: nextStage, task_dir: taskDir }, null, 2));
}

/** 子命令 7: register-upload — 把本地新上传的单个文件登记进 SQLite 台账 */
function cmdRegisterUpload(opts) {
  const db = openDb(opts.db || DEFAULT_DB_PATH);
  const now = new Date().toISOString();
  const fid = opts.fid || '';
  const tail = getFidTail(fid);
  const sha256 = (opts.sha256 || '').toUpperCase();
  const name = opts.name || path.basename(opts['local-path'] || 'file');

  db.prepare(`
    INSERT INTO files (
      sha256, fid_tail, full_fid, parent_fid, source_device, origin_path, origin_name,
      current_path, size, ext, material_branch, media_subtype, route_mode, stage,
      domain, scene, matter, matter_date, role, version, proposed_name, attr_title, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'r3_archived', ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    sha256, tail, fid, opts['parent-fid'] || '', opts.device || 'local-win',
    opts['local-path'] || '', name, opts['cloud-path'] || name, Number(opts.size || 0),
    path.extname(name).toLowerCase(), opts.branch || '文档', opts.subtype || '文档',
    'r1_r2_r3', opts.domain || '', opts.scene || '', opts.matter || '',
    opts['matter-date'] || '', opts.role || '', opts.version || '',
    name, opts['attr-title'] || '', now
  );
  console.log(JSON.stringify({ registered: true, sha256, fid_tail: tail }, null, 2));
}

function escapeHtml(s) {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function safeMermaidLabel(s) {
  return String(s).replace(/[()[\]{}"]/g, ' ').replace(/\s+/g, ' ').trim();
}

/** 子命令 8: render-mindmap — 读取第三轮已归档记录，输出 Mermaid 思维导图与可折叠 HTML */
function cmdRenderMindmap(opts) {
  const db = openDb(opts.db || DEFAULT_DB_PATH);
  const rows = db.prepare(
    `SELECT material_branch, domain, scene, matter, matter_date, COUNT(*) AS cnt
     FROM files WHERE stage = 'r3_archived'
     GROUP BY material_branch, domain, scene, matter, matter_date
     ORDER BY material_branch, domain, scene, matter_date, matter`
  ).all();

  const tree = {};
  for (const r of rows) {
    const mName = r.matter_date ? `${r.matter_date} ${r.matter}` : (r.matter || '未命名事项');
    tree[r.material_branch] ??= {};
    tree[r.material_branch][r.domain] ??= {};
    tree[r.material_branch][r.domain][r.scene] ??= [];
    tree[r.material_branch][r.domain][r.scene].push({ name: mName, count: r.cnt });
  }

  const md = ['```mermaid', 'mindmap', '  root((第三轮 最终整理))'];
  for (const [branch, domains] of Object.entries(tree)) {
    md.push(`    ${safeMermaidLabel(branch)}`);
    for (const [domain, scenes] of Object.entries(domains)) {
      md.push(`      ${safeMermaidLabel(domain)}`);
      for (const [scene, matters] of Object.entries(scenes)) {
        md.push(`        ${safeMermaidLabel(scene)}`);
        for (const m of matters) {
          md.push(`          "${safeMermaidLabel(m.name)} · ${m.count}项"`);
        }
      }
    }
  }
  md.push('```');
  const mdText = md.join('\n');

  if (opts['out-md']) {
    ensureDir(path.dirname(opts['out-md']));
    fs.writeFileSync(opts['out-md'], mdText, 'utf8');
  }
  if (opts['out-html']) {
    ensureDir(path.dirname(opts['out-html']));
    const html = `<!DOCTYPE html>
<html lang="zh-CN"><head><meta charset="UTF-8"><title>第三轮 最终整理思维导图</title>
<style>body{font-family:system-ui,sans-serif;padding:24px;background:#0f172a;color:#e2e8f0}
details{margin-left:18px;margin-top:6px}summary{cursor:pointer;font-weight:600;padding:4px 8px;border-radius:6px;background:#1e293b;display:inline-block}
.leaf{margin-left:24px;padding:4px 8px;color:#93c5fd}</style></head>
<body><h2>📁 第三轮 最终整理（互动思维导图）</h2>
${Object.entries(tree).map(([b, ds]) => `
<details open><summary>📂 ${escapeHtml(b)}</summary>
${Object.entries(ds).map(([d, ss]) => `
  <details open><summary>🏷️ ${escapeHtml(d)}</summary>
  ${Object.entries(ss).map(([s, ms]) => `
    <details open><summary>🗂️ ${escapeHtml(s)}</summary>
    ${ms.map((m) => `<div class="leaf">📄 ${escapeHtml(m.name)}（${m.count} 项）</div>`).join('')}
    </details>`).join('')}
  </details>`).join('')}
</details>`).join('')}
</body></html>`;
    fs.writeFileSync(opts['out-html'], html, 'utf8');
  }
  console.log(mdText);
}

async function main() {
  const [subcmd, ...rest] = process.argv.slice(2);
  const opts = parseArgs(rest);
  switch (subcmd) {
    case 'hash-check':
      await cmdHashCheck(opts);
      break;
    case 'ingest-browse':
      cmdIngestBrowse(opts);
      break;
    case 'apply-classification':
      cmdApplyClassification(opts);
      break;
    case 'build-proposal':
      cmdBuildProposal(opts);
      break;
    case 'sync-fids':
      cmdSyncFids(opts);
      break;
    case 'mark-applied':
      cmdMarkApplied(opts);
      break;
    case 'register-upload':
      cmdRegisterUpload(opts);
      break;
    case 'render-mindmap':
      cmdRenderMindmap(opts);
      break;
    default:
      console.error(
        '用法: node archive-engine.mjs <hash-check|ingest-browse|apply-classification|build-proposal|sync-fids|mark-applied|register-upload|render-mindmap> [options]'
      );
      process.exitCode = 1;
  }
}

main().catch((err) => {
  console.error(JSON.stringify({ error: err.message }));
  process.exitCode = 1;
});
