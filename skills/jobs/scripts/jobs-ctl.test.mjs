// 回归自测：node --test scripts/jobs-ctl.test.mjs（仅维护时运行，运行时不加载）
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const CTL = path.join(path.dirname(fileURLToPath(import.meta.url)), 'jobs-ctl.mjs');
const sh = (cmd, args, cwd) => spawnSync(cmd, args, { cwd, encoding: 'utf8' });

function makeRepo({ git = true, ignoreJobs = false } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jobs-test-'));
  fs.mkdirSync(path.join(dir, 'src'));
  fs.mkdirSync(path.join(dir, 'docs'));
  fs.mkdirSync(path.join(dir, 'dist'));
  fs.writeFileSync(path.join(dir, 'src/a.ts'), 'a\n');
  fs.writeFileSync(path.join(dir, 'src/b.ts'), 'b\n');
  fs.writeFileSync(path.join(dir, 'docs/说明.md'), 'x\n');
  fs.writeFileSync(path.join(dir, 'dist/tracked.js'), 'v1\n');
  if (ignoreJobs) fs.writeFileSync(path.join(dir, '.gitignore'), '.jobs/\n');
  if (git) {
    sh('git', ['init', '-q'], dir);
    sh('git', ['config', 'user.email', 't@t'], dir);
    sh('git', ['config', 'user.name', 't'], dir);
    sh('git', ['add', '-A'], dir);
    sh('git', ['commit', '-qm', 'init'], dir);
  }
  return dir;
}
const ctl = (cwd, ...args) => sh('node', [CTL, ...args], cwd);
const J = '.jobs/j';
const write = (cwd, rel, text) => fs.writeFileSync(path.join(cwd, rel), text);
const setField = (cwd, slug, label, value) => {
  const f = path.join(cwd, J, 'tasks', slug, 'brief.md');
  fs.writeFileSync(f, fs.readFileSync(f, 'utf8').replace(new RegExp(`^- ${label}[:：].*$`, 'm'), `- ${label}: ${value}`));
};
function newTask(cwd, slug, profile, extra = []) {
  ctl(cwd, 'init', J);
  const r = ctl(cwd, 'task-init', J, slug, '--profile', profile, ...extra);
  assert.equal(r.status, 0, r.stderr);
}
const summary = (cwd, slug, text) => write(cwd, `${J}/tasks/${slug}/summary.md`, text);
const output = (cwd, slug, text = '# Output\nok\n') => write(cwd, `${J}/tasks/${slug}/output.md`, text);

test('exec：范围内修改（首个 porcelain 条目为 " M"）应通过，并写出 changed.txt', () => {
  const cwd = makeRepo();
  newTask(cwd, 'T01-e', 'exec');
  setField(cwd, 'T01-e', '范围', 'src/a.ts');
  write(cwd, 'src/a.ts', 'a2\n');
  summary(cwd, 'T01-e', 'STATUS: DONE\n结论: ok\n');
  const r = ctl(cwd, 'verify', J, 'T01-e');
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.equal(fs.readFileSync(path.join(cwd, J, 'tasks/T01-e/tmp/changed.txt'), 'utf8'), 'src/a.ts\n');
});

test('exec：范围外修改 → exit 2', () => {
  const cwd = makeRepo();
  newTask(cwd, 'T01-e', 'exec');
  setField(cwd, 'T01-e', '范围', 'src/a.ts');
  write(cwd, 'src/b.ts', 'b2\n');
  summary(cwd, 'T01-e', 'STATUS: DONE\n');
  assert.equal(ctl(cwd, 'verify', J, 'T01-e').status, 2);
});

test('review(readonly)：开工前已脏的中文文件被二次修改 → exit 2', () => {
  const cwd = makeRepo();
  write(cwd, 'docs/说明.md', 'dirty1\n');
  newTask(cwd, 'T01-r', 'review');
  write(cwd, 'docs/说明.md', 'dirty2\n');
  output(cwd, 'T01-r');
  summary(cwd, 'T01-r', 'STATUS: DONE\nVERDICT: PASS\n');
  const r = ctl(cwd, 'verify', J, 'T01-r');
  assert.equal(r.status, 2);
  assert.match(r.stderr, /docs\/说明\.md/);
});

