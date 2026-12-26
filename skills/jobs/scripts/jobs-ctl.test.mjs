// 门禁与脚本行为回归：node --test scripts/jobs-ctl.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync, execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const CTL = path.join(path.dirname(fileURLToPath(import.meta.url)), 'jobs-ctl.mjs');
const JOB = '.jobs/j1';

function sh(cwd, cmd, args) {
  return execFileSync(cmd, args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
}

function mkRepo() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jobs-test-'));
  sh(dir, 'git', ['init', '-q']);
  sh(dir, 'git', ['config', 'user.email', 't@t.t']);
  sh(dir, 'git', ['config', 'user.name', 't']);
  fs.mkdirSync(path.join(dir, 'src'));
  fs.mkdirSync(path.join(dir, 'docs'));
  fs.writeFileSync(path.join(dir, 'src/a.js'), 'a\n');
  fs.writeFileSync(path.join(dir, 'docs/readme.md'), 'r\n');
  fs.writeFileSync(path.join(dir, '.gitignore'), '.jobs/\n');
  sh(dir, 'git', ['add', '-A']);
  sh(dir, 'git', ['commit', '-qm', 'init']);
  return dir;
}

function ctl(cwd, args, input) {
  const r = spawnSync('node', [CTL, ...args], { cwd, encoding: 'utf8', input });
  return { code: r.status, out: r.stdout + r.stderr };
}

function setup(workflow = 'ad-hoc', extra = []) {
  const repo = mkRepo();
  const r = ctl(repo, ['init', JOB, '--workflow', workflow, ...extra]);
  assert.equal(r.code, 0, r.out);
  return repo;
}

const taskArgs = (slug, profile, extra = []) => ['task-init', JOB, slug, '--profile', profile, '--goal', 'g', '--done', 'd1', ...extra];
const taskDir = (repo, slug) => path.join(repo, JOB, 'tasks', slug);
const writeSummary = (repo, slug, text) => fs.writeFileSync(path.join(taskDir(repo, slug), 'summary.md'), text);
const writeOutput = (repo, slug, text = '# out\n') => fs.writeFileSync(path.join(taskDir(repo, slug), 'output.md'), text);
const done = (conclusion = 'ok') => `STATUS: DONE\n结论: ${conclusion}\n`;

test('init: 需要 git 仓库；重复 init 跳过；生成 job.json 与 INDEX.md', () => {
  const nogit = fs.mkdtempSync(path.join(os.tmpdir(), 'jobs-nogit-'));
  assert.equal(ctl(nogit, ['init', JOB]).code, 1);
  const repo = setup('full-cycle');
  assert.ok(fs.existsSync(path.join(repo, JOB, 'job.json')));
  assert.match(fs.readFileSync(path.join(repo, JOB, 'INDEX.md'), 'utf8'), /预设流程: full-cycle/);
  assert.match(ctl(repo, ['init', JOB]).out, /已存在/);
  assert.equal(ctl(repo, ['init', '.jobs/j2', '--workflow', 'nope']).code, 4);
});

test('task-init: 一步生成 brief、task.json、pre.json，并刷新 INDEX', () => {
  const repo = setup();
  fs.mkdirSync(path.join(repo, 'roles'));
  fs.writeFileSync(path.join(repo, 'roles/x.md'), 'x\n');
  const r = ctl(repo, taskArgs('T01-scan', 'explore', ['--verify', 'npm test', '--role', 'roles/x.md']));
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /task_dir: \.jobs\/j1\/tasks\/T01-scan/);
  const brief = fs.readFileSync(path.join(taskDir(repo, 'T01-scan'), 'brief.md'), 'utf8');
  assert.match(brief, /协议态: explore/);
  assert.match(brief, /验证命令: npm test/);
  assert.match(brief, /角色: roles\/x\.md/);
  assert.ok(brief.split('\n').length <= 20);
  for (const f of ['task.json', 'pre.json']) assert.ok(fs.existsSync(path.join(taskDir(repo, 'T01-scan'), f)));
  assert.match(fs.readFileSync(path.join(repo, JOB, 'INDEX.md'), 'utf8'), /\| T01 \| explore \| executor \|/);
});

test('task-init: 自定义槽位名称原样保留，不改变 profile', () => {
  const repo = setup();
  const r = ctl(repo, taskArgs('T01-r', 'review', ['--slot', 'my-reviewer.v2']));
  assert.equal(r.code, 0, r.out);
  const meta = JSON.parse(fs.readFileSync(path.join(taskDir(repo, 'T01-r'), 'task.json'), 'utf8'));
  assert.equal(meta.slot, 'my-reviewer.v2');
  assert.equal(meta.profile, 'review');
  assert.match(fs.readFileSync(path.join(repo, JOB, 'INDEX.md'), 'utf8'), /\| T01 \| review \| my-reviewer\.v2 \|/);
});

