#!/usr/bin/env node
// jobs-ctl — jobs 协议脚本：建 Task（含 brief 与派发前快照）、事后越权检测、状态与收尾汇总、会话级知识沉淀（curate）。
// 退出码：0 通过 | 2 越权 | 3 结果缺失或不合规 | 4 参数不合规（未创建任何文件） | 5 返工熔断
// 门禁是"派发前快照 + 返回后 diff"的事后检测，不是沙箱；高风险任务请用 git worktree。
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const SKILL_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const REWORK_MAX = Number(process.env.JOBS_REWORK_MAX) || 2;
const HASH_LIMIT = 2 * 1024 * 1024;
const FORBIDDEN = new Set(['.git', 'node_modules', '.jobs']);
const BLIND_OK = new Set(['output.md', 'input.md', 'changed.txt']);
const TASK_ID_RE = /^T\d{2,}-[A-Za-z0-9_-]+$/;
const PROFILES = {
  explore: { perm: 'readonly', isolation: 'inherit', slot: 'executor' },
  design: { perm: 'readonly', isolation: 'inherit', slot: 'primary' },
  exec: { perm: 'scoped-write', isolation: 'inherit', slot: 'primary' },
  review: { perm: 'readonly', isolation: 'blind', slot: 'peer' }
};
const BOOL_FLAGS = new Set(['rework', 'force']);
const MULTI_FLAGS = new Set(['done']);

const die = (msg, code = 4) => {
  console.error(`[jobs-ctl] ERROR: ${msg}`);
  process.exit(code);
};
const norm = (p) => p.replace(/\\/g, '/').replace(/^\.\//, '').replace(/\/+$/, '');
const readJson = (f) => {
  try {
    return JSON.parse(fs.readFileSync(f, 'utf8'));
  } catch {
    return null;
  }
};
const writeFile = (f, c) => {
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, c, 'utf8');
};
const parseCsv = (s) => (s || '').split(/[,，;；]/).map((x) => x.trim().replace(/^`|`$/g, '')).filter(Boolean);
const underAny = (rel, list) => list.some((s) => rel === s || rel.startsWith(s + '/'));

function parseArgs(argv) {
  const pos = [];
  const opt = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith('--')) {
      pos.push(a);
      continue;
    }
    const k = a.slice(2);
    if (BOOL_FLAGS.has(k)) {
      opt[k] = true;
      continue;
    }
    const v = argv[++i];
    if (v === undefined) die(`--${k} 缺少参数`);
    if (MULTI_FLAGS.has(k)) (opt[k] ||= []).push(v);
    else opt[k] = v;
  }
  return { pos, opt };
}

// ---------- git / 快照 ----------
function git(args, cwd) {
  try {
    return execFileSync('git', args, { cwd, stdio: ['ignore', 'pipe', 'ignore'], encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });
  } catch {
    return null;
  }
}

function repoRoot() {
  const r = (git(['rev-parse', '--show-toplevel'], process.cwd()) || '').trim();
  if (!r) die('jobs 需要在 git 仓库内运行', 1);
  return r;
}

const headOf = (root) => (git(['rev-parse', '--verify', 'HEAD'], root) || '').trim() || 'UNBORN';
const branchOf = (root) => (git(['symbolic-ref', '--short', 'HEAD'], root) || '').trim() || 'DETACHED';

function jobRel(root, absJob) {
  const r = norm(path.relative(root, absJob));
  return r && !r.startsWith('..') && !path.isAbsolute(r) ? r : '';
}

function relRef(root, abs) {
  const r = norm(path.relative(root, abs));
  return r.startsWith('..') || path.isAbsolute(r) ? norm(abs) : r;
}

function hashFile(abs) {
  try {
    const st = fs.lstatSync(abs);
    if (!st.isFile()) return st.isSymbolicLink() ? 'link' : 'none';
    if (st.size > HASH_LIMIT) return `big:${st.size}:${Math.floor(st.mtimeMs)}`;
    return crypto.createHash('sha256').update(fs.readFileSync(abs)).digest('hex');
  } catch {
    return 'MISSING';
  }
}

function skipPath(rel, relJob) {
  if (rel.split('/').some((s) => FORBIDDEN.has(s))) return true;
  return !!relJob && (rel === relJob || rel.startsWith(relJob + '/'));
}

// 快照：路径 -> "状态:内容哈希"，只含工作区脏文件；.jobs/、.git、node_modules 不参与。
function snapshot(root, relJob) {
  const raw = git(['-c', 'core.quotePath=false', 'status', '--porcelain', '-z', '-uall'], root) || '';
  const parts = raw.split('\0');
  const files = {};
  for (let i = 0; i < parts.length; i++) {
    const e = parts[i];
    if (e.length < 4) continue;
    const xy = e.slice(0, 2);
    const p = norm(e.slice(3));
    if (/[RC]/.test(xy)) {
      const from = norm(parts[++i] || '');
      if (from && !skipPath(from, relJob)) files[from] = `${xy}-from:MISSING`;
    }
    if (!skipPath(p, relJob)) files[p] = `${xy}:${hashFile(path.join(root, p))}`;
  }
  return files;
}