test('summary.md 缺失 / review 缺 VERDICT / BLOCKED 缺类型 / DONE 缺 output.md → exit 3', () => {
  const cwd = makeRepo();
  newTask(cwd, 'T01-r', 'review');
  assert.equal(ctl(cwd, 'verify', J, 'T01-r').status, 3);
  summary(cwd, 'T01-r', 'STATUS: DONE\n结论: ok\n');
  assert.equal(ctl(cwd, 'verify', J, 'T01-r').status, 3);
  summary(cwd, 'T01-r', 'STATUS: BLOCKED\n');
  assert.equal(ctl(cwd, 'verify', J, 'T01-r').status, 3);
  summary(cwd, 'T01-r', 'STATUS: BLOCKED(需确认)\n');
  assert.equal(ctl(cwd, 'verify', J, 'T01-r').status, 0);
  summary(cwd, 'T01-r', 'STATUS: PARTIAL\n结论: 中断\n');
  assert.equal(ctl(cwd, 'verify', J, 'T01-r').status, 0);
  summary(cwd, 'T01-r', 'STATUS: DONE\nVERDICT: REJECT\n');
  assert.equal(ctl(cwd, 'verify', J, 'T01-r').status, 3);
  output(cwd, 'T01-r', '   \n');
  assert.equal(ctl(cwd, 'verify', J, 'T01-r').status, 3);
  output(cwd, 'T01-r', '# Findings\n- Major: issue\n');
  const r = ctl(cwd, 'verify', J, 'T01-r');
  assert.equal(r.status, 0);
  assert.match(r.stdout, /VERDICT=REJECT/);
});

test('ignore.txt 可豁免未跟踪测试/构建产物，但不得静默豁免已跟踪文件', () => {
  const cwd = makeRepo();
  newTask(cwd, 'T01-r', 'review');
  fs.mkdirSync(path.join(cwd, '.pytest_cache'));
  write(cwd, '.pytest_cache/x', '1');
  output(cwd, 'T01-r');
  summary(cwd, 'T01-r', 'STATUS: DONE\nVERDICT: PASS\n');
  assert.equal(ctl(cwd, 'verify', J, 'T01-r').status, 2);
  fs.appendFileSync(path.join(cwd, J, 'ignore.txt'), '.pytest_cache/\n');
  // 未传 --sync-ignore 时，ignore.txt 自身改动也会被拦截（防 Worker 篡改）
  assert.equal(ctl(cwd, 'verify', J, 'T01-r').status, 2);
  // 调度者确认后使用 --sync-ignore 重验通过
  assert.equal(ctl(cwd, 'verify', J, 'T01-r', '--sync-ignore').status, 0);

  // 已跟踪文件即使位于默认忽略目录 dist/ 或写入 ignore.txt 也必须判越权
  write(cwd, 'dist/tracked.js', 'v2\n');
  assert.equal(ctl(cwd, 'verify', J, 'T01-r').status, 2);
});

test('.jobs/ 内部保护：修改 INDEX.md 或其他 Task 文件 → exit 2（含 .gitignore 场景）', () => {
  const cwd = makeRepo({ ignoreJobs: true });
  newTask(cwd, 'T01-x', 'explore');
  output(cwd, 'T01-x');
  summary(cwd, 'T01-x', 'STATUS: DONE\n');
  assert.equal(ctl(cwd, 'verify', J, 'T01-x').status, 0);

  newTask(cwd, 'T02-x', 'explore');
  setField(cwd, 'T02-x', '目标', '探索');
  setField(cwd, 'T02-x', '完成判据', '完成');
  // 调度者更新 INDEX.md 后运行 check-brief 刷新最终快照
  fs.appendFileSync(path.join(cwd, J, 'INDEX.md'), '| T02 | 探索 | explore | executor | - | 无 | RUNNING | - |\n');
  assert.equal(ctl(cwd, 'check-brief', J, 'T02-x').status, 0);

  output(cwd, 'T02-x');
  summary(cwd, 'T02-x', 'STATUS: DONE\n');
  assert.equal(ctl(cwd, 'verify', J, 'T02-x').status, 0);

  // Worker 篡改 INDEX.md → exit 2
  fs.appendFileSync(path.join(cwd, J, 'INDEX.md'), 'tampered\n');
  assert.equal(ctl(cwd, 'verify', J, 'T02-x').status, 2);

  // 恢复 INDEX.md，改为篡改 T01 的 output.md → exit 2
  newTask(cwd, 'T03-x', 'explore');
  output(cwd, 'T03-x');
  summary(cwd, 'T03-x', 'STATUS: DONE\n');
  write(cwd, `${J}/tasks/T01-x/output.md`, 'tampered\n');
  assert.equal(ctl(cwd, 'verify', J, 'T03-x').status, 2);
});

