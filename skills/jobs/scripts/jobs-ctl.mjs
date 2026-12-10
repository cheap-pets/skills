#!/usr/bin/env node
// jobs-ctl — jobs 协议的确定性门禁脚本。退出码：0 通过 | 2 越权 | 3 结果缺失/不合规 | 4 brief 不合规 | 5 熔断（返工/接续上限）
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const SKILL_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const REWORK_MAX = Number(process.env.JOBS_REWORK_MAX) || 2;
const RESUME_MAX = 2;
const HARD_IGNORE = ['.jobs/', '.git/', 'node_modules/'];
const DEFAULT_SOFT_IGNORE = ['dist/', 'build/', 'coverage/', '.next/', '.nuxt/', '.turbo/', '.cache/', '.vite/', '*.tsbuildinfo'];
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
const nowISO = () => new Date().toISOString();

function appendLog(jobDir, event, detail = '') {
  if (!fs.existsSync(jobDir)) return;
  fs.appendFileSync(path.join(jobDir, 'run.log'), `[${nowISO()}] ${event}${detail ? ' | ' + detail : ''}\n`, 'utf8');
}

// ---------- git / 快照 ----------
function git(args, cwd = process.cwd()) {
  try {
    return execFileSync('git', args, { cwd, stdio: ['ignore', 'pipe', 'ignore'], encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });
  } catch {
    return null;
  }
}

function getGitBaseline(cwd = process.cwd()) {
  const root = (git(['rev-parse', '--show-toplevel'], cwd) || '').trim();
  if (!root) return { hasGit: false, label: 'no-git' };
  const hash = (git(['rev-parse', '--short', 'HEAD'], root) || '').trim() || 'HEAD';
  const branch = (git(['rev-parse', '--abbrev-ref', 'HEAD'], root) || '').trim() || 'detached';
  return { hasGit: true, root, label: `${hash} @ ${branch}` };
}

