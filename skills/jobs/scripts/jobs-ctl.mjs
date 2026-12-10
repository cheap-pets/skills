#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { execSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const SKILL_DIR = path.resolve(__dirname, '..');

const DEFAULT_IGNORE_PREFIXES = [
  '.jobs/', '.git/', 'node_modules/', 'dist/', 'build/', 'coverage/',
  '.next/', '.nuxt/', '.turbo/', '.cache/', '.vite/'
];

const PROFILES = {
  explore: { perm: 'readonly', isolation: 'inherit', slot: 'executor | primary' },
  design:  { perm: 'readonly', isolation: 'inherit', slot: 'primary' },
  exec:    { perm: 'scoped-write', isolation: 'inherit', slot: 'primary | executor' },
  review:  { perm: 'readonly', isolation: 'blind', slot: 'peer' }
};

function die(msg, code = 1) {
  console.error(`[jobs-ctl] ERROR: ${msg}`);
  process.exit(code);
}

function nowISO() {
  return new Date().toISOString();
}

function appendLog(jobDir, event, detail = '') {
  const logPath = path.join(jobDir, 'run.log');
  const line = `[${nowISO()}] ${event}${detail ? ' | ' + detail : ''}\n`;
  if (fs.existsSync(jobDir)) {
    fs.appendFileSync(logPath, line, 'utf8');
  }
}

function tryGit(cmd, cwd = process.cwd()) {
  try {
    return execSync(cmd, { cwd, stdio: ['ignore', 'pipe', 'ignore'], encoding: 'utf8' }).trim();
  } catch {
    return null;
  }
}

function getGitBaseline(cwd = process.cwd()) {
  const root = tryGit('git rev-parse --show-toplevel', cwd);
  if (!root) return { hasGit: false, label: 'no-git' };
  const hash = tryGit('git rev-parse --short HEAD', root) || 'HEAD';
  const branch = tryGit('git rev-parse --abbrev-ref HEAD', root) || 'detached';
  return { hasGit: true, root, label: `${hash} @ ${branch}` };
}

function isIgnoredPath(relPath) {
  const norm = relPath.replace(/\\/g, '/');
  if (norm.endsWith('.tsbuildinfo')) return true;
  return DEFAULT_IGNORE_PREFIXES.some((p) => norm === p.slice(0, -1) || norm.startsWith(p));
}

function captureSnapshot(cwd = process.cwd()) {
  const base = getGitBaseline(cwd);
  if (!base.hasGit) return { hasGit: false, files: {} };
  const raw = tryGit('git status --porcelain -uall', base.root) || '';
  const files = {};
  for (const line of raw.split('\n')) {
    if (!line.trim()) continue;
    const status = line.slice(0, 2);
    let filePath = line.slice(3).trim();
    if (filePath.includes(' -> ')) filePath = filePath.split(' -> ').pop().trim();
    filePath = filePath.replace(/^"|"$/g, '');
    if (isIgnoredPath(filePath)) continue;
    const abs = path.join(base.root, filePath);
    let hash = 'MISSING';
    if (fs.existsSync(abs) && fs.statSync(abs).isFile()) {
      hash = tryGit(`git hash-object "${abs}"`, base.root) || 'EXISTS';
    }
    files[filePath] = `${status}:${hash}`;
  }
  return { hasGit: true, root: base.root, files };
}

function cmdInstall(args) {
  let targetDir = process.env.JOBS_AGENTS_DIR || '';
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--target' && args[i + 1]) targetDir = args[++i];
  }
  if (!targetDir) {
    die('请通过 --target <subagents_dir> 或环境变量 JOBS_AGENTS_DIR 指定安装目标目录');
  }
  const workerPath = path.join(SKILL_DIR, 'protocol', 'worker.md');
  if (!fs.existsSync(workerPath)) die(`缺少协议文件: ${workerPath}`);
  const workerBody = fs.readFileSync(workerPath, 'utf8').trim();

  fs.mkdirSync(targetDir, { recursive: true });
  const slotsDir = path.join(SKILL_DIR, 'slots');
  const slotFiles = fs.readdirSync(slotsDir).filter((f) => f.endsWith('.md'));

  for (const file of slotFiles) {
    const src = fs.readFileSync(path.join(slotsDir, file), 'utf8');
    const baked = src.replace(
      /<!-- WORKER_PROTOCOL_START -->[\s\S]*?<!-- WORKER_PROTOCOL_END -->/,
      `<!-- WORKER_PROTOCOL_START -->\n${workerBody}\n<!-- WORKER_PROTOCOL_END -->`
    );
    const dest = path.join(targetDir, file);
    fs.writeFileSync(dest, baked, 'utf8');
    console.log(`[jobs-ctl] 已烘焙并安装槽位: ${dest}`);
  }
}