test('task-init: 显式指定内置槽位可覆盖默认映射；非法槽位名称仍被拒绝', () => {
  const repo = setup();
  const design = ctl(repo, taskArgs('T01-design', 'design', ['--slot', 'peer']));
  assert.equal(design.code, 0, design.out);
  const designMeta = JSON.parse(fs.readFileSync(path.join(taskDir(repo, 'T01-design'), 'task.json'), 'utf8'));
  assert.equal(designMeta.profile, 'design');
  assert.equal(designMeta.slot, 'peer');

  const review = ctl(repo, taskArgs('T02-review', 'review', ['--slot', 'primary']));
  assert.equal(review.code, 0, review.out);
  const reviewMeta = JSON.parse(fs.readFileSync(path.join(taskDir(repo, 'T02-review'), 'task.json'), 'utf8'));
  assert.equal(reviewMeta.profile, 'review');
  assert.equal(reviewMeta.slot, 'primary');
  assert.match(fs.readFileSync(path.join(taskDir(repo, 'T02-review'), 'brief.md'), 'utf8'), /隔离: blind/);

  const invalid = ctl(repo, taskArgs('T03-invalid', 'design', ['--slot', 'bad/name']));
  assert.equal(invalid.code, 4, invalid.out);
  assert.ok(!fs.existsSync(taskDir(repo, 'T03-invalid')));
});

test('task-init: 参数不合规 exit 4 且不创建任何文件', () => {
  const repo = setup();
  const bad = [
    ['task-init', JOB, 'bad', '--profile', 'explore', '--goal', 'g', '--done', 'd'],
    ['task-init', JOB, 'T01-x', '--goal', 'g', '--done', 'd'],
    ['task-init', JOB, 'T01-x', '--profile', 'explore', '--done', 'd'],
    ['task-init', JOB, 'T01-x', '--profile', 'explore', '--goal', 'g'],
    taskArgs('T01-x', 'exec'),
    taskArgs('T01-x', 'exec', ['--scope', '.']),
    taskArgs('T01-x', 'exec', ['--scope', 'src/../etc']),
    taskArgs('T01-x', 'exec', ['--scope', '/abs']),
    taskArgs('T01-x', 'exec', ['--scope', 'src/*.js']),
    taskArgs('T01-x', 'exec', ['--scope', 'node_modules/x']),
    taskArgs('T01-x', 'exec', ['--scope', '.jobs/j1']),
    taskArgs('T01-x', 'explore', ['--scope', 'src']),
    taskArgs('T01-x', 'explore', ['--refs', 'no/such/file']),
    taskArgs('T01-x', 'explore', ['--role', 'no/such/role.md'])
  ];
  for (const a of bad) assert.equal(ctl(repo, a).code, 4, a.join(' '));
  assert.equal(fs.readdirSync(path.join(repo, JOB, 'tasks')).length, 0);
});

test('task-init: 重复 Task ID 被拒绝', () => {
  const repo = setup();
  assert.equal(ctl(repo, taskArgs('T01-a', 'explore')).code, 0);
  assert.equal(ctl(repo, taskArgs('T01-b', 'explore')).code, 4);
});

test('refs: Txx 展开为 output.md / changed.txt；--scope-from 取建议范围；--input - 写 input.md', () => {
  const repo = setup();
  ctl(repo, taskArgs('T01-d', 'design'));
  writeOutput(repo, 'T01-d');
  writeSummary(repo, 'T01-d', `${done()}建议范围: src/a.js, docs\n`);
  const r = ctl(repo, taskArgs('T02-e', 'exec', ['--scope-from', 'T01', '--refs', 'T01']));
  assert.equal(r.code, 0, r.out);
  const brief = fs.readFileSync(path.join(taskDir(repo, 'T02-e'), 'brief.md'), 'utf8');
  assert.match(brief, /范围: src\/a\.js, docs/);
  assert.match(brief, /参考输入: \.jobs\/j1\/tasks\/T01-d\/output\.md/);
  assert.equal(ctl(repo, taskArgs('T03-x', 'exec', ['--scope-from', 'T02'])).code, 4);
  const inp = ctl(repo, taskArgs('T04-i', 'explore', ['--input', '-']), 'LOG LINE\n');
  assert.equal(inp.code, 0, inp.out);
  assert.equal(fs.readFileSync(path.join(taskDir(repo, 'T04-i'), 'input.md'), 'utf8'), 'LOG LINE\n');
  assert.match(fs.readFileSync(path.join(taskDir(repo, 'T04-i'), 'brief.md'), 'utf8'), /input\.md/);
});

test('review 盲审：拒绝 summary.md 与 Job 内其他文件；放行 output.md / changed.txt / 仓库路径', () => {
  const repo = setup();
  ctl(repo, taskArgs('T01-e', 'exec', ['--scope', 'src']));
  writeSummary(repo, 'T01-e', done());
  writeOutput(repo, 'T01-e');
  assert.equal(ctl(repo, taskArgs('T02-r', 'review', ['--refs', 'T01:summary.md'])).code, 4);
  assert.equal(ctl(repo, taskArgs('T02-r', 'review', ['--refs', `${JOB}/INDEX.md`])).code, 4);
  assert.equal(ctl(repo, taskArgs('T02-r', 'review', ['--refs', 'docs/readme.md,T01:output.md'])).code, 0);
  assert.equal(ctl(repo, ['verify', JOB, 'T01']).code, 0);
  assert.equal(ctl(repo, taskArgs('T03-r', 'review', ['--refs', 'T01:tmp/changed.txt'])).code, 0);
});