// ---------- Task / Job 读取 ----------
function listTasks(absJob) {
  const dir = path.join(absJob, 'tasks');
  if (!fs.existsSync(dir)) return [];
  return fs
    .readdirSync(dir)
    .filter((d) => TASK_ID_RE.test(d) && fs.statSync(path.join(dir, d)).isDirectory())
    .map((d) => ({ slug: d, id: d.match(/^T\d+/)[0], dir: path.join(dir, d), meta: readJson(path.join(dir, d, 'task.json')) }))
    .sort((a, b) => Number(a.id.slice(1)) - Number(b.id.slice(1)));
}

function findTask(absJob, ref) {
  const id = (String(ref).match(/^T\d+/) || [''])[0];
  return listTasks(absJob).find((t) => t.slug === ref || (id && t.id === id)) || null;
}

function readSummary(file) {
  if (!fs.existsSync(file)) return null;
  const t = fs.readFileSync(file, 'utf8');
  const m = t.match(/^STATUS:\s*(DONE|PARTIAL|BLOCKED)\s*(?:[(（]([^)）]*)[)）])?/m);
  const v = t.match(/^VERDICT:\s*(PASS|REJECT)\b/m);
  const c = t.match(/^结论[:：]\s*(.+)$/m);
  const s = t.match(/^建议范围[:：]\s*(.+)$/m);
  return {
    text: t,
    status: m ? m[1] : '',
    type: m && m[2] ? m[2].trim() : '',
    verdict: v ? v[1] : '',
    conclusion: c ? c[1].trim() : '',
    scope: s && !/^(无|none)$/i.test(s[1].trim()) ? s[1].trim() : ''
  };
}

const ISSUE_LINE_MAX = 180;

function extractIssueIndex(text) {
  const m = /^##\s*问题索引\s*$/m.exec(text);
  if (!m) return [];
  const rest = text.slice(m.index + m[0].length).replace(/^\r?\n/, '').split(/\r?\n/);
  const lines = [];
  for (const raw of rest) {
    if (/^#{1,2}\s/.test(raw)) break;
    const line = raw.trimEnd();
    if (!line.trim() || /^\s*-{3,}\s*$/.test(line)) continue;
    const chars = Array.from(line);
    lines.push(chars.length > ISSUE_LINE_MAX ? chars.slice(0, ISSUE_LINE_MAX).join('') + '…' : line);
  }
  return lines;
}

const ENV_HINT_MAX = 20;

// 盲审只带走已返回 Task 的 `- env:` 行，findings 其余内容与知识文章仍屏蔽。
function envHints(absJob) {
  const hints = new Set();
  for (const t of listTasks(absJob)) {
    const file = path.join(t.dir, 'findings.md');
    if (!fs.existsSync(path.join(t.dir, 'summary.md')) || !fs.existsSync(file)) continue;
    for (const l of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
      const m = l.match(/^-\s*env[:：]\s*(.+)$/);
      if (m) hints.add(Array.from(m[1].trim()).slice(0, ISSUE_LINE_MAX).join(''));
    }
  }
  return [...hints].slice(-ENV_HINT_MAX);
}

const statusText = (s) => (s && s.status ? `${s.status}${s.type ? `(${s.type})` : ''}` : 'RUNNING');

function reworkDepth(tasks, meta) {
  let d = 0;
  let cur = meta;
  const seen = new Set();
  while (cur && cur.reworkOf && !seen.has(cur.reworkOf)) {
    seen.add(cur.reworkOf);
    d++;
    const p = tasks.find((t) => t.id === cur.reworkOf);
    cur = p && p.meta;
  }
  return d;
}

// ---------- 会话级知识：findings.md -> curate -> knowledge/<主题>.md -> KNOWLEDGE.md ----------
const KNOWLEDGE_MAX_TOPICS = 20;
const KNOWLEDGE_MAX_LINES = 100;
const isCurate = (t) => !!(t && t.meta && t.meta.kind === 'curate');
const profLabel = (m) => (m && m.kind === 'curate' ? 'curate' : (m && m.profile) || '?');
const digest = (s) => crypto.createHash('sha256').update(s).digest('hex').slice(0, 12);

// 待沉淀 = 已返回（有 summary.md）且 findings.md 非空、内容哈希未被 curate 消费的 Task；同一批 curate 失败 2 次即放弃。
function knowledgeState(absJob) {
  const consumed = (readJson(path.join(absJob, 'job.json')) || {}).consumed || {};
  const tasks = listTasks(absJob);
  const curates = tasks.filter(isCurate);
  const pending = [];
  const abandoned = [];
  for (const t of tasks) {
    if (isCurate(t) || !fs.existsSync(path.join(t.dir, 'summary.md'))) continue;
    const file = path.join(t.dir, 'findings.md');
    const text = fs.existsSync(file) ? fs.readFileSync(file, 'utf8').trim() : '';
    if (!text) continue;
    const hash = digest(text);
    if (consumed[t.id] === hash) continue;
    const fails = curates.filter((c) => c.meta.consumes && c.meta.consumes[t.id] === hash && fs.existsSync(path.join(c.dir, 'summary.md'))).length;
    (fails >= 2 ? abandoned : pending).push({ id: t.id, hash, file });
  }
  const curating = curates.filter((c) => !fs.existsSync(path.join(c.dir, 'summary.md'))).pop() || null;
  return { pending, abandoned, curating };
}

// KNOWLEDGE.md 是派生索引：每个主题一行（主题 | 范围 | 摘要 | 行数），无文章时不生成。
function renderKnowledge(absJob) {
  const dir = path.join(absJob, 'knowledge');
  fs.mkdirSync(dir, { recursive: true });
  const clean = (x) => x.replace(/\|/g, '/').trim();
  const rows = fs.readdirSync(dir).filter((f) => f.endsWith('.md')).sort().map((f) => {
    const text = fs.readFileSync(path.join(dir, f), 'utf8');
    const head = text.split('\n').slice(0, 6).join('\n');
    const sum = (head.match(/^摘要[:：]\s*(.+)$/m) || [])[1];
    const scope = (head.match(/^范围[:：]\s*(.+)$/m) || [])[1];
    const n = text.trimEnd().split('\n').length;
    return `- ${f.replace(/\.md$/, '')} | ${scope ? clean(scope) : '-'} | ${sum ? clean(sum) : '⚠缺摘要'} | ${n}行${n > KNOWLEDGE_MAX_LINES ? ' ⚠超长' : ''}`;
  });
  const out = path.join(absJob, 'KNOWLEDGE.md');
  if (!rows.length) {
    fs.rmSync(out, { force: true });
    return 0;
  }
  writeFile(out, [
    '# 知识索引（脚本生成，勿手改）',
    '文章在同级 knowledge/；读法：路径范围按任务路径匹配；env 仅在任务涉及构建/测试/运行环境时匹配。命中才读正文。',
    ...(rows.length > KNOWLEDGE_MAX_TOPICS ? [`⚠ 主题数 ${rows.length} > ${KNOWLEDGE_MAX_TOPICS}：沉淀时优先合并相近主题`] : []),
    '',
    ...rows,
    ''
  ].join('\n'));
  return rows.length;
}

function knowledgeLine(absJob) {
  const ks = knowledgeState(absJob);
  const dir = path.join(absJob, 'knowledge');
  const n = fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => f.endsWith('.md')).length : 0;
  const parts = [];
  if (n) parts.push(`${n} 篇主题（knowledge/）`);
  if (ks.pending.length) parts.push(`待沉淀 ${ks.pending.map((x) => x.id).join(',')}`);
  if (ks.curating) parts.push(`curate ${ks.curating.id} 进行中`);
  if (ks.abandoned.length) parts.push(`已放弃沉淀 ${ks.abandoned.map((x) => x.id).join(',')}`);
  return parts.length ? `知识: ${parts.join('；')}` : '';
}