function cmdInit(args) {
  const jobDir = args[0];
  if (!jobDir) die('用法: jobs-ctl.mjs init <job_dir> [--workflow <preset>]');

  let workflow = 'ad-hoc';
  for (let i = 1; i < args.length; i++) {
    if (args[i] === '--workflow' && args[i + 1]) workflow = args[++i];
  }
  if (workflow !== 'ad-hoc') {
    const wfPath = path.join(SKILL_DIR, 'workflows', `${workflow}.md`);
    if (!fs.existsSync(wfPath)) {
      die(`未知预设流程: ${workflow}（请检查 workflows/ 目录）`);
    }
  }

  const absJob = path.resolve(jobDir);
  if (fs.existsSync(path.join(absJob, 'INDEX.md'))) {
    console.log(`[jobs-ctl] Job 已存在，跳过初始化: ${absJob}`);
    return;
  }
  fs.mkdirSync(path.join(absJob, 'knowledge'), { recursive: true });
  fs.mkdirSync(path.join(absJob, 'tasks'), { recursive: true });

  const base = getGitBaseline();
  const indexContent = [
    `# Job Index`,
    `- 协议路径: ${SKILL_DIR}`,
    `- 预设流程: ${workflow}`,
    `- 基线: ${base.label}`,
    `- 默认槽位: primary`,
    ``,
    `## 任务（Tasks）`,
    `| ID | 标题 | 协议态 | 槽位 | 依赖 | 状态 | 简报 |`,
    `|---|---|---|---|---|---|---|`,
    ``,
    `## 知识（Knowledge）`,
    `- 暂无`,
    ``
  ].join('\n');

  fs.writeFileSync(path.join(absJob, 'INDEX.md'), indexContent, 'utf8');
  fs.writeFileSync(path.join(absJob, 'decisions.md'), `# 关键决策与人工确认\n\n`, 'utf8');
  fs.writeFileSync(path.join(absJob, 'run.log'), '', 'utf8');
  appendLog(absJob, 'JOB_INIT', `workflow=${workflow} baseline=${base.label}`);
  console.log(`[jobs-ctl] Job 初始化完成: ${absJob} (流程: ${workflow}, 基线: ${base.label})`);
  console.log(`[jobs-ctl] 提示: 请确认 .jobs/ 已加入 .gitignore`);
}

function cmdTaskInit(args) {
  const jobDir = args[0];
  const taskSlug = args[1];
  if (!jobDir || !taskSlug) die('用法: jobs-ctl.mjs task-init <job_dir> <Txx-slug> [--profile explore|design|exec|review]');

  let profile = 'explore';
  for (let i = 2; i < args.length; i++) {
    if (args[i] === '--profile' && args[i + 1]) profile = args[++i];
  }
  if (!PROFILES[profile]) die(`未知 profile: ${profile}（可选: ${Object.keys(PROFILES).join(', ')}）`);

  const absJob = path.resolve(jobDir);
  const taskDir = path.join(absJob, 'tasks', taskSlug);
  fs.mkdirSync(path.join(taskDir, 'tmp'), { recursive: true });

  const meta = PROFILES[profile];
  const briefPath = path.join(taskDir, 'brief.md');
  if (!fs.existsSync(briefPath)) {
    const brief = [
      `# ${taskSlug}`,
      `- 协议态: ${profile}`,
      `- 槽位: ${meta.slot}`,
      `- 权限: ${meta.perm}`,
      `- 隔离模式: ${meta.isolation}`,
      `- 范围: ${meta.perm === 'readonly' ? '仅本 Task 目录与新建 knowledge/' : '<请填写具体允许修改的文件或目录，严禁写全仓>'}`,
      `- 外部角色(role_ref): 无`,
      `- 前置任务: 无`,
      `- 目标: <一句话明确目标>`,
      `- 职责边界: 做什么 / 明确不做什么`,
      `- 完成判据: <可逐条核对的验收条件>`,
      `- 验证命令: 无`,
      ``
    ].join('\n');
    fs.writeFileSync(briefPath, brief, 'utf8');
  }

  const progressPath = path.join(taskDir, 'progress.md');
  if (!fs.existsSync(progressPath)) {
    fs.writeFileSync(progressPath, `STATUS: RUNNING\n- [${nowISO()}] Task initialized (profile=${profile})\n`, 'utf8');
  }

  const snap = captureSnapshot();
  fs.writeFileSync(path.join(taskDir, 'tmp', 'snap-pre.json'), JSON.stringify(snap, null, 2), 'utf8');
  appendLog(absJob, 'TASK_INIT', `${taskSlug} profile=${profile}`);
  console.log(`[jobs-ctl] Task 已初始化: ${taskDir} (profile=${profile}, snap-pre 已采集)`);
}