test('rework: 自动取最新同类 Task 为父；第 3 次返工 exit 5；JOBS_REWORK_MAX 可追加', () => {
  const repo = setup();
  assert.equal(ctl(repo, taskArgs('T01-e', 'exec', ['--scope', 'src'])).code, 0);
  assert.equal(ctl(repo, taskArgs('T02-r', 'review', ['--refs', 'docs/readme.md'])).code, 0);
  assert.match(ctl(repo, taskArgs('T03-e', 'exec', ['--scope', 'src', '--rework'])).out, /rework-of=T01/);
  assert.match(ctl(repo, taskArgs('T04-e', 'exec', ['--scope', 'src', '--rework'])).out, /rework-of=T03/);
  const fuse = ctl(repo, taskArgs('T05-e', 'exec', ['--scope', 'src', '--rework']));
  assert.equal(fuse.code, 5, fuse.out);
  assert.ok(!fs.existsSync(taskDir(repo, 'T05-e')));
  const r = spawnSync('node', [CTL, ...taskArgs('T05-e', 'exec', ['--scope', 'src', '--rework'])], { cwd: repo, encoding: 'utf8', env: { ...process.env, JOBS_REWORK_MAX: '3' } });
  assert.equal(r.status, 0, r.stdout + r.stderr);
});

test('rework: 无同类 Task 时取最新 Task（plan-review 首次修订）；链按 profile 独立计数', () => {
  const repo = setup();
  ctl(repo, taskArgs('T01-r', 'review', ['--refs', 'docs/readme.md']));
  assert.match(ctl(repo, taskArgs('T02-d', 'design', ['--rework'])).out, /rework-of=T01/);
  ctl(repo, taskArgs('T03-e', 'exec', ['--scope', 'src']));
  assert.match(ctl(repo, taskArgs('T04-e', 'exec', ['--scope', 'src', '--rework'])).out, /rework-of=T03/);
  assert.equal(ctl(setup(), taskArgs('T01-x', 'exec', ['--scope', 'src', '--rework'])).code, 4);
});

test('verify: exec 范围内改动通过并生成 changed.txt；INDEX 刷新', () => {
  const repo = setup();
  ctl(repo, taskArgs('T01-e', 'exec', ['--scope', 'src']));
  fs.writeFileSync(path.join(repo, 'src/a.js'), 'changed\n');
  fs.writeFileSync(path.join(repo, 'src/new.js'), 'n\n');
  writeSummary(repo, 'T01-e', done('改完'));
  const r = ctl(repo, ['verify', JOB, 'T01']);
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /变更=2/);
  assert.deepEqual(fs.readFileSync(path.join(taskDir(repo, 'T01-e'), 'tmp/changed.txt'), 'utf8').trim().split('\n'), ['src/a.js', 'src/new.js']);
  assert.match(fs.readFileSync(path.join(repo, JOB, 'INDEX.md'), 'utf8'), /\| T01 \| exec \| primary \| - \| DONE \| 改完 \|/);
});

test('verify: exec 改范围外已有文件 exit 2；只读任务改文件 exit 2', () => {
  const repo = setup();
  ctl(repo, taskArgs('T01-e', 'exec', ['--scope', 'src']));
  fs.writeFileSync(path.join(repo, 'docs/readme.md'), 'oops\n');
  writeSummary(repo, 'T01-e', done());
  const r = ctl(repo, ['verify', JOB, 'T01']);
  assert.equal(r.code, 2);
  assert.match(r.out, /docs\/readme\.md/);
  sh(repo, 'git', ['checkout', '--', 'docs/readme.md']);
  ctl(repo, taskArgs('T02-x', 'explore'));
  fs.writeFileSync(path.join(repo, 'src/a.js'), 'edited\n');
  writeSummary(repo, 'T02-x', done());
  writeOutput(repo, 'T02-x');
  assert.equal(ctl(repo, ['verify', JOB, 'T02']).code, 2);
});

test('verify: 派发前已脏的文件被再次修改也算越权', () => {
  const repo = setup();
  fs.writeFileSync(path.join(repo, 'docs/readme.md'), 'user edit\n');
  ctl(repo, taskArgs('T01-e', 'exec', ['--scope', 'src']));
  fs.writeFileSync(path.join(repo, 'docs/readme.md'), 'worker edit\n');
  writeSummary(repo, 'T01-e', done());
  assert.equal(ctl(repo, ['verify', JOB, 'T01']).code, 2);
});

test('verify: 范围外新增未跟踪文件只告警，不阻断且不混入 changed.txt', () => {
  const repo = setup();
  ctl(repo, taskArgs('T01-e', 'exec', ['--scope', 'src']));
  fs.writeFileSync(path.join(repo, 'stray.log'), 'x\n');
  writeSummary(repo, 'T01-e', done());
  const r = ctl(repo, ['verify', JOB, 'T01']);
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /! 范围外新增未跟踪文件: stray\.log/);
  assert.equal(fs.readFileSync(path.join(taskDir(repo, 'T01-e'), 'tmp/changed.txt'), 'utf8'), '');
});