function renderIndex(absJob) {
  const job = readJson(path.join(absJob, 'job.json')) || {};
  const rows = listTasks(absJob).map((t) => {
    const s = readSummary(path.join(t.dir, 'summary.md'));
    const st = statusText(s) + (s && s.verdict ? `·${s.verdict}` : '');
    const concl = s && s.conclusion ? s.conclusion.replace(/\|/g, '/').slice(0, 60) : '';
    const m = t.meta || {};
    return `| ${t.id} | ${profLabel(m)} | ${m.slot || '?'} | ${m.reworkOf || '-'} | ${st} | ${concl} |`;
  });
  writeFile(
    path.join(absJob, 'INDEX.md'),
    [
      '# Job Index（脚本维护，勿手改）',
      `- 预设流程: ${job.workflow || 'ad-hoc'}`,
      `- 基线: ${job.baseline || '?'}`,
      '',
      '| ID | 协议态 | 槽位 | 返工自 | 状态 | 结论 |',
      '|---|---|---|---|---|---|',
      ...rows,
      ''
    ].join('\n')
  );
}

// ---------- 范围 / 引用校验 ----------
function checkScopePath(raw) {
  const s = norm(raw);
  if (!s || /^(\.|\*+|全仓|全部|所有)$/.test(s)) return { err: `范围不得写全仓: ${raw}` };
  if (/[*?]/.test(s)) return { err: `范围只写路径，不支持通配符: ${raw}` };
  if (path.isAbsolute(raw) || /^[A-Za-z]:/.test(s)) return { err: `范围须为仓库内相对路径: ${raw}` };
  const segs = s.split('/');
  if (segs.some((g) => g === '..' || g === '.' || g === '')) return { err: `范围含 . 或 .. 路径段: ${raw}` };
  if (segs.some((g) => FORBIDDEN.has(g.toLowerCase()))) return { err: `范围不得包含 .git / node_modules / .jobs: ${raw}` };
  return { path: s };
}

function resolveRef(item, ctx) {
  const { root, absJob, blind } = ctx;
  const m = item.match(/^(T\d+)(?::(.+))?$/);
  let abs;
  if (m) {
    const t = findTask(absJob, m[1]);
    if (!t) die(`--refs 引用的 Task 不存在: ${m[1]}`);
    let file = m[2];
    if (!file) {
      if (fs.existsSync(path.join(t.dir, 'output.md'))) file = 'output.md';
      else if (fs.existsSync(path.join(t.dir, 'tmp', 'changed.txt'))) file = 'tmp/changed.txt';
      else die(`${m[1]} 没有可引用的 output.md 或 tmp/changed.txt`);
    }
    abs = path.join(t.dir, file);
  } else {
    abs = path.resolve(root, norm(item));
  }
  if (!fs.existsSync(abs)) die(`--refs 路径不存在: ${item}`);
  const inJob = !path.relative(absJob, abs).startsWith('..');
  if (blind && inJob && !(BLIND_OK.has(path.basename(abs)) && norm(abs).includes('/tasks/'))) {
    die(`review 为盲审，不得引用 ${item}（Job 内仅允许 output.md / input.md / tmp/changed.txt）`);
  }
  return relRef(root, abs);
}

