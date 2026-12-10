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

function makeRepo({ git = true } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jobs-test-'));
  fs.mkdirSync(path.join(dir, 'src'));
  fs.mkdirSync(path.join(dir, 'docs'));
  fs.writeFileSync(path.join(dir, 'src/a.ts'), 'a\n');
  fs.writeFileSync(path.join(dir, 'src/b.ts'), 'b\n');
  fs.writeFileSync(path.join(dir, 'docs/说明.md'), 'x\n');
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
  summary(cwd, 'T01-r', 'STATUS: DONE\nVERDICT: PASS\n');
  const r = ctl(cwd, 'verify', J, 'T01-r');
  assert.equal(r.status, 2);
  assert.match(r.stderr, /docs\/说明\.md/);
});

test('summary.md 缺失 / review 缺 VERDICT / BLOCKED 缺类型 → exit 3', () => {
  const cwd = makeRepo();
  newTask(cwd, 'T01-r', 'review');
  assert.equal(ctl(cwd, 'verify', J, 'T01-r').status, 3);
  summary(cwd, 'T01-r', 'STATUS: DONE\n结论: ok\n');
  assert.equal(ctl(cwd, 'verify', J, 'T01-r').status, 3);
  summary(cwd, 'T01-r', 'STATUS: BLOCKED\n');
  assert.equal(ctl(cwd, 'verify', J, 'T01-r').status, 3);
  summary(cwd, 'T01-r', 'STATUS: BLOCKED(需确认)\n');
  assert.equal(ctl(cwd, 'verify', J, 'T01-r').status, 0);
  summary(cwd, 'T01-r', 'STATUS: DONE\nVERDICT: REJECT\n');
  const r = ctl(cwd, 'verify', J, 'T01-r');
  assert.equal(r.status, 0);
  assert.match(r.stdout, /VERDICT=REJECT/);
});

test('ignore.txt 可豁免测试/构建产物', () => {
  const cwd = makeRepo();
  newTask(cwd, 'T01-r', 'review');
  fs.mkdirSync(path.join(cwd, '.pytest_cache'));
  write(cwd, '.pytest_cache/x', '1');
  summary(cwd, 'T01-r', 'STATUS: DONE\nVERDICT: PASS\n');
  assert.equal(ctl(cwd, 'verify', J, 'T01-r').status, 2);
  fs.appendFileSync(path.join(cwd, J, 'ignore.txt'), '.pytest_cache/\n');
  assert.equal(ctl(cwd, 'verify', J, 'T01-r').status, 0);
});

test('no-git：不检查越权，明确标注 DEGRADED', () => {
  const cwd = makeRepo({ git: false });
  newTask(cwd, 'T01-r', 'review');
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

test('check-brief：未填必填项 / 全仓范围 / blind 引用 summary / 改锁定字段 → exit 4', () => {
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
  setField(cwd, 'T02-r', '隔离模式', 'inherit');
  assert.equal(ctl(cwd, 'check-brief', J, 'T02-r').status, 4);
});

test('返工链：--rework-of 计深度，达上限 exit 5；status 输出 rework', () => {
  const cwd = makeRepo();
  newTask(cwd, 'T01-d', 'design');
  assert.equal(ctl(cwd, 'task-init', J, 'T02-d', '--profile', 'design', '--rework-of', 'T01').status, 0);
  assert.equal(ctl(cwd, 'task-init', J, 'T03-d', '--profile', 'design', '--rework-of', 'T02').status, 0);
  const fuse = ctl(cwd, 'task-init', J, 'T04-d', '--profile', 'design', '--rework-of', 'T03');
  assert.equal(fuse.status, 5);
  assert.ok(!fs.existsSync(path.join(cwd, J, 'tasks/T04-d')));
  assert.match(ctl(cwd, 'status', J).stdout, /T03-d: design .*rework=2/);
});

test('resume：第 3 次接续熔断 exit 5', () => {
  const cwd = makeRepo();
  newTask(cwd, 'T01-e', 'exec');
  assert.equal(ctl(cwd, 'resume', J, 'T01-e').status, 0);
  assert.equal(ctl(cwd, 'resume', J, 'T01-e').status, 0);
  assert.equal(ctl(cwd, 'resume', J, 'T01-e').status, 5);
});

test('install：槽位烘焙 worker 协议；lint 通过', () => {
  const cwd = makeRepo({ git: false });
  const target = path.join(cwd, 'agents');
  assert.equal(ctl(cwd, 'install', '--target', target).status, 0);
  assert.match(fs.readFileSync(path.join(target, 'jobs-peer.md'), 'utf8'), /Jobs Worker Protocol/);
  const r = ctl(cwd, 'lint');
  assert.equal(r.status, 0, r.stdout + r.stderr);
});