test('verify: HEAD 变化 exit 2', () => {
  const repo = setup();
  ctl(repo, taskArgs('T01-e', 'exec', ['--scope', 'src']));
  fs.writeFileSync(path.join(repo, 'src/a.js'), 'c\n');
  sh(repo, 'git', ['commit', '-qam', 'sneaky']);
  writeSummary(repo, 'T01-e', done());
  const r = ctl(repo, ['verify', JOB, 'T01']);
  assert.equal(r.code, 2);
  assert.match(r.out, /HEAD 变化/);
});

test('verify: .jobs/ 内的写入（含其他 Task 目录）不触发越权，并行只读任务可各自 verify', () => {
  const repo = setup();
  ctl(repo, taskArgs('T01-a', 'explore'));
  ctl(repo, taskArgs('T02-b', 'explore'));
  for (const s of ['T01-a', 'T02-b']) {
    writeOutput(repo, s);
    writeSummary(repo, s, done(s));
  }
  assert.equal(ctl(repo, ['verify', JOB, 'T01']).code, 0);
  assert.equal(ctl(repo, ['verify', JOB, 'T02']).code, 0);
});

test('verify: --allow 路径对所有 Task 放行（如知识库目录）', () => {
  const repo = setup('ad-hoc', ['--allow', 'agent-docs/knowledge']);
  ctl(repo, taskArgs('T01-x', 'explore'));
  fs.mkdirSync(path.join(repo, 'agent-docs/knowledge'), { recursive: true });
  fs.writeFileSync(path.join(repo, 'agent-docs/knowledge/k1.md'), 'k\n');
  writeOutput(repo, 'T01-x');
  writeSummary(repo, 'T01-x', done());
  const r = ctl(repo, ['verify', JOB, 'T01']);
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /变更=0/);
});

test('verify: 结果不合规 exit 3（无 summary / DONE 缺 output / review 缺 VERDICT / BLOCKED 缺类型 / 非法 STATUS）', () => {
  const repo = setup();
  ctl(repo, taskArgs('T01-x', 'explore'));
  assert.equal(ctl(repo, ['verify', JOB, 'T01']).code, 3);
  assert.ok(fs.existsSync(path.join(taskDir(repo, 'T01-x'), 'tmp/changed.txt')), '失败时也刷新 changed.txt');
  writeSummary(repo, 'T01-x', done());
  assert.equal(ctl(repo, ['verify', JOB, 'T01']).code, 3);
  writeOutput(repo, 'T01-x');
  assert.equal(ctl(repo, ['verify', JOB, 'T01']).code, 0);
  ctl(repo, taskArgs('T02-r', 'review', ['--refs', 'docs/readme.md']));
  writeOutput(repo, 'T02-r');
  writeSummary(repo, 'T02-r', done());
  assert.equal(ctl(repo, ['verify', JOB, 'T02']).code, 3);
  writeSummary(repo, 'T02-r', 'STATUS: DONE\nVERDICT: REJECT\n结论: 有问题\n');
  assert.match(ctl(repo, ['verify', JOB, 'T02']).out, /VERDICT=REJECT/);
  writeSummary(repo, 'T02-r', 'STATUS: BLOCKED\n');
  assert.equal(ctl(repo, ['verify', JOB, 'T02']).code, 3);
  writeSummary(repo, 'T02-r', 'STATUS: BLOCKED(需确认)\n');
  assert.equal(ctl(repo, ['verify', JOB, 'T02']).code, 0);
  writeSummary(repo, 'T02-r', 'STATUS: RUNNING\n');
  assert.equal(ctl(repo, ['verify', JOB, 'T02']).code, 3);
});

test('verify: design 的建议范围写入输出；status / report / note', () => {
  const repo = setup('full-cycle');
  ctl(repo, taskArgs('T01-d', 'design'));
  writeOutput(repo, 'T01-d');
  writeSummary(repo, 'T01-d', `${done('方案')}建议范围: src/a.js\n`);
  assert.match(ctl(repo, ['verify', JOB, 'T01']).out, /建议范围=src\/a\.js/);
  ctl(repo, taskArgs('T02-e', 'exec', ['--scope-from', 'T01']));
  assert.match(ctl(repo, ['status', JOB]).out, /未完成\/待处理: T02/);
  assert.equal(ctl(repo, ['note', JOB, '用户确认方案']).code, 0);
  assert.match(fs.readFileSync(path.join(repo, JOB, 'decisions.md'), 'utf8'), /用户确认方案/);
  fs.writeFileSync(path.join(repo, 'src/a.js'), 'x\n');
  fs.writeFileSync(path.join(repo, 'src/brand-new.js'), 'new\n');
  writeSummary(repo, 'T02-e', 'STATUS: DONE\n结论: 改了\n验证证据: UNVERIFIED\n');
  ctl(repo, ['verify', JOB, 'T02']);
  const rep = ctl(repo, ['report', JOB]);
  assert.equal(rep.code, 0, rep.out);
  assert.match(rep.out, /\| T01 \| design \| DONE \| 方案 \| 0 \|/);
  assert.match(rep.out, /1 file changed/);
  assert.match(rep.out, /新增未跟踪文件: 1 个/);
  assert.match(rep.out, /UNVERIFIED\): T02/);
});