// ---------- 命令 ----------
function cmdInit(args) {
  const { pos, opt } = parseArgs(args);
  const jobDir = pos[0];
  if (!jobDir) die('用法: jobs-ctl.mjs init <job_dir> [--workflow <preset>] [--allow <路径,..>]');
  const workflow = opt.workflow || 'ad-hoc';
  if (workflow !== 'ad-hoc' && !fs.existsSync(path.join(SKILL_DIR, 'workflows', `${workflow}.md`))) {
    die(`未知预设流程: ${workflow}（见 workflows/）`);
  }
  const allow = parseCsv(opt.allow).map((p) => {
    const r = checkScopePath(p);
    if (r.err) die(`--allow ${r.err}`);
    return r.path;
  });
  const root = repoRoot();
  const absJob = path.resolve(jobDir);
  if (fs.existsSync(path.join(absJob, 'job.json'))) {
    console.log(`[jobs-ctl] Job 已存在，跳过初始化: ${absJob}`);
    return;
  }
  const head = headOf(root);
  const baseline = `${head.slice(0, 7)} @ ${branchOf(root)}`;
  fs.mkdirSync(path.join(absJob, 'tasks'), { recursive: true });
  fs.mkdirSync(path.join(absJob, 'knowledge'), { recursive: true });
  writeFile(path.join(absJob, 'job.json'), JSON.stringify({ workflow, baseline, baselineHead: head, allow, created: new Date().toISOString() }, null, 2));
  writeFile(path.join(absJob, 'decisions.md'), '# 关键决策与人工确认\n\n');
  renderIndex(absJob);
  console.log(`[jobs-ctl] Job 初始化完成: ${absJob} (流程: ${workflow}, 基线: ${baseline}${allow.length ? `, 额外放行: ${allow.join(',')}` : ''})`);
  console.log('[jobs-ctl] 提示: 请确认 .jobs/ 已加入 .gitignore');
}

const TASK_INIT_USAGE =
  '用法: jobs-ctl.mjs task-init <job_dir> <Txx-slug> --profile <explore|design|exec|review> --goal "<目标>" --done "<判据>" [--done ...] ' +
  '[--scope <路径,..> | --scope-from <Txx>] [--refs <Txx|Txx:文件|路径,..>] [--slot <子智能体名称>] [--role <路径>] [--verify "<命令>"] [--rework] [--input -]';

