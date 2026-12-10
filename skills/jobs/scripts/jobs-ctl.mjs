#!/usr/bin/env node
// jobs-ctl — jobs 协议的确定性门禁脚本。退出码：0 通过 | 2 越权/控制面异常 | 3 结果缺失/不合规 | 4 brief 不合规/已封存 | 5 熔断（返工/接续上限）
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const SKILL_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const REWORK_MAX = Number(process.env.JOBS_REWORK_MAX) || 2;
const RESUME_MAX = 2;
const HARD_IGNORE = ['.git/', 'node_modules/'];
const FORBIDDEN_SEGMENTS = new Set(['.git', 'node_modules']);
const DEFAULT_SOFT_IGNORE = ['dist/', 'build/', 'coverage/', '.next/', '.nuxt/', '.turbo/', '.cache/', '.vite/', '*.tsbuildinfo'];
const VALID_SLOTS = ['primary', 'executor', 'peer'];
const TASK_ID_RE = /^T\d{2,}-[A-Za-z0-9_-]+$/;
const BATCH_ID_RE = /^[A-Za-z0-9_-]+$/;
const REQUIRED_SINGLE_FIELDS = ['协议态', '槽位', '权限', '隔离模式', '范围', '返工自', '目标', '完成判据'];
const PROFILES = {
  explore: { perm: 'readonly', isolation: 'inherit', defaultSlot: 'executor' },
  design:  { perm: 'readonly', isolation: 'inherit', defaultSlot: 'primary' },
  exec:    { perm: 'scoped-write', isolation: 'inherit', defaultSlot: 'primary' },
  review:  { perm: 'readonly', isolation: 'blind', defaultSlot: 'peer' }
};

function die(msg, code = 1) {
  console.error(`[jobs-ctl] ERROR: ${msg}`);
  process.exit(code);
}
const nowISO = () => new Date().toISOString();

function writeFileAtomic(dest, content) {
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  const tmp = `${dest}.tmp-${process.pid}-${Math.random().toString(16).slice(2, 8)}`;
  fs.writeFileSync(tmp, content, 'utf8');
  fs.renameSync(tmp, dest);
}

function appendLog(jobDir, event, detail = '') {
  if (!fs.existsSync(jobDir)) return;
  fs.appendFileSync(path.join(jobDir, 'run.log'), `[${nowISO()}] ${event}${detail ? ' | ' + detail : ''}\n`, 'utf8');
}

const getControlDir = (absJob, taskSlug) => path.join(absJob, '.control', taskSlug);
const getBatchFile = (absJob, batch) => path.join(absJob, '.control', 'batches', `${batch}.json`);

function sha256File(absPath) {
  try {
    if (!fs.lstatSync(absPath).isFile()) return 'MISSING';
    return crypto.createHash('sha256').update(fs.readFileSync(absPath)).digest('hex');
  } catch {
    return 'MISSING';
  }
}

// ---------- git / 快照 ----------
function git(args, cwd = process.cwd()) {
  try {
    return execFileSync('git', args, { cwd, stdio: ['ignore', 'pipe', 'ignore'], encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });
  } catch {
    return null;
  }
}

function getGitHead(root) {
  const head = (git(['rev-parse', '--verify', 'HEAD'], root) || '').trim() || 'UNBORN';
  const branch = (git(['symbolic-ref', '--short', 'HEAD'], root) || '').trim() || (head === 'UNBORN' ? 'UNBORN' : 'DETACHED');
  return { head, branch };
}

function getGitBaseline(cwd = process.cwd()) {
  const root = (git(['rev-parse', '--show-toplevel'], cwd) || '').trim();
  if (!root) return { hasGit: false, label: 'no-git' };
  const shortHash = (git(['rev-parse', '--short', 'HEAD'], root) || '').trim() || 'UNBORN';
  const { branch } = getGitHead(root);
  return { hasGit: true, root, label: `${shortHash} @ ${branch}` };
}