test('install 烘焙 worker.md 并保留已有 model；lint 通过', () => {
  const repo = mkRepo();
  const target = path.join(repo, 'agents');
  assert.equal(ctl(repo, ['install', '--target', target]).code, 0);
  const peer = fs.readFileSync(path.join(target, 'jobs-peer.md'), 'utf8');
  assert.match(peer, /Jobs Worker Protocol/);
  fs.writeFileSync(path.join(target, 'jobs-peer.md'), peer.replace(/^model:.*$/m, 'model: custom-x'));
  assert.equal(ctl(repo, ['install', '--target', target]).code, 0);
  assert.match(fs.readFileSync(path.join(target, 'jobs-peer.md'), 'utf8'), /model: custom-x/);
  assert.equal(ctl(repo, ['install', '--target', target, '--force']).code, 0);
  assert.doesNotMatch(fs.readFileSync(path.join(target, 'jobs-peer.md'), 'utf8'), /custom-x/);
  const lint = ctl(repo, ['lint']);
  assert.equal(lint.code, 0, lint.out);
});

// ---------- 会话级知识沉淀：findings -> curate -> knowledge/ -> KNOWLEDGE.md ----------
const briefOf = (repo, slug) => fs.readFileSync(path.join(taskDir(repo, slug), 'brief.md'), 'utf8');
const writeFindings = (repo, slug, text = '- src/a.js#f — 事实\n') => fs.writeFileSync(path.join(taskDir(repo, slug), 'findings.md'), text);
const KNOW = (repo) => path.join(repo, JOB, 'KNOWLEDGE.md');

// T01 explore 已返回且带 findings，并已建好 T02-curate
function pendingRepo() {
  const repo = setup();
  assert.equal(ctl(repo, taskArgs('T01-scan', 'explore')).code, 0);
  writeOutput(repo, 'T01-scan');
  writeSummary(repo, 'T01-scan', done());
  writeFindings(repo, 'T01-scan');
  const c = ctl(repo, ['curate', JOB]);
  assert.equal(c.code, 0, c.out);
  return repo;
}