function cmdTaskInit(args, internal = {}) {
  const { pos, opt } = parseArgs(args);
  const [jobDir, slug] = pos;
  if (!jobDir || !slug) die(TASK_INIT_USAGE);
  if (!TASK_ID_RE.test(slug)) die(`非法 Task ID: ${slug}（须匹配 ^T\\d{2,}-[A-Za-z0-9_-]+$）`);
  const profile = opt.profile || '';
  const p = PROFILES[profile];
  if (!p) die(`缺少或未知 --profile: ${profile || '(空)'}（可选: ${Object.keys(PROFILES).join(', ')}）`);
  const absJob = path.resolve(jobDir);
  if (!readJson(path.join(absJob, 'job.json'))) die(`无效 Job 目录（请先 init）: ${absJob}`);
  const root = repoRoot();
  const tasks = listTasks(absJob);
  const id = slug.match(/^T\d+/)[0];
  if (tasks.some((t) => t.id === id)) die(`Task ${id} 已存在，拒绝重复创建（重做请用新 ID，接续不必重建）`);

  const slot = opt.slot || p.slot;
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(slot)) die(`非法槽位名称: ${slot}`);
  if (!opt.goal) die('缺少 --goal');
  const done = opt.done || [];
  if (!done.length) die('缺少 --done（至少一条可核对的完成判据）');
  if (opt.role && !fs.existsSync(path.resolve(root, norm(opt.role)))) die(`--role 路径不存在: ${opt.role}`);

  let reworkOf = '';
  if (opt.rework) {
    const real = tasks.filter((t) => !isCurate(t));
    const same = real.filter((t) => t.meta && t.meta.profile === profile);
    const parent = same.length ? same[same.length - 1] : real[real.length - 1];
    if (!parent) die('--rework 需要已有 Task');
    if (reworkDepth(tasks, parent.meta) >= REWORK_MAX) {
      console.error(`[jobs-ctl] FUSE: ${parent.id} 所在返工链已返工 ${REWORK_MAX} 轮，达到上限。停止自动返工，按 references/escalation.md §2 升级用户。`);
      process.exit(5);
    }
    reworkOf = parent.id;
  }

  let scope = [];
  if (p.perm === 'scoped-write') {
    const raw = parseCsv(opt.scope);
    if (opt['scope-from']) {
      const src = findTask(absJob, opt['scope-from']);
      const sum = src && readSummary(path.join(src.dir, 'summary.md'));
      if (!sum || !sum.scope) die(`--scope-from ${opt['scope-from']}: 该 Task 的 summary.md 没有「建议范围」`);
      raw.push(...parseCsv(sum.scope));
    }
    if (!raw.length) die('exec 必须提供 --scope 或 --scope-from（只写路径，不写全仓）');
    scope = [...new Set(raw.map((r) => {
      const c = checkScopePath(r);
      if (c.err) die(c.err);
      return c.path;
    }))];
  } else if (opt.scope || opt['scope-from']) {
    die(`${profile} 为只读协议态，不接受 --scope`);
  }

  const taskDir = path.join(absJob, 'tasks', slug);
  const ctx = { root, absJob, blind: p.isolation === 'blind' };
  const refs = parseCsv(opt.refs).map((r) => resolveRef(r, ctx));
  let inputText = '';
  if (opt.input !== undefined) {
    if (opt.input !== '-') die('--input 仅支持 -（从 stdin 读取）');
    inputText = fs.readFileSync(0, 'utf8');
    if (!inputText.trim()) die('--input - 读到的 stdin 为空');
    refs.unshift(relRef(root, path.join(taskDir, 'input.md')));
  }

  // 引用某 Task 的 output.md 时，连带它的可复跑核对脚本目录。
  for (const r of [...refs]) {
    const m = r.match(/^(.*\/tasks\/[^/]+)\/output\.md$/);
    if (m && fs.existsSync(path.resolve(root, m[1], 'tmp', 'verify'))) refs.push(`${m[1]}/tmp/verify/`);
  }

  const k = internal.curate;
  if (!ctx.blind) {
    renderKnowledge(absJob);
    const extra = k ? [...k.findings] : knowledgeState(absJob).pending.map((x) => relRef(root, x.file));
    const idx = path.join(absJob, 'KNOWLEDGE.md');
    if (fs.existsSync(idx)) extra.push(relRef(root, idx));
    for (const r of extra) if (!refs.includes(r)) refs.push(r);
  }

  const hints = ctx.blind ? envHints(absJob) : [];
  const brief = [
    `# ${slug}`,
    `- 协议态: ${profile}`,
    `- 隔离: ${p.isolation}`,
    `- 范围: ${p.perm === 'readonly' ? '只写本 Task 目录的交付文件' : scope.join(', ')}`,
    ...(k ? [`- 额外可写: ${relRef(root, path.join(absJob, 'knowledge'))}/`] : []),
    `- 目标: ${opt.goal}`,
    '- 完成判据:',
    ...done.map((d) => `  - ${d}`),
    `- 参考输入: ${refs.length ? refs.join(', ') : '无'}`,
    ...(hints.length ? ['- 环境提示（先前 Task 记录的工具/环境坑，不是判定依据）:', ...hints.map((h) => `  - ${h}`)] : []),
    `- 验证命令: ${opt.verify || '无'}`,
    `- 角色: ${opt.role ? norm(opt.role) : '无'}`,
    ''
  ].join('\n');

  fs.mkdirSync(path.join(taskDir, 'tmp'), { recursive: true });
  writeFile(path.join(taskDir, 'brief.md'), brief);
  if (inputText) writeFile(path.join(taskDir, 'input.md'), inputText);
  writeFile(path.join(taskDir, 'task.json'), JSON.stringify({ id, slug, profile, slot, perm: p.perm, reworkOf, scope, head: headOf(root), ...(k ? { kind: 'curate', consumes: k.consumes } : {}), created: new Date().toISOString() }, null, 2));
  writeFile(path.join(taskDir, 'pre.json'), JSON.stringify({ files: snapshot(root, jobRel(root, absJob)) }));
  renderIndex(absJob);
  console.log(`[jobs-ctl] TASK READY: ${slug} | ${k ? 'curate' : profile} | slot=${slot} | ${p.isolation}${reworkOf ? ` | rework-of=${reworkOf}` : ''}`);
  console.log(`  task_dir: ${relRef(root, taskDir)}`);
}