const norm = (p) => p.replace(/\\/g, '/').replace(/^\.\//, '').replace(/\/+$/, '');

function matchesIgnore(rel, list) {
  return list.some((p) => {
    if (p.startsWith('*')) return rel.endsWith(p.slice(1));
    const base = p.replace(/\/+$/, '');
    return rel === base || rel.startsWith(base + '/');
  });
}

function loadIgnore(absJob) {
  const list = [...DEFAULT_SOFT_IGNORE];
  const f = path.join(absJob, 'ignore.txt');
  if (fs.existsSync(f)) {
    for (const line of fs.readFileSync(f, 'utf8').split(/\r?\n/)) {
      const t = line.trim();
      if (t && !t.startsWith('#')) list.push(norm(t));
    }
  }
  return list;
}

const fileHash = (root, rel) => sha256File(path.join(root, rel));

function walkTrackedDir(root, dirRel, files) {
  const absDir = path.join(root, dirRel);
  if (!fs.existsSync(absDir)) return;
  let entries;
  try {
    entries = fs.readdirSync(absDir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const ent of entries) {
    const rel = norm(path.join(dirRel, ent.name));
    if (ent.isDirectory()) walkTrackedDir(root, rel, files);
    else if (ent.isFile() && !(rel in files)) files[rel] = `!!:${fileHash(root, rel)}`;
  }
}

const isUntrackedOrAbsent = (entry) => !entry || entry.startsWith('??:');

function pathsIntersect(a, b) {
  const ca = norm(a).toLowerCase();
  const cb = norm(b).toLowerCase();
  if (!ca || !cb) return false;
  return ca === cb || ca.startsWith(cb + '/') || cb.startsWith(ca + '/');
}

function hasForbiddenSegment(rel) {
  const segs = norm(rel).split('/').filter(Boolean);
  return segs.some((s) => FORBIDDEN_SEGMENTS.has(s.toLowerCase()));
}

function getForbiddenRoots(rootDir, absJob) {
  const list = ['.git', 'node_modules', '.jobs'];
  if (rootDir && absJob) {
    const jobRel = norm(path.relative(rootDir, absJob));
    if (jobRel && !jobRel.startsWith('..') && !path.isAbsolute(jobRel)) {
      list.push(jobRel);
    }
  }
  return Array.from(new Set(list));
}

function isForbiddenPath(rel, forbiddenRoots) {
  if (hasForbiddenSegment(rel)) return true;
  return forbiddenRoots.some((f) => pathsIntersect(rel, f));
}

// 仅放行 Worker 规定的任务交付与过程路径，保护 brief.md / input.md / 控制记录
function isAllowedTaskWrite(rel, taskRel) {
  if (rel === `${taskRel}/output.md`) return true;
  if (rel === `${taskRel}/summary.md`) return true;
  if (rel === `${taskRel}/progress.md`) return true;
  return rel.startsWith(`${taskRel}/tmp/`);
}

// 快照：记录 HEAD/分支 与 路径 -> "状态:内容哈希"。显式扫描 .jobs/（含 .control/）以兼容 .gitignore。
function captureSnapshot(cwd = process.cwd()) {
  const base = getGitBaseline(cwd);
  if (!base.hasGit) return { hasGit: false, head: '', branch: '', files: {} };
  const { head, branch } = getGitHead(base.root);
  const raw = git(['-c', 'core.quotePath=false', 'status', '--porcelain', '-z', '-uall'], base.root) || '';
  const parts = raw.split('\0');
  const files = {};
  for (let i = 0; i < parts.length; i++) {
    const entry = parts[i];
    if (entry.length < 4) continue;
    const xy = entry.slice(0, 2);
    const p = norm(entry.slice(3));
    if (/[RC]/.test(xy)) {
      const from = norm(parts[++i] || '');
      if (from && !matchesIgnore(from, HARD_IGNORE)) files[from] = `${xy}-from:MISSING`;
    }
    if (matchesIgnore(p, HARD_IGNORE)) continue;
    files[p] = `${xy}:${fileHash(base.root, p)}`;
  }
  walkTrackedDir(base.root, '.jobs', files);
  return { hasGit: true, root: base.root, head, branch, files };
}

function writeSealedSnapshot(ctrlDir, snap, excludeAbsPaths = []) {
  const snapPrePath = path.join(ctrlDir, 'snap-pre.json');
  const snapSealPath = path.join(ctrlDir, 'snap.sha256');
  const copy = { ...snap, files: { ...snap.files } };
  if (copy.hasGit && copy.root) {
    for (const p of [snapPrePath, snapSealPath, ...excludeAbsPaths]) {
      delete copy.files[norm(path.relative(copy.root, p))];
    }
  }
  writeFileAtomic(snapPrePath, JSON.stringify(copy, null, 2));
  writeFileAtomic(snapSealPath, sha256File(snapPrePath) + '\n');
}

function loadVerifiedSnap(ctrlDir) {
  const snapPrePath = path.join(ctrlDir, 'snap-pre.json');
  const snapSealPath = path.join(ctrlDir, 'snap.sha256');
  if (!fs.existsSync(snapPrePath) || !fs.existsSync(snapSealPath)) {
    return { error: `派发前快照或其校验文件缺失 (${snapPrePath})` };
  }
  const expectedSeal = fs.readFileSync(snapSealPath, 'utf8').trim();
  if (!expectedSeal || sha256File(snapPrePath) !== expectedSeal) {
    return { error: `snap-pre.json 被篡改（校验哈希与 snap.sha256 不匹配）` };
  }
  try {
    const snap = JSON.parse(fs.readFileSync(snapPrePath, 'utf8'));
    return { snap, snapPrePath, snapSealPath };
  } catch {
    return { error: `snap-pre.json 解析失败 (${snapPrePath})` };
  }
}

function syncSnapFilesStrict(ctrlDir, absPaths, excludeAbsPaths = []) {
  const loaded = loadVerifiedSnap(ctrlDir);
  if (loaded.error) return { ok: false, error: loaded.error };
  const snap = loaded.snap;
  if (!snap.hasGit || !snap.root) return { ok: true };
  for (const abs of absPaths) {
    const rel = norm(path.relative(snap.root, abs));
    const prev = snap.files[rel] || '!!:MISSING';
    snap.files[rel] = `${prev.slice(0, 2)}:${fileHash(snap.root, rel)}`;
  }
  writeSealedSnapshot(ctrlDir, snap, excludeAbsPaths);
  return { ok: true };
}

function snapshotsMatchBaseline(snapA, snapB, ignoreRels) {
  if (snapA.hasGit !== snapB.hasGit) return 'hasGit 状态不一致';
  if (!snapA.hasGit) return '';
  if (snapA.root !== snapB.root) return `Git root 不一致 (${snapA.root} vs ${snapB.root})`;
  if (snapA.head !== snapB.head) return `Git HEAD 不一致 (${snapA.head} vs ${snapB.head})`;
  if (snapA.branch !== snapB.branch) return `Git branch 不一致 (${snapA.branch} vs ${snapB.branch})`;
  const keys = new Set([...Object.keys(snapA.files || {}), ...Object.keys(snapB.files || {})]);
  for (const k of keys) {
    if (ignoreRels.has(k)) continue;
    if (snapA.files[k] !== snapB.files[k]) return `基线文件映射不一致: ${k}`;
  }
  return '';
}

// ---------- brief / summary / 控制记录解析 ----------
function parseField(content, label) {
  const m = content.match(new RegExp(`^-\\s*${label}\\s*[:：]\\s*(.+)$`, 'm'));
  return m ? m[1].trim() : '';
}

function countField(content, label) {
  const m = content.match(new RegExp(`^-\\s*${label}\\s*[:：]`, 'gm'));
  return m ? m.length : 0;
}

function parseScopeList(scopeStr) {
  if (!scopeStr || scopeStr.startsWith('<')) return [];
  return scopeStr.split(/[,，、;；\s]+/).map((s) => s.trim().replace(/^`|`$/g, '')).filter(Boolean);
}

// 对已存在的目录型 scope 做有界遍历，检查内部是否含指向仓库外或受保护目录的符号链接
function checkDirSymlinks(dirPath, realRoot, forbiddenRoots, maxEntries = 2000) {
  const stack = [dirPath];
  let visited = 0;
  while (stack.length > 0) {
    const cur = stack.pop();
    let entries;
    try {
      entries = fs.readdirSync(cur, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const ent of entries) {
      if (++visited > maxEntries) {
        return '目录范围条目过多，无法完成符号链接边界校验（请缩小范围或改用文件级范围）';
      }
      const full = path.join(cur, ent.name);
      if (FORBIDDEN_SEGMENTS.has(ent.name.toLowerCase())) continue;
      let st;
      try { st = fs.lstatSync(full); } catch { continue; }
      if (st.isSymbolicLink()) {
        let realTarget;
        try {
          realTarget = fs.realpathSync(full);
        } catch {
          return `目录范围包含不可解析的符号链接: ${norm(path.relative(realRoot, full))}`;
        }
        const realRel = path.relative(realRoot, realTarget);
        if (realRel.startsWith('..') || path.isAbsolute(realRel)) {
          return `目录范围包含指向仓库外的符号链接: ${norm(path.relative(realRoot, full))}`;
        }
        if (realRel && isForbiddenPath(norm(realRel), forbiddenRoots)) {
          return `目录范围包含指向受保护目录的符号链接: ${norm(path.relative(realRoot, full))}`;
        }
      } else if (st.isDirectory()) {
        stack.push(full);
      }
    }
  }
  return '';
}

function validateScopePath(rawPath, rootDir, absJob) {
  const s = rawPath.replace(/\\/g, '/');
  if (!s) return '「范围」包含空路径';
  if (/^(全仓|全部|所有|\*+|\.|\/)$/.test(s)) return `「范围」不得写全仓: ${rawPath}`;
  if (/[*?（）()]/.test(s)) return `「范围」只写路径（不支持通配符，说明写到职责边界）: ${rawPath}`;
  if (path.isAbsolute(rawPath) || /^[A-Za-z]:/.test(s) || s.startsWith('/')) {
    return `「范围」禁止使用绝对路径或盘符路径: ${rawPath}`;
  }
  const clean = s.replace(/^\.\//, '').replace(/\/+$/, '');
  const segs = clean.split('/').filter((seg) => seg.length > 0);
  if (segs.length === 0 || segs.some((seg) => seg === '..' || seg === '.')) {
    return `「范围」禁止包含 . 或 .. 路径段: ${rawPath}`;
  }
  const forbiddenRoots = getForbiddenRoots(rootDir, absJob);
  if (isForbiddenPath(clean, forbiddenRoots)) {
    return `「范围」禁止包含或相交受保护/不可观察目录（任意层级 .git / node_modules 及 .jobs）: ${rawPath}`;
  }
  if (rootDir) {
    const resolvedRoot = path.resolve(rootDir);
    const resolvedTarget = path.resolve(resolvedRoot, clean);
    const relCheck = path.relative(resolvedRoot, resolvedTarget);
    if (!relCheck || relCheck.startsWith('..') || path.isAbsolute(relCheck)) {
      return `「范围」解析后越出仓库根目录: ${rawPath}`;
    }
    try {
      const realRoot = fs.realpathSync(resolvedRoot);
      let probe = resolvedTarget;
      while (!fs.existsSync(probe)) {
        const parent = path.dirname(probe);
        if (parent === probe) break;
        probe = parent;
      }
      if (fs.existsSync(probe)) {
        const realProbe = fs.realpathSync(probe);
        const realRel = path.relative(realRoot, realProbe);
        if (realRel.startsWith('..') || path.isAbsolute(realRel)) {
          return `「范围」经符号链接指向仓库外: ${rawPath}`;
        }
        if (realRel && isForbiddenPath(norm(realRel), forbiddenRoots)) {
          return `「范围」经符号链接指向受保护目录: ${rawPath}`;
        }
      }
      if (fs.existsSync(resolvedTarget) && fs.lstatSync(resolvedTarget).isDirectory()) {
        const symErr = checkDirSymlinks(resolvedTarget, realRoot, forbiddenRoots);
        if (symErr) return symErr;
      }
    } catch {
      return `「范围」路径真实性校验失败: ${rawPath}`;
    }
  }
  return '';
}

function isUnderAllowedScope(rel, allowed) {
  return allowed.some((scope) => {
    const clean = scope.replace(/\/+$/, '');
    return rel === clean || rel.startsWith(clean + '/');
  });
}

function readStatusFile(file) {
  if (!fs.existsSync(file)) return null;
  const text = fs.readFileSync(file, 'utf8');
  const m = text.match(/^STATUS:\s*(DONE|PARTIAL|BLOCKED|RUNNING)\s*(?:[(（]([^)）]*)[)）])?/m);
  const v = text.match(/^VERDICT:\s*(PASS|REJECT)\b/m);
  return { text, status: m ? m[1] : '', type: m && m[2] ? m[2].trim() : '', verdict: v ? v[1] : '' };
}

function readTaskMeta(absJob, taskSlug) {
  const f = path.join(getControlDir(absJob, taskSlug), 'task.json');
  if (!fs.existsSync(f)) return null;
  try {
    return JSON.parse(fs.readFileSync(f, 'utf8'));
  } catch {
    return null;
  }
}

function listBatchMembersFromTasks(absJob, batch) {
  const ctrlRoot = path.join(absJob, '.control');
  if (!batch || !fs.existsSync(ctrlRoot)) return [];
  const res = [];
  for (const d of fs.readdirSync(ctrlRoot).sort()) {
    if (d === 'batches') continue;
    const m = readTaskMeta(absJob, d);
    if (m && m.parallel && m.batch === batch) res.push(d);
  }
  return res;
}

function checkLockedFields(brief, taskMeta) {
  const errs = [];
  if (parseField(brief, '协议态') !== taskMeta.profile) {
    errs.push(`协议态已被篡改（期望 ${taskMeta.profile}，来自控制记录锁定基准）`);
  }
  if (parseField(brief, '权限') !== taskMeta.perm) {
    errs.push(`权限必须为 ${taskMeta.perm}（锁定字段，不得改动）`);
  }
  if (parseField(brief, '隔离模式') !== taskMeta.isolation) {
    errs.push(`隔离模式必须为 ${taskMeta.isolation}（锁定字段，不得改动）`);
  }
  if (taskMeta.slot && parseField(brief, '槽位') !== taskMeta.slot) {
    errs.push(`槽位必须为 ${taskMeta.slot}（锁定字段，不得改动）`);
  }
  const expectedRework = taskMeta.reworkOf || '无';
  if (parseField(brief, '返工自') !== expectedRework) {
    errs.push(`返工自必须为 ${expectedRework}（锁定字段，不得改动）`);
  }
  return errs;
}

function findTaskDir(tasksDir, idOrSlug) {
  if (!fs.existsSync(tasksDir)) return null;
  const id = (idOrSlug.match(/^T\d+/) || [''])[0];
  const hit = fs.readdirSync(tasksDir).find((d) => d === idOrSlug || (id && d.startsWith(id + '-')));
  return hit ? path.join(tasksDir, hit) : null;
}

function findReworkChild(absJob, tasksDir, parentId) {
  if (!fs.existsSync(tasksDir)) return null;
  for (const d of fs.readdirSync(tasksDir).sort()) {
    const tDir = path.join(tasksDir, d);
    if (!fs.statSync(tDir).isDirectory()) continue;
    const meta = readTaskMeta(absJob, d);
    let pId = meta && meta.reworkOf ? meta.reworkOf : '';
    if (!pId) {
      const bp = path.join(tDir, 'brief.md');
      if (fs.existsSync(bp)) pId = (parseField(fs.readFileSync(bp, 'utf8'), '返工自').match(/T\d+/) || [''])[0];
    }
    if (pId === parentId) return d;
  }
  return null;
}

function reworkDepth(absJob, tasksDir, taskDir, seen = new Set()) {
  if (seen.has(taskDir)) return 0;
  seen.add(taskDir);
  const slug = path.basename(taskDir);
  const meta = readTaskMeta(absJob, slug);
  let parentId = meta && meta.reworkOf ? meta.reworkOf : '';
  if (!parentId) {
    const briefPath = path.join(taskDir, 'brief.md');
    if (!fs.existsSync(briefPath)) return 0;
    parentId = (parseField(fs.readFileSync(briefPath, 'utf8'), '返工自').match(/T\d+/) || [''])[0];
  }
  if (!parentId) return 0;
  const parentDir = findTaskDir(tasksDir, parentId);
  return parentDir ? 1 + reworkDepth(absJob, tasksDir, parentDir, seen) : 1;
}

const readCount = (f) => (fs.existsSync(f) ? Number(fs.readFileSync(f, 'utf8').trim()) || 0 : 0);

// ---------- 命令 ----------
function cmdInstall(args) {
  let targetDir = process.env.JOBS_AGENTS_DIR || '';
  let force = false;
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--target' && args[i + 1]) targetDir = args[++i];
    else if (args[i] === '--force') force = true;
  }
  if (!targetDir) die('请通过 --target <subagents_dir> 或环境变量 JOBS_AGENTS_DIR 指定安装目标目录');
  const workerPath = path.join(SKILL_DIR, 'protocol', 'worker.md');
  if (!fs.existsSync(workerPath)) die(`缺少协议文件: ${workerPath}`);
  const workerBody = fs.readFileSync(workerPath, 'utf8').trim();
  const slotsDir = path.join(SKILL_DIR, 'slots');
  const slotFiles = fs.readdirSync(slotsDir).filter((f) => f.endsWith('.md'));

  for (const file of slotFiles) {
    const src = fs.readFileSync(path.join(slotsDir, file), 'utf8');
    if (!src.includes('<!-- WORKER_PROTOCOL_START -->') || !src.includes('<!-- WORKER_PROTOCOL_END -->')) {
      die(`源槽位文件缺少 WORKER_PROTOCOL_START/END 占位标记: ${file}`);
    }
  }

  fs.mkdirSync(targetDir, { recursive: true });
  for (const file of slotFiles) {
    const src = fs.readFileSync(path.join(slotsDir, file), 'utf8');
    let baked = src.replace(
      /<!-- WORKER_PROTOCOL_START -->[\s\S]*?<!-- WORKER_PROTOCOL_END -->/,
      () => `<!-- WORKER_PROTOCOL_START -->\n${workerBody}\n<!-- WORKER_PROTOCOL_END -->`
    );
    const dest = path.join(targetDir, file);
    let keptModel = false;
    if (!force && fs.existsSync(dest)) {
      const existing = fs.readFileSync(dest, 'utf8');
      const m = existing.match(/^model:\s*.+$/m);
      if (m && /^model:\s*.+$/m.test(baked)) {
        baked = baked.replace(/^model:\s*.+$/m, () => m[0]);
        keptModel = true;
      }
    }
    fs.writeFileSync(dest, baked, 'utf8');
    console.log(`[jobs-ctl] 已烘焙并安装槽位: ${dest}${keptModel ? '（已保留本地 model 配置）' : ''}`);
  }
  console.log('[jobs-ctl] 提示: 可按宿主可用模型调整安装副本的 model（primary/peer 取强模型，executor 取快速模型）；重复 install 默认保留本地 model，加 --force 可整文件覆写。');
}

function cmdInit(args) {
  const jobDir = args[0];
  if (!jobDir) die('用法: jobs-ctl.mjs init <job_dir> [--workflow <preset>]');
  let workflow = 'ad-hoc';
  for (let i = 1; i < args.length; i++) if (args[i] === '--workflow' && args[i + 1]) workflow = args[++i];
  if (workflow !== 'ad-hoc' && !fs.existsSync(path.join(SKILL_DIR, 'workflows', `${workflow}.md`))) {
    die(`未知预设流程: ${workflow}（请检查 workflows/ 目录）`);
  }
  const absJob = path.resolve(jobDir);
  if (fs.existsSync(path.join(absJob, 'INDEX.md'))) {
    console.log(`[jobs-ctl] Job 已存在，跳过初始化: ${absJob}`);
    return;
  }
  fs.mkdirSync(path.join(absJob, 'knowledge'), { recursive: true });
  fs.mkdirSync(path.join(absJob, 'tasks'), { recursive: true });
  fs.mkdirSync(path.join(absJob, '.control'), { recursive: true });
  const base = getGitBaseline();
  fs.writeFileSync(path.join(absJob, 'INDEX.md'), [
    '# Job Index',
    `- 协议路径: ${SKILL_DIR}`,
    `- 预设流程: ${workflow}`,
    `- 基线: ${base.label}`,
    '',
    '## 任务（Tasks）',
    '| ID | 标题 | 协议态 | 槽位 | 依赖 | 返工自 | 状态 | 简报 |',
    '|---|---|---|---|---|---|---|---|',
    '',
    '## 知识（Knowledge）',
    '- 暂无',
    ''
  ].join('\n'), 'utf8');
  fs.writeFileSync(path.join(absJob, 'decisions.md'), '# 关键决策与人工确认\n\n', 'utf8');
  fs.writeFileSync(path.join(absJob, 'ignore.txt'), '# 越权校验忽略项（每行一个路径前缀，或 *.ext 后缀）；仅用于测试/构建产生的未跟踪产物\n', 'utf8');
  fs.writeFileSync(path.join(absJob, 'run.log'), '', 'utf8');
  appendLog(absJob, 'JOB_INIT', `workflow=${workflow} baseline=${base.label}`);
  console.log(`[jobs-ctl] Job 初始化完成: ${absJob} (流程: ${workflow}, 基线: ${base.label})`);
  console.log('[jobs-ctl] 提示: 请确认 .jobs/ 已加入 .gitignore');
}

function cmdTaskInit(args) {
  if (args.includes('--force')) {
    die('普通运行路径禁止使用 --force 重置已有任务，请新建任务或使用 resume 接续');
  }
  const [jobDir, taskSlug] = args;
  if (!jobDir || !taskSlug) {
    die('用法: jobs-ctl.mjs task-init <job_dir> <Txx-slug> [--profile explore|design|exec|review] [--slot primary|executor|peer] [--rework-of <Txx>] [--parallel] [--batch <id>]');
  }
  if (!TASK_ID_RE.test(taskSlug)) {
    die(`非法 Task ID: ${taskSlug}（须匹配 ^T\\d{2,}-[A-Za-z0-9_-]+$，禁止包含路径分隔符或 ..）`);
  }

  let profile = 'explore';
  let slotArg = '';
  let reworkOf = '';
  let parallel = false;
  let batchArg = '';
  for (let i = 2; i < args.length; i++) {
    if (args[i] === '--profile' && args[i + 1]) profile = args[++i];
    else if (args[i] === '--slot' && args[i + 1]) slotArg = args[++i];
    else if (args[i] === '--rework-of' && args[i + 1]) reworkOf = args[++i];
    else if (args[i] === '--parallel') parallel = true;
    else if (args[i] === '--batch' && args[i + 1]) {
      batchArg = args[++i];
      parallel = true;
    }
  }
  if (!PROFILES[profile]) die(`未知 profile: ${profile}（可选: ${Object.keys(PROFILES).join(', ')}）`);

  const meta = PROFILES[profile];
  const slot = slotArg || meta.defaultSlot;
  if (!VALID_SLOTS.includes(slot)) die(`未知槽位: ${slot}（可选: ${VALID_SLOTS.join(', ')}）`);
  if (profile === 'review' && slot !== 'peer') die('review 协议态必须使用 peer 槽位');
  if (parallel && meta.perm !== 'readonly') die('exec 任务严禁使用 --parallel');
  const batch = parallel ? (batchArg || 'default') : '';
  if (batch && !BATCH_ID_RE.test(batch)) die(`非法 batch ID: ${batch}（仅允许字母、数字、_、-）`);

  const absJob = path.resolve(jobDir);
  if (batch && fs.existsSync(getBatchFile(absJob, batch))) {
    die(`并行批次 ${batch} 已封存，禁止继续向已封存批次追加任务，请使用新的 --batch <id>`);
  }

  const tasksDir = path.join(absJob, 'tasks');
  const taskDir = path.join(tasksDir, taskSlug);
  const ctrlDir = getControlDir(absJob, taskSlug);
  if (fs.existsSync(taskDir) || fs.existsSync(ctrlDir)) {
    die(`Task 已存在，拒绝重复初始化: ${taskSlug}（接续请用 resume，重新执行请新建 Task）`);
  }

  let parentId = '';
  if (reworkOf) {
    const parentDir = findTaskDir(tasksDir, reworkOf);
    if (!parentDir) die(`--rework-of 指向的 Task 不存在: ${reworkOf}`);
    parentId = (path.basename(parentDir).match(/^T\d+/) || [reworkOf])[0];
    const existingChild = findReworkChild(absJob, tasksDir, parentId);
    if (existingChild) {
      die(`${parentId} 已有返工子任务 ${existingChild}；--rework-of 必须指向返工链末端最新同类产出 Task，避免断链绕过熔断`);
    }
    const depth = reworkDepth(absJob, tasksDir, parentDir);
    if (depth >= REWORK_MAX) {
      appendLog(absJob, 'REWORK_FUSE', `${taskSlug} parent=${parentId} depth=${depth}`);
      console.error(`[jobs-ctl] FUSE: ${parentId} 已返工 ${depth} 轮，达到上限 ${REWORK_MAX}。停止自动返工，按 references/escalation.md 升级用户（追加 / 接受当前结果 / 终止）。`);
      process.exit(5);
    }
  }

  fs.mkdirSync(path.join(taskDir, 'tmp'), { recursive: true });
  fs.mkdirSync(ctrlDir, { recursive: true });
  writeFileAtomic(path.join(taskDir, 'brief.md'), [
    `# ${taskSlug}`,
    `- 协议态: ${profile}`,
    `- 槽位: ${slot}`,
    `- 权限: ${meta.perm}`,
    `- 隔离模式: ${meta.isolation}`,
    `- 范围: ${meta.perm === 'readonly' ? (parallel ? '仅本 Task 交付文件（并行任务不写 knowledge/）' : '仅本 Task 交付文件与 knowledge/') : '<只写路径，逗号分隔；严禁全仓；说明写到职责边界>'}`,
    '- 外部角色(role_ref): 无',
    '- 前置任务: 无',
    `- 返工自: ${parentId || '无'}`,
    '- 参考输入: 无',
    '- 目标: <一句话明确目标>',
    '- 职责边界: 做什么 / 明确不做什么',
    '- 完成判据: <可逐条核对的验收条件>',
    '- 验证命令: 无',
    ''
  ].join('\n'));

  writeFileAtomic(path.join(taskDir, 'progress.md'), `STATUS: RUNNING\n- [${nowISO()}] Task initialized (profile=${profile}, slot=${slot})\n`);
  writeFileAtomic(path.join(ctrlDir, 'resume.count'), '0');
  writeFileAtomic(path.join(ctrlDir, 'task.json'), JSON.stringify({
    taskSlug,
    profile,
    perm: meta.perm,
    isolation: meta.isolation,
    slot,
    reworkOf: parentId,
    parallel,
    batch,
    sealed: false,
    scope: [],
    briefHash: ''
  }, null, 2));

  appendLog(absJob, 'TASK_INIT', `${taskSlug} profile=${profile} slot=${slot}${parentId ? ' rework-of=' + parentId : ''}${parallel ? ' parallel=' + batch : ''}`);
  console.log(`[jobs-ctl] Task 已初始化: ${taskDir} (profile=${profile}, slot=${slot}${parentId ? ', 返工自 ' + parentId : ''}${parallel ? ', batch=' + batch : ''}；补全 brief 与 INDEX 后请运行 check-brief 封存)`);
}

// 派发前检查并一次性封存 brief：并行批次须所有成员一次联合封存，使用原子写入避免半封存卡死
function cmdCheckBrief(args) {
  const [jobDir, ...rawSlugs] = args;
  const taskSlugs = Array.from(new Set(rawSlugs));
  if (!jobDir || taskSlugs.length === 0) die('用法: jobs-ctl.mjs check-brief <job_dir> <Txx-slug> [Tyy-slug ...]');
  if (taskSlugs.length !== rawSlugs.length) die('check-brief 传入了重复的 Task ID', 4);
  const absJob = path.resolve(jobDir);
  const base = getGitBaseline();
  const rootDir = base.hasGit ? base.root : process.cwd();
  const validated = [];

  for (const taskSlug of taskSlugs) {
    const taskDir = path.join(absJob, 'tasks', taskSlug);
    const ctrlDir = getControlDir(absJob, taskSlug);
    const briefPath = path.join(taskDir, 'brief.md');
    if (!fs.existsSync(briefPath)) die(`缺少 brief.md: ${briefPath}`, 4);

    const taskMeta = readTaskMeta(absJob, taskSlug);
    if (!taskMeta) die(`缺少控制记录 .control/${taskSlug}/task.json，请先通过 task-init 创建任务`, 4);
    if (taskMeta.sealed) {
      const snapCheck = loadVerifiedSnap(ctrlDir);
      if (snapCheck.error) {
        die(`Task ${taskSlug} 处于不完整的半封存状态（${snapCheck.error}），请人工排查或新建 Task / 批次后重试`, 4);
      }
      die(`Task ${taskSlug} 已封存，禁止重复执行 check-brief 刷新快照（接续请用 resume）`, 4);
    }
    if (taskSlugs.length > 1 && !taskMeta.parallel) {
      die(`批量 check-brief 仅限 --parallel 并行任务，${taskSlug} 非并行任务`, 4);
    }

    const brief = fs.readFileSync(briefPath, 'utf8');
    const errs = [];

    for (const label of REQUIRED_SINGLE_FIELDS) {
      const cnt = countField(brief, label);
      if (cnt === 0) errs.push(`缺少必填字段「${label}」`);
      else if (cnt > 1) errs.push(`字段「${label}」重复出现 ${cnt} 次（须恰好出现一次）`);
    }

    errs.push(...checkLockedFields(brief, taskMeta));

    const profile = taskMeta.profile;
    const meta = PROFILES[profile];
    if (!meta) errs.push(`协议态非法: ${profile || '(空)'}`);

    const slot = parseField(brief, '槽位');
    if (!VALID_SLOTS.includes(slot)) {
      errs.push(`「槽位」须为单一确定值（${VALID_SLOTS.join(' / ')}），当前: ${slot || '(空)'}`);
    } else if (profile === 'review' && slot !== 'peer') {
      errs.push('review 协议态的「槽位」必须为 peer');
    }

    for (const label of ['目标', '完成判据']) {
      const v = parseField(brief, label);
      if (!v || v.startsWith('<')) errs.push(`「${label}」未填写`);
    }

    let scope = [];
    if (meta && meta.perm === 'scoped-write') {
      const rawScope = parseScopeList(parseField(brief, '范围'));
      if (rawScope.length === 0) errs.push('「范围」未填写具体路径');
      for (const s of rawScope) {
        const err = validateScopePath(s, rootDir, absJob);
        if (err) errs.push(err);
        else scope.push(norm(s));
      }
    }
    if (meta && meta.isolation === 'blind' && /(summary|progress)\.md/.test(brief)) {
      errs.push('blind 任务的 brief 不得引用任何 summary.md / progress.md（改引 output.md、需求原文或 tmp/changed.txt）');
    }
    const lines = brief.split(/\r?\n/).filter((l) => l.trim()).length;
    if (lines > 20) errs.push(`brief 共 ${lines} 行，超过 20 行（长内容写入 input.md）`);

    if (errs.length) {
      console.error(`[jobs-ctl] CHECK-BRIEF FAIL: ${taskSlug}`);
      errs.forEach((e) => console.error(`  - ${e}`));
      process.exit(4);
    }
    validated.push({ taskSlug, ctrlDir, briefPath, taskMeta, scope });
  }

  // 并行批次完整性检查：禁止向已存在/损坏的 batch 文件覆写，禁止分次部分封存
  const parallelItems = validated.filter((v) => v.taskMeta.parallel);
  let batchFile = '';
  if (parallelItems.length > 0) {
    const batches = Array.from(new Set(parallelItems.map((v) => v.taskMeta.batch)));
    if (batches.length > 1) die(`一次联合 check-brief 不能混用多个批次: ${batches.join(', ')}`, 4);
    const batch = batches[0];
    batchFile = getBatchFile(absJob, batch);
    if (fs.existsSync(batchFile)) {
      die(`并行批次控制记录已存在或已封存 (${batchFile})，禁止重复封存或覆盖；请新建 --batch`, 4);
    }
    const allMembers = listBatchMembersFromTasks(absJob, batch);
    const provided = validated.map((v) => v.taskSlug).sort();
    if (allMembers.length !== provided.length || allMembers.some((m, idx) => m !== provided[idx])) {
      die(`并行批次 ${batch} 必须一次联合封存全部已初始化成员（期望: ${allMembers.join(', ')}；实际传入: ${provided.join(', ')}）`, 4);
    }
  }

  // 备份未封存的 task.json，以便中途写入异常时回滚，避免留下永久卡死的半封存状态
  const backups = validated.map((item) => ({
    path: path.join(item.ctrlDir, 'task.json'),
    content: fs.readFileSync(path.join(item.ctrlDir, 'task.json'), 'utf8')
  }));

  try {
    for (const item of validated) {
      const sealedMeta = {
        ...item.taskMeta,
        sealed: true,
        sealedAt: nowISO(),
        scope: item.scope,
        briefHash: sha256File(item.briefPath)
      };
      writeFileAtomic(path.join(item.ctrlDir, 'task.json'), JSON.stringify(sealedMeta, null, 2));
    }

    if (parallelItems.length > 0) {
      const batch = parallelItems[0].taskMeta.batch;
      const members = validated.map((v) => v.taskSlug).sort();
      writeFileAtomic(batchFile, JSON.stringify({ batch, tasks: members, sealedAt: nowISO() }, null, 2));
    }

    const sharedSnap = captureSnapshot();
    const batchSnapExcludes = validated.flatMap((it) => [
      path.join(it.ctrlDir, 'snap-pre.json'),
      path.join(it.ctrlDir, 'snap.sha256')
    ]);
    for (const item of validated) {
      writeSealedSnapshot(item.ctrlDir, sharedSnap, batchSnapExcludes);
    }
  } catch (err) {
    for (const b of backups) {
      try { writeFileAtomic(b.path, b.content); } catch {}
    }
    if (batchFile && fs.existsSync(batchFile)) {
      try { fs.unlinkSync(batchFile); } catch {}
    }
    die(`封存写入失败，已回滚未完成状态: ${err.message}`, 4);
  }

  for (const item of validated) appendLog(absJob, 'CHECK_BRIEF_SEAL', item.taskSlug);
  console.log(`[jobs-ctl] CHECK-BRIEF PASS & SEALED: ${taskSlugs.join(', ')}（brief、范围与 snap-pre 已一次性封存）`);
}

function cmdVerify(args) {
  const syncIgnore = args.includes('--sync-ignore');
  let batchArg = '';
  const pos = [];
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--sync-ignore') continue;
    if (args[i] === '--batch' && args[i + 1]) batchArg = args[++i];
    else pos.push(args[i]);
  }
  const jobDir = pos[0];
  let slugs = pos.slice(1);
  if (!jobDir || (!slugs.length && !batchArg)) {
    die('用法: jobs-ctl.mjs verify <job_dir> <Txx-slug> [--sync-ignore] | verify <job_dir> --batch <id> [--sync-ignore]');
  }
  const absJob = path.resolve(jobDir);
  if (batchArg) {
    const bf = getBatchFile(absJob, batchArg);
    if (!fs.existsSync(bf)) die(`批次控制记录不存在: ${bf}`, 2);
    let rec;
    try { rec = JSON.parse(fs.readFileSync(bf, 'utf8')); } catch { die(`批次控制记录损坏: ${bf}`, 2); }
    if (!Array.isArray(rec.tasks) || rec.tasks.length === 0) die(`批次无成员任务: ${batchArg}`, 2);
    slugs = rec.tasks;
    return cmdVerifyBatch(absJob, slugs, syncIgnore, batchArg);
  }
  if (slugs.length > 1) return cmdVerifyBatch(absJob, slugs, syncIgnore, '');

  const taskSlug = slugs[0];
  const taskDir = path.join(absJob, 'tasks', taskSlug);
  const ctrlDir = getControlDir(absJob, taskSlug);
  const briefPath = path.join(taskDir, 'brief.md');
  const snapPrePath = path.join(ctrlDir, 'snap-pre.json');
  const snapSealPath = path.join(ctrlDir, 'snap.sha256');

  // fail-closed：控制记录缺失、未封存、哈希不匹配或 brief 被篡改直接判 exit 2，绝不回退到可写 brief
  const controlViolations = [];
  const taskMeta = readTaskMeta(absJob, taskSlug);
  if (!taskMeta) controlViolations.push(`控制记录 .control/${taskSlug}/task.json 缺失或损坏`);
  else if (taskMeta.parallel) {
    appendLog(absJob, 'VERIFY_FAIL', `${taskSlug} parallel-single-verify-rejected`);
    console.error(`[jobs-ctl] VERIFY FAIL: ${taskSlug} 属于并行批次 (${taskMeta.batch || 'default'})，禁止使用单任务 verify 绕过批级校验；请改用: jobs-ctl.mjs verify ${jobDir} --batch ${taskMeta.batch || 'default'}`);
    process.exit(2);
  } else if (!taskMeta.sealed || !taskMeta.briefHash) {
    controlViolations.push(`Task ${taskSlug} 尚未通过 check-brief 封存，拒绝 verify`);
  }

  if (!fs.existsSync(briefPath)) controlViolations.push(`缺少 brief.md: ${briefPath}`);
  else if (taskMeta && taskMeta.sealed) {
    const curBriefHash = sha256File(briefPath);
    if (curBriefHash !== taskMeta.briefHash) {
      controlViolations.push('brief.md 封存后被篡改（内容哈希与控制记录不匹配）');
    }
    controlViolations.push(...checkLockedFields(fs.readFileSync(briefPath, 'utf8'), taskMeta));
  }

  const loadedSnap = loadVerifiedSnap(ctrlDir);
  let snapPre = null;
  if (loadedSnap.error) controlViolations.push(loadedSnap.error);
  else snapPre = loadedSnap.snap;

  if (controlViolations.length) {
    appendLog(absJob, 'VERIFY_FAIL', `${taskSlug} control=${controlViolations.length}`);
    console.error('[jobs-ctl] VERIFY FAIL (fail-closed): 门禁控制记录异常或被篡改！');
    controlViolations.forEach((v) => console.error(`  - [控制面] ${v}`));
    process.exit(2);
  }

  const profile = taskMeta.profile;
  const perm = taskMeta.perm;
  const allowed = Array.isArray(taskMeta.scope) ? taskMeta.scope : [];

  // 结果完整性：summary.md 存在、STATUS 合法、BLOCKED 带类型、review DONE 带 VERDICT、非 exec DONE 带非空 output.md
  const problems = [];
  const sum = readStatusFile(path.join(taskDir, 'summary.md'));
  if (!sum) problems.push('summary.md 缺失（子智能体未完成或中断）');
  else {
    if (!sum.status || sum.status === 'RUNNING') problems.push('summary.md 缺少合法 STATUS（DONE|PARTIAL|BLOCKED）');
    if (sum.status === 'BLOCKED' && !sum.type) problems.push('BLOCKED 必须带类型：BLOCKED(超范围|设计缺口|前提不成立|需确认)');
    if (profile === 'review' && sum.status === 'DONE' && !sum.verdict) problems.push('review 的 summary.md 缺少 VERDICT: PASS|REJECT');
    if (sum.status === 'DONE' && ['explore', 'design', 'review'].includes(profile)) {
      const outputPath = path.join(taskDir, 'output.md');
      if (!fs.existsSync(outputPath) || !fs.readFileSync(outputPath, 'utf8').trim()) {
        problems.push(`${profile} 任务 STATUS=DONE 时必须产出非空 output.md`);
      }
    }
  }
  const statusText = sum && sum.status ? `${sum.status}${sum.type ? '(' + sum.type + ')' : ''}` : 'UNKNOWN';
  const verdictText = sum && sum.verdict ? sum.verdict : '-';

  const snapPost = captureSnapshot();
  const failProblems = () => {
    console.error(`[jobs-ctl] VERIFY RESULT-INVALID: ${taskSlug}`);
    problems.forEach((p) => console.error(`  - ${p}`));
    process.exit(3);
  };

  if (!snapPre.hasGit || !snapPost.hasGit) {
    appendLog(absJob, 'VERIFY_NOGIT', `${taskSlug} status=${statusText}`);
    if (problems.length) failProblems();
    console.log(`[jobs-ctl] VERIFY PASS (DEGRADED: no-git，未做工作区与完整控制面防篡改检查，高风险 exec 请使用 Git 或宿主沙箱): ${taskSlug} | ${profile} | STATUS=${statusText} | VERDICT=${verdictText}`);
    return;
  }

  const gitViolations = [];
  if ((snapPre.head && snapPost.head && snapPre.head !== snapPost.head) ||
      (snapPre.branch && snapPost.branch && snapPre.branch !== snapPost.branch)) {
    gitViolations.push(`Git HEAD/分支发生非预期变更（派发前 ${snapPre.head}@${snapPre.branch} -> 当前 ${snapPost.head}@${snapPost.branch}）`);
  }

  const root = snapPost.root;
  const rel = (p) => norm(path.relative(root, p));
  const forbiddenRoots = getForbiddenRoots(root, absJob);

  // verify 阶段再次执行硬性 scope denylist 校验，防止绕过 check-brief
  if (perm === 'scoped-write') {
    for (const s of allowed) {
      if (isForbiddenPath(s, forbiddenRoots)) {
        gitViolations.push(`封存范围包含受保护/不可观察目录（denylist 拦截）: ${s}`);
      }
    }
  }

  if (syncIgnore) {
    const syncRes = syncSnapFilesStrict(ctrlDir, [path.join(absJob, 'ignore.txt')]);
    if (!syncRes.ok) die(`同步 ignore.txt 快照失败: ${syncRes.error}`, 2);
    snapPre = JSON.parse(fs.readFileSync(snapPrePath, 'utf8'));
  }

  const runLogRel = rel(path.join(absJob, 'run.log'));
  const ignoreSnapRels = new Set([rel(snapPrePath), rel(snapSealPath)]);
  const taskRel = rel(taskDir);
  const knowRel = rel(path.join(absJob, 'knowledge'));
  const ignore = loadIgnore(absJob);
  const changed = [];

  for (const k of new Set([...Object.keys(snapPre.files), ...Object.keys(snapPost.files)])) {
    if (k === runLogRel || ignoreSnapRels.has(k)) continue;
    const preVal = snapPre.files[k];
    const postVal = snapPost.files[k];
    if (preVal === postVal) continue;
    if (isAllowedTaskWrite(k, taskRel)) continue;
    if (isUnderAllowedScope(k, [knowRel])) continue;
    if (matchesIgnore(k, ignore) && isUntrackedOrAbsent(preVal) && isUntrackedOrAbsent(postVal)) continue;
    changed.push(k);
  }
  changed.sort();
  fs.writeFileSync(path.join(taskDir, 'tmp', 'changed.txt'), changed.join('\n') + (changed.length ? '\n' : ''), 'utf8');

  const violations = changed.filter((f) => {
    if (isForbiddenPath(f, forbiddenRoots)) return true;
    return perm === 'scoped-write' ? !isUnderAllowedScope(f, allowed) : true;
  });
  const totalViolations = gitViolations.length + violations.length;
  if (totalViolations) {
    appendLog(absJob, 'VERIFY_FAIL', `${taskSlug} violations=${totalViolations}`);
    console.error('[jobs-ctl] VERIFY FAIL: 检测到越权或非法变更！');
    gitViolations.forEach((v) => console.error(`  - [Git/Denylist] ${v}`));
    violations.forEach((v) => {
      const reason = isForbiddenPath(v, forbiddenRoots)
        ? '受保护/协议目录禁止通过 exec 范围写入'
        : perm === 'readonly' ? 'readonly 模式下禁止改动' : '超出封存范围';
      console.error(`  - ${v} (${reason})`);
    });
    console.error(`  若确为未跟踪的测试/构建产物：把路径前缀追加到 ${path.join(absJob, 'ignore.txt')} 后运行 verify --sync-ignore 重验；已跟踪文件、.jobs/ 或 .control/ 篡改及 HEAD 变更不可静默豁免，按 references/escalation.md 呈报用户（调度者不自行 checkout）。`);
    if (problems.length) problems.forEach((p) => console.error(`  - 另: ${p}`));
    process.exit(2);
  }
  if (problems.length) failProblems();

  appendLog(absJob, 'VERIFY_PASS', `${taskSlug} status=${statusText} changed=${changed.length}`);
  console.log(`[jobs-ctl] VERIFY PASS: ${taskSlug} | ${profile} | 变更=${changed.length} | STATUS=${statusText} | VERDICT=${verdictText}${changed.length ? ' | 清单=tmp/changed.txt' : ''}`);
}

function cmdVerifyBatch(absJob, rawSlugs, syncIgnore, expectedBatch) {
  const taskSlugs = Array.from(new Set(rawSlugs)).sort();
  const controlViolations = [];
  if (taskSlugs.length !== rawSlugs.length) controlViolations.push('批级验权传入了重复的 Task ID');
  const items = [];
  let commonBatch = expectedBatch || '';

  for (const taskSlug of taskSlugs) {
    const taskDir = path.join(absJob, 'tasks', taskSlug);
    const ctrlDir = getControlDir(absJob, taskSlug);
    const briefPath = path.join(taskDir, 'brief.md');
    const snapPrePath = path.join(ctrlDir, 'snap-pre.json');
    const snapSealPath = path.join(ctrlDir, 'snap.sha256');
    const taskMeta = readTaskMeta(absJob, taskSlug);

    if (!taskMeta) { controlViolations.push(`${taskSlug}: 控制记录缺失或损坏`); continue; }
    if (!taskMeta.sealed || !taskMeta.briefHash) controlViolations.push(`${taskSlug}: 尚未通过 check-brief 封存`);
    if (!taskMeta.parallel) controlViolations.push(`${taskSlug}: 非 --parallel 并行任务，禁止批级验权`);
    if (!commonBatch) commonBatch = taskMeta.batch || '';
    else if (taskMeta.batch !== commonBatch) controlViolations.push(`${taskSlug}: 不属于同一并行批次 (${commonBatch})`);

    if (!fs.existsSync(briefPath)) controlViolations.push(`${taskSlug}: 缺少 brief.md`);
    else if (taskMeta.sealed) {
      if (sha256File(briefPath) !== taskMeta.briefHash) controlViolations.push(`${taskSlug}: brief.md 封存后被篡改`);
      checkLockedFields(fs.readFileSync(briefPath, 'utf8'), taskMeta).forEach((e) => controlViolations.push(`${taskSlug}: ${e}`));
    }

    const loaded = loadVerifiedSnap(ctrlDir);
    let snapPre = null;
    if (loaded.error) controlViolations.push(`${taskSlug}: ${loaded.error}`);
    else snapPre = loaded.snap;
    items.push({ taskSlug, taskDir, ctrlDir, taskMeta, snapPre, snapPrePath, snapSealPath });
  }

  // 交叉核对 .control/batches/<batch>.json 与 .control/*/task.json 完整成员集合
  if (commonBatch) {
    const bf = getBatchFile(absJob, commonBatch);
    if (!fs.existsSync(bf)) {
      controlViolations.push(`批次控制记录缺失: .control/batches/${commonBatch}.json`);
    } else {
      let rec = null;
      try { rec = JSON.parse(fs.readFileSync(bf, 'utf8')); } catch { controlViolations.push(`批次控制记录损坏: .control/batches/${commonBatch}.json`); }
      if (rec) {
        const recMembers = Array.isArray(rec.tasks) ? Array.from(new Set(rec.tasks)).sort() : [];
        const metaMembers = listBatchMembersFromTasks(absJob, commonBatch);
        if (recMembers.length !== metaMembers.length || recMembers.some((m, i) => m !== metaMembers[i])) {
          controlViolations.push(`批次记录成员 (${recMembers.join(',')}) 与 task.json 成员 (${metaMembers.join(',')}) 不一致`);
        }
        if (recMembers.length !== taskSlugs.length || recMembers.some((m, i) => m !== taskSlugs[i])) {
          controlViolations.push(`批级验权必须覆盖完整批次成员（期望: ${recMembers.join(', ')}；实际: ${taskSlugs.join(', ')}）`);
        }
      }
    }
  } else {
    controlViolations.push('无法确定并行批次 ID');
  }

  // 显式校验批内所有成员快照同源（相同 hasGit / root / head / branch / 基线文件映射）
  if (controlViolations.length === 0 && items.length > 1) {
    const baseSnap = items[0].snapPre;
    const root = baseSnap.hasGit ? baseSnap.root : '';
    const rel = (p) => (root ? norm(path.relative(root, p)) : p);
    const ignoreSnapRels = new Set(items.flatMap((it) => [rel(it.snapPrePath), rel(it.snapSealPath)]));
    for (let i = 1; i < items.length; i++) {
      const mismatch = snapshotsMatchBaseline(baseSnap, items[i].snapPre, ignoreSnapRels);
      if (mismatch) {
        controlViolations.push(`批内快照基线不同源 (${items[0].taskSlug} vs ${items[i].taskSlug}): ${mismatch}`);
      }
    }
  }

  if (controlViolations.length) {
    appendLog(absJob, 'VERIFY_BATCH_FAIL', `${taskSlugs.join(',')} control=${controlViolations.length}`);
    console.error('[jobs-ctl] VERIFY-BATCH FAIL (fail-closed): 门禁控制记录异常、成员不完整或快照不同源！');
    controlViolations.forEach((v) => console.error(`  - [控制面] ${v}`));
    process.exit(2);
  }

  // 1) 逐个校验产物完整性（summary.md / output.md / VERDICT）
  const problems = [];
  const summaryLines = [];
  for (const it of items) {
    const sum = readStatusFile(path.join(it.taskDir, 'summary.md'));
    const profile = it.taskMeta.profile;
    if (!sum) problems.push(`${it.taskSlug}: summary.md 缺失`);
    else {
      if (!sum.status || sum.status === 'RUNNING') problems.push(`${it.taskSlug}: summary.md 缺少合法 STATUS`);
      if (sum.status === 'BLOCKED' && !sum.type) problems.push(`${it.taskSlug}: BLOCKED 必须带类型`);
      if (profile === 'review' && sum.status === 'DONE' && !sum.verdict) problems.push(`${it.taskSlug}: review 缺少 VERDICT`);
      if (sum.status === 'DONE' && ['explore', 'design', 'review'].includes(profile)) {
        const outP = path.join(it.taskDir, 'output.md');
        if (!fs.existsSync(outP) || !fs.readFileSync(outP, 'utf8').trim()) {
          problems.push(`${it.taskSlug}: ${profile} STATUS=DONE 时必须产出非空 output.md`);
        }
      }
    }
    const st = sum && sum.status ? `${sum.status}${sum.type ? '(' + sum.type + ')' : ''}` : 'UNKNOWN';
    const vd = sum && sum.verdict ? sum.verdict : '-';
    summaryLines.push(`${it.taskSlug}=${st}${vd !== '-' ? '/' + vd : ''}`);
  }

  const baseSnap = items[0].snapPre;
  const snapPost = captureSnapshot();
  if (!baseSnap.hasGit || !snapPost.hasGit) {
    appendLog(absJob, 'VERIFY_BATCH_NOGIT', summaryLines.join(' '));
    if (problems.length) {
      console.error('[jobs-ctl] VERIFY-BATCH RESULT-INVALID:');
      problems.forEach((p) => console.error(`  - ${p}`));
      process.exit(3);
    }
    console.log(`[jobs-ctl] VERIFY-BATCH PASS (DEGRADED: no-git，未做工作区与完整控制面防篡改检查): ${summaryLines.join(' | ')}`);
    return;
  }

  const gitViolations = [];
  if ((baseSnap.head && snapPost.head && baseSnap.head !== snapPost.head) ||
      (baseSnap.branch && snapPost.branch && baseSnap.branch !== snapPost.branch)) {
    gitViolations.push(`Git HEAD/分支发生非预期变更（派发前 ${baseSnap.head}@${baseSnap.branch} -> 当前 ${snapPost.head}@${snapPost.branch}）`);
  }

  const root = snapPost.root;
  const rel = (p) => norm(path.relative(root, p));
  const batchSnapExcludes = items.flatMap((it) => [it.snapPrePath, it.snapSealPath]);
  if (syncIgnore) {
    for (const it of items) {
      const syncRes = syncSnapFilesStrict(it.ctrlDir, [path.join(absJob, 'ignore.txt')], batchSnapExcludes);
      if (!syncRes.ok) die(`同步 ignore.txt 快照失败 (${it.taskSlug}): ${syncRes.error}`, 2);
    }
  }
  const snapPre = JSON.parse(fs.readFileSync(items[0].snapPrePath, 'utf8'));

  const runLogRel = rel(path.join(absJob, 'run.log'));
  const ignoreSnapFiles = new Set(batchSnapExcludes.map((p) => rel(p)));
  const allowedTaskRels = items.map((it) => rel(it.taskDir));
  const knowRel = rel(path.join(absJob, 'knowledge'));
  const ignore = loadIgnore(absJob);
  const violations = [];

  for (const k of new Set([...Object.keys(snapPre.files), ...Object.keys(snapPost.files)])) {
    if (k === runLogRel || ignoreSnapFiles.has(k)) continue;
    const preVal = snapPre.files[k];
    const postVal = snapPost.files[k];
    if (preVal === postVal) continue;
    if (allowedTaskRels.some((tRel) => isAllowedTaskWrite(k, tRel))) continue;
    if (matchesIgnore(k, ignore) && isUntrackedOrAbsent(preVal) && isUntrackedOrAbsent(postVal)) continue;
    violations.push(k);
  }
  violations.sort();

  if (gitViolations.length || violations.length) {
    appendLog(absJob, 'VERIFY_BATCH_FAIL', `${taskSlugs.join(',')} violations=${gitViolations.length + violations.length}`);
    console.error('[jobs-ctl] VERIFY-BATCH FAIL: 检测到越权或非法变更！');
    gitViolations.forEach((v) => console.error(`  - [Git 历史] ${v}`));
    violations.forEach((v) => {
      const reason = isUnderAllowedScope(v, [knowRel])
        ? '并行任务禁止写入 knowledge/（请写入各自 output.md，由汇合任务统一沉淀）'
        : '并行只读批次禁止改动';
      console.error(`  - ${v} (${reason})`);
    });
    if (problems.length) problems.forEach((p) => console.error(`  - 另: ${p}`));
    process.exit(2);
  }

  if (problems.length) {
    console.error('[jobs-ctl] VERIFY-BATCH RESULT-INVALID:');
    problems.forEach((p) => console.error(`  - ${p}`));
    process.exit(3);
  }

  appendLog(absJob, 'VERIFY_BATCH_PASS', summaryLines.join(' '));
  console.log(`[jobs-ctl] VERIFY-BATCH PASS: ${summaryLines.join(' | ')}`);
}

function cmdResume(args) {
  const [jobDir, taskSlug] = args;
  if (!jobDir || !taskSlug) die('用法: jobs-ctl.mjs resume <job_dir> <Txx-slug>');
  const absJob = path.resolve(jobDir);
  const taskDir = path.join(absJob, 'tasks', taskSlug);
  const ctrlDir = getControlDir(absJob, taskSlug);
  if (!fs.existsSync(taskDir) || !fs.existsSync(ctrlDir)) die(`Task 或控制目录不存在: ${taskSlug}`, 2);

  // 预检：修改 resume.count 之前先验证控制记录、封存状态与全部待同步快照完整性
  const meta = readTaskMeta(absJob, taskSlug);
  if (!meta || !meta.sealed) die(`Task ${taskSlug} 控制记录缺失或尚未封存，拒绝接续`, 2);

  let members = [taskSlug];
  if (meta.parallel && meta.batch) {
    const bf = getBatchFile(absJob, meta.batch);
    if (!fs.existsSync(bf)) die(`并行批次控制记录缺失: ${bf}`, 2);
    let rec;
    try { rec = JSON.parse(fs.readFileSync(bf, 'utf8')); } catch { die(`并行批次控制记录损坏: ${bf}`, 2); }
    const recMembers = Array.isArray(rec.tasks) ? Array.from(new Set(rec.tasks)).sort() : [];
    const metaMembers = listBatchMembersFromTasks(absJob, meta.batch);
    if (recMembers.length === 0 || recMembers.length !== metaMembers.length || recMembers.some((m, i) => m !== metaMembers[i])) {
      die(`并行批次 ${meta.batch} 成员记录不一致，拒绝接续`, 2);
    }
    members = recMembers;
  }

  const loadedTargets = [];
  for (const m of members) {
    const mMeta = readTaskMeta(absJob, m);
    if (!mMeta || !mMeta.sealed) die(`成员 ${m} 控制记录缺失或尚未封存，拒绝接续`, 2);
    const mCtrl = getControlDir(absJob, m);
    const loaded = loadVerifiedSnap(mCtrl);
    if (loaded.error) die(`成员 ${m} 快照校验失败，拒绝接续: ${loaded.error}`, 2);
    loadedTargets.push({ slug: m, ctrlDir: mCtrl, snap: loaded.snap });
  }

  const f = path.join(ctrlDir, 'resume.count');
  const n = readCount(f);
  if (n >= RESUME_MAX) {
    appendLog(absJob, 'RESUME_FUSE', `${taskSlug} count=${n}`);
    console.error(`[jobs-ctl] FUSE: ${taskSlug} 已接续 ${n} 次仍未完成，停止派发，读取 progress.md / summary.md 向用户汇报卡点。`);
    process.exit(5);
  }

  const batchSnapExcludes = members.flatMap((m) => [
    path.join(getControlDir(absJob, m), 'snap-pre.json'),
    path.join(getControlDir(absJob, m), 'snap.sha256')
  ]);

  const prevCountText = fs.existsSync(f) ? fs.readFileSync(f, 'utf8') : '0';
  try {
    writeFileAtomic(f, String(n + 1));
    for (const t of loadedTargets) {
      const res = syncSnapFilesStrict(t.ctrlDir, [f], batchSnapExcludes);
      if (!res.ok) throw new Error(`${t.slug}: ${res.error}`);
    }
  } catch (err) {
    try { writeFileAtomic(f, prevCountText); } catch {}
    die(`接续计数或快照同步失败，已中止: ${err.message}`, 2);
  }

  appendLog(absJob, 'RESUME', `${taskSlug} ${n + 1}/${RESUME_MAX}`);
  console.log(`[jobs-ctl] RESUME ${n + 1}/${RESUME_MAX}: ${taskSlug}（沿用原目录与已封存快照，派发新实例并在追加约束注明「接续」）`);
}

function cmdStatus(args) {
  const [jobDir] = args;
  if (!jobDir) die('用法: jobs-ctl.mjs status <job_dir>');
  const absJob = path.resolve(jobDir);
  const tasksDir = path.join(absJob, 'tasks');
  if (!fs.existsSync(tasksDir)) die(`无效 Job 目录: ${absJob}`);
  console.log(`Job: ${absJob}（返工上限 ${REWORK_MAX}，接续上限 ${RESUME_MAX}）`);
  const dirs = fs.readdirSync(tasksDir).sort().filter((d) => fs.statSync(path.join(tasksDir, d)).isDirectory());
  if (!dirs.length) return console.log('  (暂无 Task)');
  const open = [];
  for (const d of dirs) {
    const tDir = path.join(tasksDir, d);
    const ctrlDir = getControlDir(absJob, d);
    const brief = fs.existsSync(path.join(tDir, 'brief.md')) ? fs.readFileSync(path.join(tDir, 'brief.md'), 'utf8') : '';
    const meta = readTaskMeta(absJob, d);
    const sum = readStatusFile(path.join(tDir, 'summary.md'));
    const prog = readStatusFile(path.join(tDir, 'progress.md'));
    const src = sum ? 'summary.md' : prog ? 'progress.md' : 'none';
    const cur = sum || prog;
    const rawStatus = cur && cur.status ? cur.status : 'UNKNOWN';
    const status = cur && cur.status ? `${cur.status}${cur.type ? '(' + cur.type + ')' : ''}` : 'UNKNOWN';
    const resume = readCount(path.join(ctrlDir, 'resume.count'));
    const prof = (meta && meta.profile) || parseField(brief, '协议态') || '?';
    console.log(`  - ${d}: ${prof} ${status} | VERDICT=${sum && sum.verdict ? sum.verdict : '-'} | rework=${reworkDepth(absJob, tasksDir, tDir)} | resume=${resume} (from ${src})`);
    if (!sum || ['RUNNING', 'PARTIAL', 'BLOCKED', 'UNKNOWN'].includes(rawStatus)) open.push(d);
  }
  if (open.length) console.log(`未完成/待处理: ${open.join(', ')}`);
}

function cmdLint() {
  const required = [
    'SKILL.md', 'protocol/worker.md', 'references/composition.md', 'references/escalation.md',
    'workflows/full-cycle.md', 'workflows/plan-review.md', 'workflows/exec-verify.md', 'workflows/diagnose-fix.md', 'workflows/council.md',
    'maint/authoring.md', 'maint/design-notes.md', 'maint/dry-run.md',
    'slots/jobs-primary.md', 'slots/jobs-peer.md', 'slots/jobs-executor.md',
    'scripts/jobs-ctl.mjs', 'scripts/jobs-ctl.test.mjs'
  ];
  const read = (rel) => fs.readFileSync(path.join(SKILL_DIR, rel), 'utf8');
  const errs = required.filter((r) => !fs.existsSync(path.join(SKILL_DIR, r))).map((r) => `缺少文件: ${r}`);
  if (errs.length) die(errs.join('; '));
  const skill = read('SKILL.md');
  if (!skill.startsWith('---\n') || !skill.includes('\nname: jobs\n')) errs.push('SKILL.md 缺少合法 frontmatter (name: jobs)');
  if (!/\ndisable-model-invocation:\s*true\n/.test(skill)) errs.push('SKILL.md 缺少 disable-model-invocation: true（仅手动激活）');
  const workerLines = read('protocol/worker.md').split('\n').length;
  if (workerLines > 80) errs.push(`protocol/worker.md 共 ${workerLines} 行，超过 80 行上限（会被烘焙进每个槽位）`);
  for (const s of ['primary', 'peer', 'executor']) {
    const t = read(`slots/jobs-${s}.md`);
    if (!t.includes('<!-- WORKER_PROTOCOL_START -->') || !t.includes('<!-- WORKER_PROTOCOL_END -->')) errs.push(`slots/jobs-${s}.md 缺少 WORKER_PROTOCOL 占位标记`);
    if (!/^tools:/m.test(t)) errs.push(`slots/jobs-${s}.md 缺少 tools 声明`);
    if (s === 'peer' && /^tools:.*\bEdit\b/m.test(t)) errs.push('slots/jobs-peer.md 的 tools 不得包含 Edit');
  }
  const header = '| 阶段 | 协议态（默认槽位） | 读 | 写 | 返回/事件 -> 下一步 | 计数与上限 | 耗尽去向 |';
  for (const wf of fs.readdirSync(path.join(SKILL_DIR, 'workflows'))) {
    if (!read(`workflows/${wf}`).includes(header)) errs.push(`workflows/${wf} 缺少标准 7 列状态转移表头`);
  }
  if (errs.length) die(errs.join('\n  - '));
  console.log(`[jobs-ctl] LINT PASS: ${SKILL_DIR}（${required.length} 个核心文件完整）`);
}

const [cmd, ...rest] = process.argv.slice(2);
const COMMANDS = { install: cmdInstall, init: cmdInit, 'task-init': cmdTaskInit, 'check-brief': cmdCheckBrief, verify: cmdVerify, resume: cmdResume, status: cmdStatus, lint: cmdLint };
if (COMMANDS[cmd]) COMMANDS[cmd](rest);
else {
  console.log(`用法: jobs-ctl.mjs <${Object.keys(COMMANDS).join('|')}> [args]`);
  process.exit(cmd ? 1 : 0);
}