test('--parallel：允许新建 knowledge/ 文件，但修改既有 knowledge/ 文件 → exit 2', () => {
  const cwd = makeRepo({ ignoreJobs: true });
  ctl(cwd, 'init', J);
  write(cwd, `${J}/knowledge/old.md`, 'v1\n');
  assert.equal(ctl(cwd, 'task-init', J, 'T01-p', '--profile', 'explore', '--parallel').status, 0);
  write(cwd, `${J}/knowledge/new.md`, 'fresh\n');
  output(cwd, 'T01-p');
  summary(cwd, 'T01-p', 'STATUS: DONE\n');
  assert.equal(ctl(cwd, 'verify', J, 'T01-p').status, 0);

  write(cwd, `${J}/knowledge/old.md`, 'v2\n');
  assert.equal(ctl(cwd, 'verify', J, 'T01-p').status, 2);
});

test('HEAD 与暂存区变更检测：git commit 或 git add 均 → exit 2', () => {
  const cwd = makeRepo({ ignoreJobs: true });
  newTask(cwd, 'T01-x', 'explore');
  write(cwd, 'src/a.ts', 'committed\n');
  sh('git', ['add', 'src/a.ts'], cwd);
  sh('git', ['commit', '-qm', 'worker commit'], cwd);
  output(cwd, 'T01-x');
  summary(cwd, 'T01-x', 'STATUS: DONE\n');
  const r = ctl(cwd, 'verify', J, 'T01-x');
  assert.equal(r.status, 2);
  assert.match(r.stderr, /HEAD/);

  // 已脏文件被 Worker 执行 git add（仅改变 index 状态）也必须被检出
  write(cwd, 'src/b.ts', 'dirty-before\n');
  newTask(cwd, 'T02-x', 'explore');
  sh('git', ['add', 'src/b.ts'], cwd);
  output(cwd, 'T02-x');
  summary(cwd, 'T02-x', 'STATUS: DONE\n');
  assert.equal(ctl(cwd, 'verify', J, 'T02-x').status, 2);
});

test('no-git：不检查越权，明确标注 DEGRADED', () => {
  const cwd = makeRepo({ git: false });
  newTask(cwd, 'T01-r', 'review');
  output(cwd, 'T01-r');
  summary(cwd, 'T01-r', 'STATUS: DONE\nVERDICT: PASS\n');
  const r = ctl(cwd, 'verify', J, 'T01-r');
  assert.equal(r.status, 0);
  assert.match(r.stdout, /DEGRADED/);
});

test('brief 全角冒号字段仍可解析', () => {
  const cwd = makeRepo();
  newTask(cwd, 'T01-e', 'exec');
  const f = path.join(cwd, J, 'tasks/T01-e/brief.md');
  fs.writeFileSync(f, fs.readFileSync(f, 'utf8').replace(/^- 范围: .*$/m, '- 范围：src/a.ts').replace(/^- 权限: /m, '- 权限：'));
  write(cwd, 'src/a.ts', 'a2\n');
  summary(cwd, 'T01-e', 'STATUS: DONE\n');
  assert.equal(ctl(cwd, 'verify', J, 'T01-e').status, 0);
});

test('check-brief 与 verify：锁定字段对照 task.json（成组篡改 profile+权限也拦截）', () => {
  const cwd = makeRepo();
  newTask(cwd, 'T01-e', 'exec');
  assert.equal(ctl(cwd, 'check-brief', J, 'T01-e').status, 4);
  setField(cwd, 'T01-e', '目标', '改 a');
  setField(cwd, 'T01-e', '完成判据', 'a 已改');
  setField(cwd, 'T01-e', '范围', '全仓');
  assert.equal(ctl(cwd, 'check-brief', J, 'T01-e').status, 4);
  setField(cwd, 'T01-e', '范围', 'src/a.ts');
  assert.equal(ctl(cwd, 'check-brief', J, 'T01-e').status, 0);

  newTask(cwd, 'T02-r', 'review');
  setField(cwd, 'T02-r', '目标', '审');
  setField(cwd, 'T02-r', '完成判据', '无 Blocker');
  assert.equal(ctl(cwd, 'check-brief', J, 'T02-r').status, 0);
  setField(cwd, 'T02-r', '参考输入', '.jobs/j/tasks/T01-e/summary.md');
  assert.equal(ctl(cwd, 'check-brief', J, 'T02-r').status, 4);
  setField(cwd, 'T02-r', '参考输入', '.jobs/j/tasks/T01-e/tmp/changed.txt');

  // 仅将 review 的槽位改为 primary → check-brief exit 4
  setField(cwd, 'T02-r', '槽位', 'primary');
  assert.equal(ctl(cwd, 'check-brief', J, 'T02-r').status, 4);
  setField(cwd, 'T02-r', '槽位', 'peer');

  // 将 review 成组篡改为另一组合法的 exec + scoped-write + inherit + primary
  setField(cwd, 'T02-r', '协议态', 'exec');
  setField(cwd, 'T02-r', '权限', 'scoped-write');
  setField(cwd, 'T02-r', '隔离模式', 'inherit');
  setField(cwd, 'T02-r', '槽位', 'primary');
  setField(cwd, 'T02-r', '范围', 'src/a.ts');
  assert.equal(ctl(cwd, 'check-brief', J, 'T02-r').status, 4);
  output(cwd, 'T02-r');
  summary(cwd, 'T02-r', 'STATUS: DONE\nVERDICT: PASS\n');
  assert.equal(ctl(cwd, 'verify', J, 'T02-r').status, 2);
});