function cmdVerify(args) {
  const { pos } = parseArgs(args);
  const [jobDir, ref] = pos;
  if (!jobDir || !ref) die('用法: jobs-ctl.mjs verify <job_dir> <Txx>');
  const absJob = path.resolve(jobDir);
  const t = findTask(absJob, ref);
  const pre = t && readJson(path.join(t.dir, 'pre.json'));
  if (!t || !t.meta || !pre) die(`Task 不存在或缺少 task.json / pre.json（须经 task-init 创建）: ${ref}`);
  const root = repoRoot();
  const allow = (readJson(path.join(absJob, 'job.json')) || {}).allow || [];
  const isK = isCurate(t);
  // .jobs/ 不参与快照；curate 不与 exec 并行，因此仍执行源码 diff 与 HEAD 门禁。
  const post = snapshot(root, jobRel(root, absJob));

  const changed = [];
  const warns = [];
  const violations = [];
  for (const k of new Set([...Object.keys(pre.files), ...Object.keys(post)])) {
    if (pre.files[k] === post[k] || underAny(k, allow)) continue;
    if (t.meta.profile === 'exec' && underAny(k, t.meta.scope)) {
      changed.push(k);
      continue;
    }
    const isNew = (post[k] || '').startsWith('??:') && pre.files[k] === undefined;
    if (isNew) warns.push(k);
    else {
      changed.push(k);
      violations.push(k);
    }
  }
  changed.sort();
  writeFile(path.join(t.dir, 'tmp', 'changed.txt'), changed.join('\n') + (changed.length ? '\n' : ''));
  const head = headOf(root);
  if (head !== t.meta.head) violations.push(`Git HEAD 变化（${t.meta.head.slice(0, 7)} -> ${head.slice(0, 7)}）`);

  const sum = readSummary(path.join(t.dir, 'summary.md'));
  const outPath = path.join(t.dir, 'output.md');
  let outText = '';
  const problems = [];
  if (!sum) problems.push('summary.md 缺失（子智能体未完成或中断）');
  else {
    if (!sum.status) problems.push('summary.md 缺少合法 STATUS（DONE|PARTIAL|BLOCKED）');
    if (sum.status === 'BLOCKED' && !sum.type) problems.push('BLOCKED 必须带类型：BLOCKED(超范围|设计缺口|前提不成立|需确认)');
    if (t.meta.profile === 'review' && sum.status === 'DONE' && !sum.verdict) problems.push('review 的 summary.md 缺少 VERDICT: PASS|REJECT');
    if (sum.status === 'DONE' && t.meta.profile !== 'exec') {
      outText = fs.existsSync(outPath) ? fs.readFileSync(outPath, 'utf8') : '';
      if (!outText.trim()) problems.push(`${t.meta.profile} 任务 STATUS=DONE 时必须产出非空 output.md`);
    }
  }
  renderIndex(absJob);

  if (violations.length) {
    console.error(`[jobs-ctl] VERIFY FAIL: ${t.slug} 检测到越权变更`);
    for (const v of violations) console.error(`  - ${v}${v.startsWith('Git') ? '' : t.meta.profile === 'exec' ? '（超出范围）' : '（只读任务不得改动）'}`);
    problems.forEach((x) => console.error(`  - 另: ${x}`));
    console.error('  不采信该结果；调度者严禁自行 git checkout，按 references/escalation.md §2 呈报用户。');
    process.exit(2);
  }
  if (problems.length) {
    console.error(`[jobs-ctl] VERIFY RESULT-INVALID: ${t.slug}`);
    problems.forEach((x) => console.error(`  - ${x}`));
    process.exit(3);
  }
  if (isK && sum.status === 'DONE') {
    const jf = path.join(absJob, 'job.json');
    const job = readJson(jf) || {};
    job.consumed = { ...(job.consumed || {}), ...(t.meta.consumes || {}) };
    writeFile(jf, JSON.stringify(job, null, 2));
  }
  renderKnowledge(absJob);
  const hasOut = sum.status === 'DONE' && t.meta.profile !== 'exec' && !!outText.trim();
  console.log(
    `[jobs-ctl] VERIFY PASS: ${t.slug} | ${profLabel(t.meta)} | STATUS=${statusText(sum)} | VERDICT=${sum.verdict || '-'} | 变更=${changed.length}` +
      (changed.length ? ' | 清单=tmp/changed.txt' : '') +
      (sum.scope ? ` | 建议范围=${sum.scope}` : '') +
      (hasOut ? ` | 输出=${relRef(root, outPath)}` : '')
  );
  warns.slice(0, 5).forEach((w) => console.log(`  ! 范围外新增未跟踪文件: ${w}`));
  if (warns.length > 5) console.log(`  ! …另有 ${warns.length - 5} 个`);
  const ks = knowledgeState(absJob);
  if (ks.pending.length) console.log(`  知识待沉淀: ${ks.pending.map((x) => x.id).join(',')}${ks.curating ? `（curate ${ks.curating.id} 进行中，稍后）` : ` → jobs-ctl curate ${jobDir}`}`);
  if (hasOut && t.meta.profile === 'review') {
    const idxLines = extractIssueIndex(outText);
    if (idxLines.length) {
      console.log('  问题索引:');
      for (const l of idxLines) console.log(`  ${l}`);
    }
  }
}

function cmdStatus(args) {
  const [jobDir] = parseArgs(args).pos;
  if (!jobDir) die('用法: jobs-ctl.mjs status <job_dir>');
  const absJob = path.resolve(jobDir);
  const job = readJson(path.join(absJob, 'job.json'));
  if (!job) die(`无效 Job 目录: ${absJob}`);
  const tasks = listTasks(absJob);
  console.log(`Job: ${absJob}（${job.workflow}，返工上限 ${REWORK_MAX}）`);
  if (!tasks.length) return console.log('  (暂无 Task)');
  const open = [];
  for (const t of tasks) {
    const s = readSummary(path.join(t.dir, 'summary.md'));
    console.log(`  - ${t.slug}: ${profLabel(t.meta)} ${statusText(s)} | VERDICT=${(s && s.verdict) || '-'} | rework=${reworkDepth(tasks, t.meta)}`);
    if (!s || !s.status || s.status !== 'DONE') open.push(t.id);
  }
  if (open.length) console.log(`未完成/待处理: ${open.join(', ')}`);
  const kl = knowledgeLine(absJob);
  if (kl) console.log(kl);
}