const norm = (p) => p.replace(/\\/g, '/').replace(/^\.\//, '');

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

function fileHash(root, rel) {
  const abs = path.join(root, rel);
  try {
    if (!fs.lstatSync(abs).isFile()) return 'MISSING';
  } catch {
    return 'MISSING';
  }
  return (git(['hash-object', '--', abs], root) || '').trim() || 'EXISTS';
}

// 快照：路径 -> "状态:内容哈希"。使用 -z 与 quotePath=false，避免前导空格被吃掉、中文路径被转义。
function captureSnapshot(cwd = process.cwd()) {
  const base = getGitBaseline(cwd);
  if (!base.hasGit) return { hasGit: false, files: {} };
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
  return { hasGit: true, root: base.root, files };
}

// ---------- brief / summary 解析 ----------
function parseField(content, label) {
  const m = content.match(new RegExp(`^-\\s*${label}\\s*[:：]\\s*(.+)$`, 'm'));
  return m ? m[1].trim() : '';
}

function parseScopeList(scopeStr) {
  if (!scopeStr || scopeStr.startsWith('<')) return [];
  return scopeStr.split(/[,，、;；\s]+/).map((s) => norm(s.trim().replace(/^`|`$/g, ''))).filter(Boolean);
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

function findTaskDir(tasksDir, idOrSlug) {
  if (!fs.existsSync(tasksDir)) return null;
  const id = (idOrSlug.match(/^T\d+/) || [''])[0];
  const hit = fs.readdirSync(tasksDir).find((d) => d === idOrSlug || (id && d.startsWith(id + '-')));
  return hit ? path.join(tasksDir, hit) : null;
}

function reworkDepth(tasksDir, taskDir, seen = new Set()) {
  if (seen.has(taskDir)) return 0;
  seen.add(taskDir);
  const briefPath = path.join(taskDir, 'brief.md');
  if (!fs.existsSync(briefPath)) return 0;
  const parentId = (parseField(fs.readFileSync(briefPath, 'utf8'), '返工自').match(/T\d+/) || [''])[0];
  if (!parentId) return 0;
  const parentDir = findTaskDir(tasksDir, parentId);
  return parentDir ? 1 + reworkDepth(tasksDir, parentDir, seen) : 1;
}

const readCount = (f) => (fs.existsSync(f) ? Number(fs.readFileSync(f, 'utf8').trim()) || 0 : 0);

// ---------- 命令 ----------
function cmdInstall(args) {
  let targetDir = process.env.JOBS_AGENTS_DIR || '';
  for (let i = 0; i < args.length; i++) if (args[i] === '--target' && args[i + 1]) targetDir = args[++i];
  if (!targetDir) die('请通过 --target <subagents_dir> 或环境变量 JOBS_AGENTS_DIR 指定安装目标目录');
  const workerPath = path.join(SKILL_DIR, 'protocol', 'worker.md');
  if (!fs.existsSync(workerPath)) die(`缺少协议文件: ${workerPath}`);
  const workerBody = fs.readFileSync(workerPath, 'utf8').trim();
  fs.mkdirSync(targetDir, { recursive: true });
  const slotsDir = path.join(SKILL_DIR, 'slots');
  for (const file of fs.readdirSync(slotsDir).filter((f) => f.endsWith('.md'))) {
    const src = fs.readFileSync(path.join(slotsDir, file), 'utf8');
    const baked = src.replace(
      /<!-- WORKER_PROTOCOL_START -->[\s\S]*?<!-- WORKER_PROTOCOL_END -->/,
      () => `<!-- WORKER_PROTOCOL_START -->\n${workerBody}\n<!-- WORKER_PROTOCOL_END -->`
    );
    const dest = path.join(targetDir, file);
    fs.writeFileSync(dest, baked, 'utf8');
    console.log(`[jobs-ctl] 已烘焙并安装槽位: ${dest}`);
  }
  console.log('[jobs-ctl] 提示: 请按宿主可用模型调整安装副本的 model（primary/peer 取强模型，executor 取快速模型），源文件不改。');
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
  const base = getGitBaseline();
  fs.writeFileSync(path.join(absJob, 'INDEX.md'), [
    '# Job Index',
    `- 协议路径: ${SKILL_DIR}`,
    `- 预设流程: ${workflow}`,
    `- 基线: ${base.label}`,
    '- 默认槽位: primary',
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
  fs.writeFileSync(path.join(absJob, 'ignore.txt'), '# 越权校验忽略项（每行一个路径前缀，或 *.ext 后缀）；用于测试/构建产生的未跟踪产物\n', 'utf8');
  fs.writeFileSync(path.join(absJob, 'run.log'), '', 'utf8');
  appendLog(absJob, 'JOB_INIT', `workflow=${workflow} baseline=${base.label}`);
  console.log(`[jobs-ctl] Job 初始化完成: ${absJob} (流程: ${workflow}, 基线: ${base.label})`);
  console.log('[jobs-ctl] 提示: 请确认 .jobs/ 已加入 .gitignore');
}

function cmdTaskInit(args) {
  const [jobDir, taskSlug] = args;
  if (!jobDir || !taskSlug) die('用法: jobs-ctl.mjs task-init <job_dir> <Txx-slug> [--profile explore|design|exec|review] [--rework-of <Txx>]');
  let profile = 'explore';
  let reworkOf = '';
  for (let i = 2; i < args.length; i++) {
    if (args[i] === '--profile' && args[i + 1]) profile = args[++i];
    else if (args[i] === '--rework-of' && args[i + 1]) reworkOf = args[++i];
  }
  if (!PROFILES[profile]) die(`未知 profile: ${profile}（可选: ${Object.keys(PROFILES).join(', ')}）`);

  const absJob = path.resolve(jobDir);
  const tasksDir = path.join(absJob, 'tasks');
  let parentId = '';
  if (reworkOf) {
    const parentDir = findTaskDir(tasksDir, reworkOf);
    if (!parentDir) die(`--rework-of 指向的 Task 不存在: ${reworkOf}`);
    const depth = reworkDepth(tasksDir, parentDir);
    parentId = (path.basename(parentDir).match(/^T\d+/) || [reworkOf])[0];
    if (depth >= REWORK_MAX) {
      appendLog(absJob, 'REWORK_FUSE', `${taskSlug} parent=${parentId} depth=${depth}`);
      console.error(`[jobs-ctl] FUSE: ${parentId} 已返工 ${depth} 轮，达到上限 ${REWORK_MAX}。停止自动返工，按 references/escalation.md 升级用户（追加 / 接受当前结果 / 终止）。`);
      process.exit(5);
    }
  }

  const taskDir = path.join(tasksDir, taskSlug);
  fs.mkdirSync(path.join(taskDir, 'tmp'), { recursive: true });
  const meta = PROFILES[profile];
  const briefPath = path.join(taskDir, 'brief.md');
  if (!fs.existsSync(briefPath)) {
    fs.writeFileSync(briefPath, [
      `# ${taskSlug}`,
      `- 协议态: ${profile}`,
      `- 槽位: ${meta.slot}`,
      `- 权限: ${meta.perm}`,
      `- 隔离模式: ${meta.isolation}`,
      `- 范围: ${meta.perm === 'readonly' ? '仅本 Task 目录与 knowledge/' : '<只写路径，逗号分隔；严禁全仓；说明写到职责边界>'}`,
      '- 外部角色(role_ref): 无',
      '- 前置任务: 无',
      `- 返工自: ${parentId || '无'}`,
      '- 参考输入: 无',
      '- 目标: <一句话明确目标>',
      '- 职责边界: 做什么 / 明确不做什么',
      '- 完成判据: <可逐条核对的验收条件>',
      '- 验证命令: 无',
      ''
    ].join('\n'), 'utf8');
  }
  const progressPath = path.join(taskDir, 'progress.md');
  if (!fs.existsSync(progressPath)) {
    fs.writeFileSync(progressPath, `STATUS: RUNNING\n- [${nowISO()}] Task initialized (profile=${profile})\n`, 'utf8');
  }
  fs.writeFileSync(path.join(taskDir, 'tmp', 'snap-pre.json'), JSON.stringify(captureSnapshot(), null, 2), 'utf8');
  appendLog(absJob, 'TASK_INIT', `${taskSlug} profile=${profile}${parentId ? ' rework-of=' + parentId : ''}`);
  console.log(`[jobs-ctl] Task 已初始化: ${taskDir} (profile=${profile}${parentId ? ', 返工自 ' + parentId : ''}, snap-pre 已采集)`);
}

// 派发前检查 brief：必填、范围、锁定字段、盲审隔离、≤20 行
function cmdCheckBrief(args) {
  const [jobDir, taskSlug] = args;
  if (!jobDir || !taskSlug) die('用法: jobs-ctl.mjs check-brief <job_dir> <Txx-slug>');
  const absJob = path.resolve(jobDir);
  const briefPath = path.join(absJob, 'tasks', taskSlug, 'brief.md');
  if (!fs.existsSync(briefPath)) die(`缺少 brief.md: ${briefPath}`, 4);
  const brief = fs.readFileSync(briefPath, 'utf8');
  const errs = [];
  const profile = parseField(brief, '协议态');
  const meta = PROFILES[profile];
  if (!meta) errs.push(`协议态非法: ${profile || '(空)'}`);
  else {
    if (parseField(brief, '权限') !== meta.perm) errs.push(`权限必须为 ${meta.perm}（模板锁定字段，不得改动）`);
    if (parseField(brief, '隔离模式') !== meta.isolation) errs.push(`隔离模式必须为 ${meta.isolation}（模板锁定字段，不得改动）`);
  }
  for (const label of ['目标', '完成判据']) {
    const v = parseField(brief, label);
    if (!v || v.startsWith('<')) errs.push(`「${label}」未填写`);
  }
  if (meta && meta.perm === 'scoped-write') {
    const scope = parseScopeList(parseField(brief, '范围'));
    if (scope.length === 0) errs.push('「范围」未填写具体路径');
    for (const s of scope) {
      if (/^(全仓|全部|所有|\*+|\.|\/)$/.test(s)) errs.push(`「范围」不得写全仓: ${s}`);
      else if (/[*?（）()]/.test(s)) errs.push(`「范围」只写路径（不支持通配符，说明写到职责边界）: ${s}`);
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
  console.log(`[jobs-ctl] CHECK-BRIEF PASS: ${taskSlug}`);
}

function cmdVerify(args) {
  const [jobDir, taskSlug] = args;
  if (!jobDir || !taskSlug) die('用法: jobs-ctl.mjs verify <job_dir> <Txx-slug>');
  const absJob = path.resolve(jobDir);
  const taskDir = path.join(absJob, 'tasks', taskSlug);
  const briefPath = path.join(taskDir, 'brief.md');
  const snapPrePath = path.join(taskDir, 'tmp', 'snap-pre.json');
  if (!fs.existsSync(briefPath)) die(`缺少 brief.md: ${briefPath}`);
  if (!fs.existsSync(snapPrePath)) die(`缺少派发前快照: ${snapPrePath}`);

  const brief = fs.readFileSync(briefPath, 'utf8');
  const profile = parseField(brief, '协议态');
  const perm = parseField(brief, '权限') || 'readonly';
  const allowed = parseScopeList(parseField(brief, '范围'));

  // 结果完整性：summary.md 存在、STATUS 合法、BLOCKED 带类型、review DONE 带 VERDICT
  const problems = [];
  const sum = readStatusFile(path.join(taskDir, 'summary.md'));
  if (!sum) problems.push('summary.md 缺失（子智能体未完成或中断）');
  else {
    if (!sum.status || sum.status === 'RUNNING') problems.push('summary.md 缺少合法 STATUS（DONE|PARTIAL|BLOCKED）');
    if (sum.status === 'BLOCKED' && !sum.type) problems.push('BLOCKED 必须带类型：BLOCKED(超范围|设计缺口|前提不成立|需确认)');
    if (profile === 'review' && sum.status === 'DONE' && !sum.verdict) problems.push('review 的 summary.md 缺少 VERDICT: PASS|REJECT');
  }
  const statusText = sum && sum.status ? `${sum.status}${sum.type ? '(' + sum.type + ')' : ''}` : 'UNKNOWN';
  const verdictText = sum && sum.verdict ? sum.verdict : '-';

  const snapPre = JSON.parse(fs.readFileSync(snapPrePath, 'utf8'));
  const snapPost = captureSnapshot();
  const failProblems = () => {
    console.error(`[jobs-ctl] VERIFY RESULT-INVALID: ${taskSlug}`);
    problems.forEach((p) => console.error(`  - ${p}`));
    process.exit(3);
  };

  if (!snapPre.hasGit || !snapPost.hasGit) {
    appendLog(absJob, 'VERIFY_NOGIT', `${taskSlug} status=${statusText}`);
    if (problems.length) failProblems();
    console.log(`[jobs-ctl] VERIFY PASS (DEGRADED: no-git，未做越权检查): ${taskSlug} | ${profile} | STATUS=${statusText} | VERDICT=${verdictText}`);
    return;
  }

  const root = snapPost.root;
  const rel = (p) => path.relative(root, p).replace(/\\/g, '/');
  const exempt = [rel(taskDir), rel(path.join(absJob, 'knowledge'))];
  const ignore = loadIgnore(absJob);
  const changed = [];
  for (const k of new Set([...Object.keys(snapPre.files), ...Object.keys(snapPost.files)])) {
    if (snapPre.files[k] !== snapPost.files[k] && !matchesIgnore(k, ignore) && !matchesIgnore(k, exempt)) changed.push(k);
  }
  changed.sort();
  fs.writeFileSync(path.join(taskDir, 'tmp', 'changed.txt'), changed.join('\n') + (changed.length ? '\n' : ''), 'utf8');

  const violations = changed.filter((f) => (perm === 'scoped-write' ? !isUnderAllowedScope(f, allowed) : true));
  if (violations.length) {
    appendLog(absJob, 'VERIFY_FAIL', `${taskSlug} violations=${violations.length}`);
    console.error('[jobs-ctl] VERIFY FAIL: 检测到越权修改！');
    violations.forEach((v) => console.error(`  - ${v} (${perm === 'readonly' ? 'readonly 模式下禁止改动' : '超出 brief.md 声明范围'})`));
    console.error(`  若确为测试/构建产物：把路径前缀追加到 ${path.join(absJob, 'ignore.txt')} 后重跑 verify；否则不采信本次结果，按 references/escalation.md 呈报用户（调度者不自行 checkout）。`);
    if (problems.length) problems.forEach((p) => console.error(`  - 另: ${p}`));
    process.exit(2);
  }
  if (problems.length) failProblems();

  appendLog(absJob, 'VERIFY_PASS', `${taskSlug} status=${statusText} changed=${changed.length}`);
  console.log(`[jobs-ctl] VERIFY PASS: ${taskSlug} | ${profile} | 变更=${changed.length} | STATUS=${statusText} | VERDICT=${verdictText}${changed.length ? ' | 清单=tmp/changed.txt' : ''}`);
}

function cmdResume(args) {
  const [jobDir, taskSlug] = args;
  if (!jobDir || !taskSlug) die('用法: jobs-ctl.mjs resume <job_dir> <Txx-slug>');
  const absJob = path.resolve(jobDir);
  const taskDir = path.join(absJob, 'tasks', taskSlug);
  if (!fs.existsSync(taskDir)) die(`Task 不存在: ${taskDir}`);
  fs.mkdirSync(path.join(taskDir, 'tmp'), { recursive: true });
  const f = path.join(taskDir, 'tmp', 'resume.count');
  const n = readCount(f);
  if (n >= RESUME_MAX) {
    appendLog(absJob, 'RESUME_FUSE', `${taskSlug} count=${n}`);
    console.error(`[jobs-ctl] FUSE: ${taskSlug} 已接续 ${n} 次仍未完成，停止派发，读取 progress.md / summary.md 向用户汇报卡点。`);
    process.exit(5);
  }
  fs.writeFileSync(f, String(n + 1), 'utf8');
  appendLog(absJob, 'RESUME', `${taskSlug} ${n + 1}/${RESUME_MAX}`);
  console.log(`[jobs-ctl] RESUME ${n + 1}/${RESUME_MAX}: ${taskSlug}（沿用原目录与 snap-pre，派发新实例并在追加约束注明「接续」）`);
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
    const brief = fs.existsSync(path.join(tDir, 'brief.md')) ? fs.readFileSync(path.join(tDir, 'brief.md'), 'utf8') : '';
    const sum = readStatusFile(path.join(tDir, 'summary.md'));
    const prog = readStatusFile(path.join(tDir, 'progress.md'));
    const src = sum ? 'summary.md' : prog ? 'progress.md' : 'none';
    const cur = sum || prog;
    const status = cur && cur.status ? `${cur.status}${cur.type ? '(' + cur.type + ')' : ''}` : 'UNKNOWN';
    const resume = readCount(path.join(tDir, 'tmp', 'resume.count'));
    console.log(`  - ${d}: ${parseField(brief, '协议态') || '?'} ${status} | VERDICT=${sum && sum.verdict ? sum.verdict : '-'} | rework=${reworkDepth(tasksDir, tDir)} | resume=${resume} (from ${src})`);
    if (!sum || ['RUNNING', 'PARTIAL', 'UNKNOWN'].includes(status)) open.push(d);
  }
  if (open.length) console.log(`未完成/待接续: ${open.join(', ')}`);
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