test('knowledge: 运行中的 findings 不计；verify 提示待沉淀；curate 建 Task 并串行', () => {
  const repo = setup();
  assert.equal(ctl(repo, taskArgs('T01-scan', 'explore')).code, 0);
  writeFindings(repo, 'T01-scan');
  const none = ctl(repo, ['curate', JOB]);
  assert.equal(none.code, 4);
  assert.match(none.out, /无待沉淀/);
  writeOutput(repo, 'T01-scan');
  writeSummary(repo, 'T01-scan', done());
  const v = ctl(repo, ['verify', JOB, 'T01']);
  assert.equal(v.code, 0, v.out);
  assert.match(v.out, /知识待沉淀: T01 → jobs-ctl curate/);
  const c = ctl(repo, ['curate', JOB]);
  assert.equal(c.code, 0, c.out);
  assert.match(c.out, /T02-curate \| curate \| slot=executor/);
  const brief = briefOf(repo, 'T02-curate');
  assert.match(brief, /额外可写: \.jobs\/j1\/knowledge\//);
  assert.match(brief, /参考输入: .*tasks\/T01-scan\/findings\.md/);
  assert.match(brief, /角色: .*references\/curate\.md/);
  assert.match(fs.readFileSync(path.join(repo, JOB, 'INDEX.md'), 'utf8'), /\| T02 \| curate \| executor \|/);
  const again = ctl(repo, ['curate', JOB]);
  assert.equal(again.code, 4);
  assert.match(again.out, /进行中/);
  assert.match(ctl(repo, ['verify', JOB, 'T01']).out, /curate T02 进行中，稍后/);
});

test('knowledge: curate 仅写 .jobs 时通过；源码或 HEAD 变化仍触发门禁', () => {
  const repo = pendingRepo();
  fs.writeFileSync(path.join(repo, JOB, 'knowledge/order-pricing.md'), '摘要: 折扣叠加顺序\n范围: src/\n## 数据流\n- src/a.js#f — x\n');
  writeOutput(repo, 'T02-curate', '- T01 → order-pricing\n');
  writeSummary(repo, 'T02-curate', done('整合 1 篇'));
  const v = ctl(repo, ['verify', JOB, 'T02']);
  assert.equal(v.code, 0, v.out);
  assert.match(v.out, /VERIFY PASS: T02-curate \| curate/);
  assert.match(fs.readFileSync(KNOW(repo), 'utf8'), /^- order-pricing \| src\/ \| 折扣叠加顺序 \| 4行$/m);
  assert.match(fs.readFileSync(KNOW(repo), 'utf8'), /env 仅在任务涉及构建\/测试\/运行环境时匹配/);
  const next = ctl(repo, ['curate', JOB]);
  assert.equal(next.code, 4);
  assert.match(next.out, /无待沉淀/);
  assert.equal(JSON.parse(fs.readFileSync(path.join(repo, JOB, 'job.json'), 'utf8')).consumed.T01.length, 12);

  const dirtyRepo = pendingRepo();
  fs.writeFileSync(path.join(dirtyRepo, 'src/a.js'), 'changed by curate\n');
  writeOutput(dirtyRepo, 'T02-curate');
  writeSummary(dirtyRepo, 'T02-curate', done());
  const dirty = ctl(dirtyRepo, ['verify', JOB, 'T02']);
  assert.equal(dirty.code, 2, dirty.out);
  assert.match(dirty.out, /src\/a\.js/);

  const headRepo = pendingRepo();
  fs.writeFileSync(path.join(headRepo, 'src/a.js'), 'committed while curate runs\n');
  sh(headRepo, 'git', ['add', 'src/a.js']);
  sh(headRepo, 'git', ['commit', '-qm', 'unexpected commit']);
  writeOutput(headRepo, 'T02-curate');
  writeSummary(headRepo, 'T02-curate', done());
  const head = ctl(headRepo, ['verify', JOB, 'T02']);
  assert.equal(head.code, 2, head.out);
  assert.match(head.out, /Git HEAD 变化/);
});

test('knowledge: curate 默认 executor，显式 --slot 可覆盖', () => {
  const repo = setup();
  assert.equal(ctl(repo, taskArgs('T01-scan', 'explore')).code, 0);
  writeOutput(repo, 'T01-scan');
  writeSummary(repo, 'T01-scan', done());
  writeFindings(repo, 'T01-scan');
  const c = ctl(repo, ['curate', JOB, '--slot', 'primary']);
  assert.equal(c.code, 0, c.out);
  assert.match(c.out, /T02-curate \| curate \| slot=primary/);
  const meta = JSON.parse(fs.readFileSync(path.join(taskDir(repo, 'T02-curate'), 'task.json'), 'utf8'));
  assert.equal(meta.slot, 'primary');
  assert.match(briefOf(repo, 'T02-curate'), /协议态: explore/);
});

test('knowledge: curate 未 DONE 不记账，同一批失败 2 次后放弃且不再提示', () => {
  const repo = pendingRepo();
  writeSummary(repo, 'T02-curate', 'STATUS: PARTIAL\n结论: x\n');
  assert.equal(ctl(repo, ['verify', JOB, 'T02']).code, 0);
  assert.equal(ctl(repo, ['curate', JOB]).code, 0);
  writeSummary(repo, 'T03-curate', 'STATUS: BLOCKED(需确认)\n结论: x\n');
  const v = ctl(repo, ['verify', JOB, 'T03']);
  assert.equal(v.code, 0, v.out);
  assert.doesNotMatch(v.out, /知识待沉淀/);
  const third = ctl(repo, ['curate', JOB]);
  assert.equal(third.code, 4);
  assert.match(third.out, /无待沉淀/);
  assert.match(ctl(repo, ['report', JOB]).out, /已放弃沉淀 T01/);
  assert.equal(ctl(repo, taskArgs('T04-next', 'explore')).code, 0);
  assert.doesNotMatch(briefOf(repo, 'T04-next'), /T01-scan\/findings\.md/);
});

test('knowledge: 非 blind 任务注入待沉淀 findings 与 KNOWLEDGE.md，review 一律不注入；findings 追加后重新待沉淀', () => {
  const repo = pendingRepo();
  assert.equal(ctl(repo, taskArgs('T03-next', 'explore')).code, 0);
  assert.match(briefOf(repo, 'T03-next'), /参考输入: .*T01-scan\/findings\.md/);
  assert.equal(ctl(repo, taskArgs('T04-rev', 'review')).code, 0);
  assert.doesNotMatch(briefOf(repo, 'T04-rev'), /findings\.md|KNOWLEDGE\.md/);
  fs.writeFileSync(path.join(repo, JOB, 'knowledge/a.md'), '摘要: A\n范围: src/\n');
  writeOutput(repo, 'T02-curate');
  writeSummary(repo, 'T02-curate', done());
  assert.equal(ctl(repo, ['verify', JOB, 'T02']).code, 0);
  assert.equal(ctl(repo, taskArgs('T05-later', 'design')).code, 0);
  const b = briefOf(repo, 'T05-later');
  assert.match(b, /KNOWLEDGE\.md/);
  assert.doesNotMatch(b, /findings\.md/);
  writeFindings(repo, 'T01-scan', '- src/a.js#f — 事实\n- 坑: x → y\n');
  assert.match(ctl(repo, ['verify', JOB, 'T01']).out, /知识待沉淀: T01/);
});

test('knowledge: --rework 不以 curate Task 为父；status 显示知识状态', () => {
  const repo = pendingRepo();
  const r = ctl(repo, taskArgs('T03-x', 'explore', ['--rework']));
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /rework-of=T01/);
  const s = ctl(repo, ['status', JOB]).out;
  assert.match(s, /T02-curate: curate RUNNING/);
  assert.match(s, /知识: 待沉淀 T01；curate T02 进行中/);
});