function cmdReport(args) {
  const [jobDir] = parseArgs(args).pos;
  if (!jobDir) die('用法: jobs-ctl.mjs report <job_dir>');
  const absJob = path.resolve(jobDir);
  const job = readJson(path.join(absJob, 'job.json'));
  if (!job) die(`无效 Job 目录: ${absJob}`);
  const root = repoRoot();
  const tasks = listTasks(absJob);
  const lines = [`Job: ${absJob}（${job.workflow}，基线 ${job.baseline}）`, '', '| ID | 协议态 | 状态/VERDICT | 核心结论 | 返工 |', '|---|---|---|---|---|'];
  const open = [];
  const unverified = [];
  for (const t of tasks) {
    const s = readSummary(path.join(t.dir, 'summary.md'));
    const st = statusText(s) + (s && s.verdict ? `/${s.verdict}` : '');
    lines.push(`| ${t.id} | ${profLabel(t.meta)} | ${st} | ${((s && s.conclusion) || '').replace(/\|/g, '/').slice(0, 80)} | ${reworkDepth(tasks, t.meta)} |`);
    if (!s || s.status !== 'DONE') open.push(`${t.id}(${st})`);
    if (s && /UNVERIFIED/.test(s.text)) unverified.push(t.id);
  }
  lines.push('');
  const base = job.baselineHead && job.baselineHead !== 'UNBORN' ? job.baselineHead : '';
  if (base) {
    const short = (git(['diff', '--shortstat', base], root) || '').trim();
    const numstat = (git(['diff', '--numstat', base], root) || '').trim().split('\n').filter(Boolean);
    const dirs = {};
    for (const l of numstat) {
      const f = l.split('\t')[2] || '';
      const d = f.split('/').slice(0, 2).join('/');
      dirs[d] = (dirs[d] || 0) + 1;
    }
    lines.push(`改动: ${short || '无已跟踪文件改动'}`);
    Object.entries(dirs).sort((a, b) => b[1] - a[1]).slice(0, 5).forEach(([d, n]) => lines.push(`  - ${d}: ${n} 个文件`));
  }
  const allow = job.allow || [];
  const untracked = Object.entries(snapshot(root, jobRel(root, absJob)))
    .filter(([k, v]) => v.startsWith('??:') && !underAny(k, allow))
    .map(([k]) => k);
  if (untracked.length) lines.push(`新增未跟踪文件: ${untracked.length} 个`);
  if (unverified.length) lines.push(`未验证(UNVERIFIED): ${unverified.join(', ')}`);
  if (open.length) lines.push(`遗留未决: ${open.join(', ')}`);
  const kl = knowledgeLine(absJob);
  if (kl) lines.push(kl);
  lines.push('提示: 未提交改动可由用户 `git checkout -- <文件>` 还原（调度者不代做）。');
  console.log(lines.join('\n'));
}

function cmdCurate(args) {
  const { pos, opt } = parseArgs(args);
  const [jobDir] = pos;
  if (!jobDir) die('用法: jobs-ctl.mjs curate <job_dir> [--slot <slot>]');
  const absJob = path.resolve(jobDir);
  if (!readJson(path.join(absJob, 'job.json'))) die(`无效 Job 目录（请先 init）: ${absJob}`);
  const st = knowledgeState(absJob);
  if (st.curating) die(`不创建: curate ${st.curating.id} 进行中，待其 verify 后再试`);
  if (!st.pending.length) die('不创建: 无待沉淀发现');
  const root = repoRoot();
  const next = Math.max(0, ...listTasks(absJob).map((t) => Number(t.id.slice(1)))) + 1;
  const slug = `T${String(next).padStart(2, '0')}-curate`;
  cmdTaskInit(
    [
      jobDir, slug, '--profile', 'explore', '--slot', opt.slot || 'executor',
      '--role', path.join(SKILL_DIR, 'references', 'curate.md'),
      '--goal', '把待沉淀的 findings 整合进 knowledge/ 主题文章',
      '--done', 'findings 已按关联度整合进 knowledge/<主题>.md（tmp/ 写完整文章后 mv -f 覆盖）',
      '--done', 'output.md 记录每个来源 Task 的去向或丢弃原因'
    ],
    {
      curate: {
        consumes: Object.fromEntries(st.pending.map((x) => [x.id, x.hash])),
        findings: st.pending.map((x) => relRef(root, x.file))
      }
    }
  );
}

function cmdNote(args) {
  const { pos } = parseArgs(args);
  const [jobDir, ...text] = pos;
  if (!jobDir || !text.length) die('用法: jobs-ctl.mjs note <job_dir> "<内容>"');
  const f = path.join(path.resolve(jobDir), 'decisions.md');
  if (!fs.existsSync(f)) die(`无效 Job 目录: ${jobDir}`);
  fs.appendFileSync(f, `- [${new Date().toISOString()}] ${text.join(' ')}\n`, 'utf8');
  console.log('[jobs-ctl] 已记录到 decisions.md');
}