function parseField(content, label) {
  const re = new RegExp(`^-\\s*${label}\\s*:\\s*(.+)$`, 'm');
  const m = content.match(re);
  return m ? m[1].trim() : '';
}

function parseScopeList(scopeStr) {
  if (!scopeStr || scopeStr.startsWith('<')) return [];
  return scopeStr
    .split(/[,，、;；\s]+/)
    .map((s) => s.trim().replace(/^`|`$/g, '').replace(/\\/g, '/'))
    .filter(Boolean);
}

function isUnderAllowedScope(relPath, allowedList) {
  const norm = relPath.replace(/\\/g, '/');
  return allowedList.some((scope) => {
    const clean = scope.replace(/\/+$/, '');
    return norm === clean || norm.startsWith(clean + '/');
  });
}

function cmdVerify(args) {
  const jobDir = args[0];
  const taskSlug = args[1];
  if (!jobDir || !taskSlug) die('用法: jobs-ctl.mjs verify <job_dir> <Txx-slug>');

  const absJob = path.resolve(jobDir);
  const taskDir = path.join(absJob, 'tasks', taskSlug);
  const briefPath = path.join(taskDir, 'brief.md');
  const snapPrePath = path.join(taskDir, 'tmp', 'snap-pre.json');
  if (!fs.existsSync(briefPath)) die(`缺少 brief.md: ${briefPath}`);

  const brief = fs.readFileSync(briefPath, 'utf8');
  const perm = parseField(brief, '权限') || 'readonly';
  const scopeRaw = parseField(brief, '范围');
  const allowedScopes = parseScopeList(scopeRaw);

  const summaryPath = path.join(taskDir, 'summary.md');
  const hasSummary = fs.existsSync(summaryPath);
  let statusLine = 'UNKNOWN';
  if (hasSummary) {
    const sumText = fs.readFileSync(summaryPath, 'utf8');
    const m = sumText.match(/^STATUS:\s*(.+)$/m);
    if (m) statusLine = m[1].trim();
  }

  if (!fs.existsSync(snapPrePath)) die(`缺少派发前快照: ${snapPrePath}`);
  const snapPre = JSON.parse(fs.readFileSync(snapPrePath, 'utf8'));
  const snapPost = captureSnapshot();

  if (!snapPre.hasGit || !snapPost.hasGit) {
    appendLog(absJob, 'VERIFY_NOGIT', `${taskSlug} status=${statusLine}`);
    console.log(`[jobs-ctl] VERIFY PASS (no-git 模式): ${taskSlug} | summary=${hasSummary ? statusLine : '缺失'}`);
    return;
  }

  const root = snapPost.root;
  const relTaskDir = path.relative(root, taskDir).replace(/\\/g, '/');
  const relKnowledgeDir = path.relative(root, path.join(absJob, 'knowledge')).replace(/\\/g, '/');

  const changedFiles = [];
  const allKeys = new Set([...Object.keys(snapPre.files), ...Object.keys(snapPost.files)]);
  for (const k of allKeys) {
    if (snapPre.files[k] !== snapPost.files[k]) changedFiles.push(k);
  }

  const violations = [];
  for (const file of changedFiles) {
    const norm = file.replace(/\\/g, '/');
    if (norm === relTaskDir || norm.startsWith(relTaskDir + '/')) continue;
    if (norm === relKnowledgeDir || norm.startsWith(relKnowledgeDir + '/')) continue;

    if (perm === 'readonly') {
      violations.push(`${norm} (readonly 模式下禁止改动)`);
    } else if (perm === 'scoped-write') {
      if (allowedScopes.length === 0 || !isUnderAllowedScope(norm, allowedScopes)) {
        violations.push(`${norm} (超出 brief.md 声明范围)`);
      }
    }
  }

  if (violations.length > 0) {
    appendLog(absJob, 'VERIFY_FAIL', `${taskSlug} violations=${violations.length}`);
    console.error(`[jobs-ctl] VERIFY FAIL: 检测到越权修改！`);
    for (const v of violations) console.error(`  - ${v}`);
    process.exit(2);
  }

  appendLog(absJob, 'VERIFY_PASS', `${taskSlug} status=${statusLine} changed=${changedFiles.length}`);
  console.log(`[jobs-ctl] VERIFY PASS: ${taskSlug} | 权限=${perm} | 实际变更=${changedFiles.length} | 状态=${statusLine}`);
}