test('KNOWLEDGE.md: 无文章不生成；缺摘要与超长告警；旧 Job 无 knowledge/ 也能渲染', () => {
  const repo = setup();
  assert.ok(!fs.existsSync(KNOW(repo)));
  fs.rmSync(path.join(repo, JOB, 'knowledge'), { recursive: true, force: true });
  const long = '摘要: 长文\n范围: src/, docs/\n' + Array.from({ length: 99 }, (_, i) => `- l${i}`).join('\n') + '\n';
  fs.mkdirSync(path.join(repo, JOB, 'knowledge'));
  fs.writeFileSync(path.join(repo, JOB, 'knowledge/a-long.md'), long);
  fs.writeFileSync(path.join(repo, JOB, 'knowledge/b-bare.md'), '没有头部\n');
  assert.equal(ctl(repo, taskArgs('T01-x', 'explore')).code, 0);
  const idx = fs.readFileSync(KNOW(repo), 'utf8');
  assert.match(idx, /^- a-long \| src\/, docs\/ \| 长文 \| 101行 ⚠超长$/m);
  assert.match(idx, /^- b-bare \| - \| ⚠缺摘要 \| 1行$/m);
  assert.match(briefOf(repo, 'T01-x'), /参考输入: .*KNOWLEDGE\.md/);
});

test('verify: review DONE 输出相对路径与全量问题索引（含 U1），且位于告警与待沉淀之后', () => {
  const repo = pendingRepo();
  ctl(repo, taskArgs('T03-r', 'review'));
  fs.writeFileSync(path.join(repo, 'extra.tmp'), 'x\n');
  const items = Array.from({ length: 17 }, (_, i) => `- Mi${i + 1} src/f${i}.js:${i + 1} — 问题${i + 1}`);
  const out = [
    '# 评审',
    '',
    '## 问题索引',
    '统计: Blocker 0 | Major 0 | Minor 17 | UNVERIFIED 1',
    '- U1 接口超时 — 未能复验',
    ...items,
    '',
    '## 详述',
    '- U1 详情'
  ].join('\n');
  writeOutput(repo, 'T03-r', out);
  writeSummary(repo, 'T03-r', `${done('存在未验证项')}VERDICT: REJECT\n`);
  const v = ctl(repo, ['verify', JOB, 'T03']);
  assert.equal(v.code, 0, v.out);
  assert.match(v.out, /\| 输出=\.jobs\/j1\/tasks\/T03-r\/output\.md/);
  const warnPos = v.out.indexOf('! 范围外新增未跟踪文件: extra.tmp');
  const knowPos = v.out.indexOf('知识待沉淀:');
  const idxPos = v.out.indexOf('  问题索引:');
  assert.ok(warnPos > 0 && knowPos > warnPos && idxPos > knowPos, v.out);
  assert.match(v.out, /- U1 接口超时 — 未能复验/);
  for (let i = 1; i <= 17; i++) assert.match(v.out, new RegExp(`- Mi${i} src/f${i - 1}\\.js:${i} — 问题${i}`));
  assert.doesNotMatch(v.out, /- U1 详情/);
});