function cmdInstall(args) {
  const { opt } = parseArgs(args);
  const targetDir = opt.target || process.env.JOBS_AGENTS_DIR || '';
  if (!targetDir) die('请通过 --target <subagents_dir> 或环境变量 JOBS_AGENTS_DIR 指定安装目标目录');
  const workerBody = fs.readFileSync(path.join(SKILL_DIR, 'protocol', 'worker.md'), 'utf8').trim();
  const slotsDir = path.join(SKILL_DIR, 'slots');
  const files = fs.readdirSync(slotsDir).filter((f) => f.endsWith('.md'));
  for (const f of files) {
    const src = fs.readFileSync(path.join(slotsDir, f), 'utf8');
    if (!src.includes('<!-- WORKER_PROTOCOL_START -->') || !src.includes('<!-- WORKER_PROTOCOL_END -->')) die(`槽位文件缺少 WORKER_PROTOCOL 标记: ${f}`);
  }
  fs.mkdirSync(targetDir, { recursive: true });
  for (const f of files) {
    let baked = fs
      .readFileSync(path.join(slotsDir, f), 'utf8')
      .replace(/<!-- WORKER_PROTOCOL_START -->[\s\S]*?<!-- WORKER_PROTOCOL_END -->/, () => `<!-- WORKER_PROTOCOL_START -->\n${workerBody}\n<!-- WORKER_PROTOCOL_END -->`);
    const dest = path.join(targetDir, f);
    let kept = false;
    if (!opt.force && fs.existsSync(dest)) {
      const m = fs.readFileSync(dest, 'utf8').match(/^model:\s*.+$/m);
      if (m && /^model:\s*.+$/m.test(baked)) {
        baked = baked.replace(/^model:\s*.+$/m, () => m[0]);
        kept = true;
      }
    }
    fs.writeFileSync(dest, baked, 'utf8');
    console.log(`[jobs-ctl] 已烘焙并安装槽位: ${dest}${kept ? '（已保留本地 model 配置）' : ''}`);
  }
}

function cmdLint() {
  const read = (rel) => fs.readFileSync(path.join(SKILL_DIR, rel), 'utf8');
  const required = [
    'SKILL.md', 'protocol/worker.md', 'references/composition.md', 'references/escalation.md', 'references/curate.md',
    'workflows/full-cycle.md', 'workflows/plan-review.md', 'workflows/exec-verify.md', 'workflows/diagnose-fix.md', 'workflows/council.md',
    'slots/jobs-primary.md', 'slots/jobs-peer.md', 'slots/jobs-executor.md',
    'maint/authoring.md', 'maint/design-notes.md', 'maint/dry-run.md',
    'scripts/jobs-ctl.mjs', 'scripts/jobs-ctl.test.mjs'
  ];
  const errs = required.filter((r) => !fs.existsSync(path.join(SKILL_DIR, r))).map((r) => `缺少文件: ${r}`);
  if (errs.length) die(errs.join('; '), 1);
  const skill = read('SKILL.md');
  if (!skill.startsWith('---\n') || !skill.includes('\nname: jobs\n')) errs.push('SKILL.md 缺少合法 frontmatter (name: jobs)');
  if (!/\ndisable-model-invocation:\s*true\n/.test(skill)) errs.push('SKILL.md 缺少 disable-model-invocation: true');
  const skillBytes = Buffer.byteLength(skill);
  if (skillBytes > 6144) errs.push(`SKILL.md ${skillBytes} 字节，超过 6144 上限（激活即全量加载）`);
  const workerLines = read('protocol/worker.md').split('\n').length;
  if (workerLines > 50) errs.push(`protocol/worker.md 共 ${workerLines} 行，超过 50 行上限（会被烘焙进每个槽位）`);
  for (const s of ['primary', 'peer', 'executor']) {
    const t = read(`slots/jobs-${s}.md`);
    if (!t.includes('<!-- WORKER_PROTOCOL_START -->') || !t.includes('<!-- WORKER_PROTOCOL_END -->')) errs.push(`slots/jobs-${s}.md 缺少 WORKER_PROTOCOL 标记`);
    if (!/^tools:/m.test(t)) errs.push(`slots/jobs-${s}.md 缺少 tools 声明`);
    if (s === 'peer' && /^tools:.*\bEdit\b/m.test(t)) errs.push('slots/jobs-peer.md 的 tools 不得包含 Edit');
  }
  const header = '| 阶段 | 协议态（默认槽位） | 输入 | 返回 → 下一步 |';
  for (const wf of fs.readdirSync(path.join(SKILL_DIR, 'workflows'))) {
    if (!read(`workflows/${wf}`).includes(header)) errs.push(`workflows/${wf} 缺少标准 4 列表头`);
  }
  if (errs.length) die(errs.join('\n  - '), 1);
  console.log(`[jobs-ctl] LINT PASS: ${SKILL_DIR}（SKILL.md ${skillBytes} 字节，worker.md ${workerLines} 行）`);
}

const [cmd, ...rest] = process.argv.slice(2);
const COMMANDS = { install: cmdInstall, init: cmdInit, 'task-init': cmdTaskInit, verify: cmdVerify, status: cmdStatus, report: cmdReport, note: cmdNote, curate: cmdCurate, lint: cmdLint };
if (COMMANDS[cmd]) COMMANDS[cmd](rest);
else {
  console.log(`用法: jobs-ctl.mjs <${Object.keys(COMMANDS).join('|')}> [args]`);
  process.exit(cmd ? 1 : 0);
}