test('task-init：拒绝非法 Task ID，且默认禁止覆盖已存在 Task 的 snap-pre', () => {
  const cwd = makeRepo();
  ctl(cwd, 'init', J);
  assert.notEqual(ctl(cwd, 'task-init', J, '../evil', '--profile', 'explore').status, 0);
  assert.notEqual(ctl(cwd, 'task-init', J, 'a/b', '--profile', 'explore').status, 0);
  assert.equal(ctl(cwd, 'task-init', J, 'T01-x', '--profile', 'explore').status, 0);
  const snapPath = path.join(cwd, J, 'tasks/T01-x/tmp/snap-pre.json');
  const snapBefore = fs.readFileSync(snapPath, 'utf8');
  write(cwd, 'src/a.ts', 'dirty\n');
  assert.notEqual(ctl(cwd, 'task-init', J, 'T01-x', '--profile', 'explore').status, 0);
  assert.equal(fs.readFileSync(snapPath, 'utf8'), snapBefore);
});

test('返工链：禁止同父分叉断链，连续链达上限 exit 5；status 列出 BLOCKED 待处理', () => {
  const cwd = makeRepo();
  newTask(cwd, 'T01-d', 'design');
  assert.equal(ctl(cwd, 'task-init', J, 'T02-d', '--profile', 'design', '--rework-of', 'T01').status, 0);
  // 重复指向 T01 形成断链分叉 → 拒绝创建
  assert.notEqual(ctl(cwd, 'task-init', J, 'T03-fork', '--profile', 'design', '--rework-of', 'T01').status, 0);
  assert.ok(!fs.existsSync(path.join(cwd, J, 'tasks/T03-fork')));

  assert.equal(ctl(cwd, 'task-init', J, 'T03-d', '--profile', 'design', '--rework-of', 'T02').status, 0);
  const fuse = ctl(cwd, 'task-init', J, 'T04-d', '--profile', 'design', '--rework-of', 'T03');
  assert.equal(fuse.status, 5);
  assert.ok(!fs.existsSync(path.join(cwd, J, 'tasks/T04-d')));

  summary(cwd, 'T03-d', 'STATUS: BLOCKED(需确认)\n结论: 等待确认\n');
  const st = ctl(cwd, 'status', J).stdout;
  assert.match(st, /T03-d: design BLOCKED\(需确认\).*rework=2/);
  assert.match(st, /未完成\/待处理:.*T03-d/);
});

test('resume：第 3 次接续熔断 exit 5，且不误报 run.log 越权', () => {
  const cwd = makeRepo({ ignoreJobs: true });
  newTask(cwd, 'T01-e', 'exec');
  assert.equal(ctl(cwd, 'resume', J, 'T01-e').status, 0);
  summary(cwd, 'T01-e', 'STATUS: DONE\n');
  assert.equal(ctl(cwd, 'verify', J, 'T01-e').status, 0);
  assert.equal(ctl(cwd, 'resume', J, 'T01-e').status, 0);
  assert.equal(ctl(cwd, 'resume', J, 'T01-e').status, 5);
});

test('install：烘焙 worker 协议，重复安装默认保留本地 model，--force 覆写；lint 通过', () => {
  const cwd = makeRepo({ git: false });
  const target = path.join(cwd, 'agents');
  assert.equal(ctl(cwd, 'install', '--target', target).status, 0);
  const peerFile = path.join(target, 'jobs-peer.md');
  assert.match(fs.readFileSync(peerFile, 'utf8'), /Jobs Worker Protocol/);

  // 模拟用户本地调整 model
  fs.writeFileSync(peerFile, fs.readFileSync(peerFile, 'utf8').replace(/^model:.*$/m, 'model: custom-peer-model'));
  assert.equal(ctl(cwd, 'install', '--target', target).status, 0);
  assert.match(fs.readFileSync(peerFile, 'utf8'), /^model: custom-peer-model$/m);

  assert.equal(ctl(cwd, 'install', '--target', target, '--force').status, 0);
  assert.match(fs.readFileSync(peerFile, 'utf8'), /^model: opus$/m);

  const r = ctl(cwd, 'lint');
  assert.equal(r.status, 0, r.stdout + r.stderr);
});