test('verify: 问题索引结构容错（### 子标题、空行/---、CRLF、181 码点截断、### 问题索引跳过）', () => {
  const repo = setup();
  ctl(repo, taskArgs('T01-r', 'review'));
  const longLine = '- B1 ' + '中'.repeat(195);
  const out = [
    '## 问题索引',
    '',
    '---',
    '### Blocker',
    longLine,
    '- M1 [既有] a.js:1 — 保留',
    '',
    '## 判据核验',
    '- 不应出现'
  ].join('\r\n');
  writeOutput(repo, 'T01-r', out);
  writeSummary(repo, 'T01-r', `${done('有阻塞')}VERDICT: REJECT\n`);
  const v1 = ctl(repo, ['verify', JOB, 'T01']);
  assert.equal(v1.code, 0, v1.out);
  const lines = v1.out.split(/\r?\n/);
  const hit = lines.find((l) => l.startsWith('  - B1 '));
  assert.ok(hit, v1.out);
  assert.equal(Array.from(hit.slice(2)).length, 181);
  assert.ok(hit.endsWith('…'));
  assert.match(v1.out, /### Blocker/);
  assert.match(v1.out, /- M1 \[既有\] a\.js:1 — 保留/);
  assert.doesNotMatch(v1.out, /---/);
  assert.doesNotMatch(v1.out, /不应出现/);

  ctl(repo, taskArgs('T02-r', 'review'));
  writeOutput(repo, 'T02-r', '### 问题索引\n- B1 不合规层级\n### 其他\n');
  writeSummary(repo, 'T02-r', `${done('过')}VERDICT: PASS\n`);
  const v2 = ctl(repo, ['verify', JOB, 'T02']);
  assert.equal(v2.code, 0, v2.out);
  assert.match(v2.out, /\| 输出=\.jobs\/j1\/tasks\/T02-r\/output\.md/);
  assert.doesNotMatch(v2.out, /问题索引:/);

  ctl(repo, taskArgs('T03-r', 'review'));
  writeOutput(repo, 'T03-r', '## 问题索引\n\n---\n\n## 正文\n');
  writeSummary(repo, 'T03-r', `${done('空索引')}VERDICT: PASS\n`);
  const v3 = ctl(repo, ['verify', JOB, 'T03']);
  assert.equal(v3.code, 0, v3.out);
  assert.doesNotMatch(v3.out, /问题索引:/);
});

test('verify: PARTIAL/BLOCKED 不打印输出路径与索引；非 review（含 curate）不提取索引', () => {
  const repo = setup();
  const indexed = '## 问题索引\n统计: Blocker 1 | Major 0 | Minor 0 | UNVERIFIED 0\n- B1 x.js:1 — 错\n';
  ctl(repo, taskArgs('T01-r', 'review'));
  writeOutput(repo, 'T01-r', indexed);
  writeSummary(repo, 'T01-r', 'STATUS: PARTIAL\n结论: 中断\n');
  const vp = ctl(repo, ['verify', JOB, 'T01']);
  assert.equal(vp.code, 0, vp.out);
  assert.doesNotMatch(vp.out, /\| 输出=/);
  assert.doesNotMatch(vp.out, /问题索引:/);

  writeSummary(repo, 'T01-r', 'STATUS: BLOCKED(需确认)\n结论: 环境受阻\n');
  const vb = ctl(repo, ['verify', JOB, 'T01']);
  assert.equal(vb.code, 0, vb.out);
  assert.doesNotMatch(vb.out, /\| 输出=/);
  assert.doesNotMatch(vb.out, /问题索引:/);

  ctl(repo, taskArgs('T02-x', 'explore'));
  writeOutput(repo, 'T02-x', indexed);
  writeSummary(repo, 'T02-x', done('探测完成'));
  fs.writeFileSync(path.join(taskDir(repo, 'T02-x'), 'findings.md'), '- a.js#x — 事实\n');
  const vx = ctl(repo, ['verify', JOB, 'T02']);
  assert.equal(vx.code, 0, vx.out);
  assert.match(vx.out, /\| 输出=\.jobs\/j1\/tasks\/T02-x\/output\.md/);
  assert.doesNotMatch(vx.out, /问题索引:/);

  ctl(repo, taskArgs('T03-d', 'design'));
  writeOutput(repo, 'T03-d', indexed);
  writeSummary(repo, 'T03-d', done('设计完成'));
  const vd = ctl(repo, ['verify', JOB, 'T03']);
  assert.equal(vd.code, 0, vd.out);
  assert.match(vd.out, /\| 输出=\.jobs\/j1\/tasks\/T03-d\/output\.md/);
  assert.doesNotMatch(vd.out, /问题索引:/);

  assert.equal(ctl(repo, ['curate', JOB]).code, 0);
  writeOutput(repo, 'T04-curate', indexed);
  writeSummary(repo, 'T04-curate', done('沉淀完成'));
  const vc = ctl(repo, ['verify', JOB, 'T04']);
  assert.equal(vc.code, 0, vc.out);
  assert.match(vc.out, /\| 输出=\.jobs\/j1\/tasks\/T04-curate\/output\.md/);
  assert.doesNotMatch(vc.out, /问题索引:/);
});

const readBrief = (repo, slug) => fs.readFileSync(path.join(taskDir(repo, slug), 'brief.md'), 'utf8');
const writeTaskFile = (repo, slug, rel, text) => {
  const f = path.join(taskDir(repo, slug), rel);
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, text);
};

test('blind: 只注入已返回 Task 的 env 行，去重，不带其他 findings 与路径', () => {
  const repo = setup();
  ctl(repo, taskArgs('T01-d', 'design'));
  writeOutput(repo, 'T01-d');
  writeSummary(repo, 'T01-d', done());
  writeTaskFile(repo, 'T01-d', 'findings.md', '- env: 无 jsdom → 用 VM\n- env：无 jsdom → 用 VM\n- src/a.js#x — 业务事实\n- 坑: 业务坑 → 规避\n');
  ctl(repo, taskArgs('T02-running', 'explore'));
  writeTaskFile(repo, 'T02-running', 'findings.md', '- env: 未完成任务的行\n');
  assert.equal(ctl(repo, taskArgs('T03-r', 'review', ['--refs', 'T01'])).code, 0);
  const brief = readBrief(repo, 'T03-r');
  assert.equal(brief.match(/无 jsdom/g).length, 1);
  assert.doesNotMatch(brief, /业务|未完成任务|findings\.md|KNOWLEDGE/);
  ctl(repo, taskArgs('T04-d', 'design'));
  assert.doesNotMatch(readBrief(repo, 'T04-d'), /环境提示/);
});

test('refs: 引用 output.md 时连带 tmp/verify/；changed.txt 不连带；其他 tmp 仍拦截', () => {
  const repo = setup();
  ctl(repo, taskArgs('T01-d', 'design'));
  writeOutput(repo, 'T01-d');
  writeTaskFile(repo, 'T01-d', 'tmp/verify/sim.mjs', '1\n');
  writeTaskFile(repo, 'T01-d', 'tmp/changed.txt', '');
  assert.equal(ctl(repo, taskArgs('T02-r', 'review', ['--refs', 'T01'])).code, 0);
  assert.match(readBrief(repo, 'T02-r'), /tasks\/T01-d\/tmp\/verify\//);
  assert.equal(ctl(repo, taskArgs('T03-r', 'review', ['--refs', 'T01:tmp/changed.txt'])).code, 0);
  assert.doesNotMatch(readBrief(repo, 'T03-r'), /tmp\/verify/);
  assert.equal(ctl(repo, taskArgs('T04-r', 'review', ['--refs', 'T01:tmp/verify/sim.mjs'])).code, 4);
});