function cmdStatus(args) {
  const jobDir = args[0];
  if (!jobDir) die('用法: jobs-ctl.mjs status <job_dir>');
  const absJob = path.resolve(jobDir);
  const tasksDir = path.join(absJob, 'tasks');
  if (!fs.existsSync(tasksDir)) die(`无效 Job 目录: ${absJob}`);

  const dirs = fs.readdirSync(tasksDir).sort();
  console.log(`Job: ${absJob}`);
  if (dirs.length === 0) {
    console.log('  (暂无 Task)');
    return;
  }
  for (const d of dirs) {
    const tDir = path.join(tasksDir, d);
    if (!fs.statSync(tDir).isDirectory()) continue;
    const sumPath = path.join(tDir, 'summary.md');
    const progPath = path.join(tDir, 'progress.md');
    let status = 'UNKNOWN';
    let source = 'none';
    if (fs.existsSync(sumPath)) {
      const m = fs.readFileSync(sumPath, 'utf8').match(/^STATUS:\s*(.+)$/m);
      if (m) { status = m[1].trim(); source = 'summary.md'; }
    } else if (fs.existsSync(progPath)) {
      const m = fs.readFileSync(progPath, 'utf8').match(/^STATUS:\s*(.+)$/m);
      if (m) { status = m[1].trim(); source = 'progress.md'; }
    }
    console.log(`  - ${d}: ${status} (from ${source})`);
  }
}

function cmdLint() {
  const required = [
    'SKILL.md',
    'protocol/worker.md',
    'references/composition.md',
    'references/escalation.md',
    'workflows/full-cycle.md',
    'workflows/plan-review.md',
    'workflows/exec-verify.md',
    'workflows/diagnose-fix.md',
    'workflows/council.md',
    'maint/authoring.md',
    'maint/design-notes.md',
    'maint/dry-run.md',
    'slots/jobs-primary.md',
    'slots/jobs-peer.md',
    'slots/jobs-executor.md',
    'scripts/jobs-ctl.mjs'
  ];
  const missing = required.filter((rel) => !fs.existsSync(path.join(SKILL_DIR, rel)));
  if (missing.length > 0) die(`缺少必要文件: ${missing.join(', ')}`);

  const skillText = fs.readFileSync(path.join(SKILL_DIR, 'SKILL.md'), 'utf8');
  if (!skillText.startsWith('---\n') || !skillText.includes('\nname: jobs\n')) {
    die('SKILL.md 缺少合法的 YAML frontmatter (name: jobs)');
  }
  console.log(`[jobs-ctl] LINT PASS: ${SKILL_DIR} (${required.length} 个核心文件完整)`);
}

const [cmd, ...rest] = process.argv.slice(2);
switch (cmd) {
  case 'install':   cmdInstall(rest); break;
  case 'init':      cmdInit(rest); break;
  case 'task-init': cmdTaskInit(rest); break;
  case 'verify':    cmdVerify(rest); break;
  case 'status':    cmdStatus(rest); break;
  case 'lint':      cmdLint(); break;
  default:
    console.log('用法: jobs-ctl.mjs <install|init|task-init|verify|status|lint> [args]');
    process.exit(cmd ? 1 : 0);
}
