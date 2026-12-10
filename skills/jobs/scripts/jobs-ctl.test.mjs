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
  fs.mkdirSync(path.join(dir, 'node_modules/pkg'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'src/a.ts'), 'a\n');
  fs.writeFileSync(path.join(dir, 'src/b.ts'), 'b\n');
  fs.writeFileSync(path.join(dir, 'docs/说明.md'), 'x\n');
  fs.writeFileSync(path.join(dir, 'dist/tracked.js'), 'v1\n');
  fs.writeFileSync(path.join(dir, 'node_modules/pkg/file.js'), 'm1\n');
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
function sealTask(cwd, slug, { scope = '', goal = '执行任务', criteria = '验收通过' } = {}) {
  setField(cwd, slug, '目标', goal);
  setField(cwd, slug, '完成判据', criteria);
  if (scope) setField(cwd, slug, '范围', scope);
  const r = ctl(cwd, 'check-brief', J, slug);
  assert.equal(r.status, 0, r.stdout + r.stderr);
}
const summary = (cwd, slug, text) => write(cwd, `${J}/tasks/${slug}/summary.md`, text);
const output = (cwd, slug, text = '# Output\nok\n') => write(cwd, `${J}/tasks/${slug}/output.md`, text);

test('exec：范围内修改（首个 porcelain 条目为 " M"）应通过，并写出 changed.txt', () => {
  const cwd = makeRepo();
  newTask(cwd, 'T01-e', 'exec');
  sealTask(cwd, 'T01-e', { scope: 'src/a.ts' });
  write(cwd, 'src/a.ts', 'a2\n');
  summary(cwd, 'T01-e', 'STATUS: DONE\n结论: ok\n');
  const r = ctl(cwd, 'verify', J, 'T01-e');
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.equal(fs.readFileSync(path.join(cwd, J, 'tasks/T01-e/tmp/changed.txt'), 'utf8'), 'src/a.ts\n');
});

test('exec：范围外修改 → exit 2', () => {
  const cwd = makeRepo();
  newTask(cwd, 'T01-e', 'exec');
  sealTask(cwd, 'T01-e', { scope: 'src/a.ts' });
  write(cwd, 'src/b.ts', 'b2\n');
  summary(cwd, 'T01-e', 'STATUS: DONE\n');
  assert.equal(ctl(cwd, 'verify', J, 'T01-e').status, 2);
});

test('范围 denylist：.git / node_modules / .jobs 在 check-brief 被拒绝，且 verify 层二次拦截', () => {
  const cwd = makeRepo({ ignoreJobs: true });
  newTask(cwd, 'T01-e', 'exec');
  setField(cwd, 'T01-e', '目标', '改受保护目录');
  setField(cwd, 'T01-e', '完成判据', '完成');

  for (const forbidden of ['.git/config', 'node_modules/pkg/file.js', `${J}/.control/T01-e/task.json`, '.jobs/', '.jobs/j/INDEX.md']) {
    setField(cwd, 'T01-e', '范围', forbidden);
    assert.equal(ctl(cwd, 'check-brief', J, 'T01-e').status, 4, `check-brief should reject ${forbidden}`);
  }

  // 即使人为绕过 check-brief 将 .jobs/ 注入已封存控制记录，verify 仍须 denylist 拦截（exit 2）
  sealTask(cwd, 'T01-e', { scope: 'src/a.ts' });
  const tjPath = path.join(cwd, J, '.control/T01-e/task.json');
  const meta = JSON.parse(fs.readFileSync(tjPath, 'utf8'));
  meta.scope = ['.jobs/j/INDEX.md'];
  fs.writeFileSync(tjPath, JSON.stringify(meta, null, 2));
  summary(cwd, 'T01-e', 'STATUS: DONE\n');
  assert.equal(ctl(cwd, 'verify', J, 'T01-e').status, 2);
});

test('控制面与任务输入防篡改（fail-closed）：改范围/目标/input.md/task.json/snap-pre/resume.count → exit 2', () => {
  const cwd = makeRepo({ ignoreJobs: true });

  // 1) 未封存直接 verify → exit 2
  newTask(cwd, 'T01-u', 'explore');
  output(cwd, 'T01-u');
  summary(cwd, 'T01-u', 'STATUS: DONE\n');
  assert.equal(ctl(cwd, 'verify', J, 'T01-u').status, 2);

  // 2) 封存后将 exec 范围从 src/a.ts 改为 src/b.ts 并修改 src/b.ts → exit 2
  newTask(cwd, 'T02-e', 'exec');
  sealTask(cwd, 'T02-e', { scope: 'src/a.ts' });
  setField(cwd, 'T02-e', '范围', 'src/b.ts');
  write(cwd, 'src/b.ts', 'tampered\n');
  summary(cwd, 'T02-e', 'STATUS: DONE\n');
  assert.equal(ctl(cwd, 'verify', J, 'T02-e').status, 2);

  // 3) 封存后仅修改 brief.md 的目标 → brief 哈希不匹配 exit 2
  newTask(cwd, 'T03-b', 'explore');
  sealTask(cwd, 'T03-b');
  setField(cwd, 'T03-b', '目标', '被篡改的目标');
  output(cwd, 'T03-b');
  summary(cwd, 'T03-b', 'STATUS: DONE\n');
  assert.equal(ctl(cwd, 'verify', J, 'T03-b').status, 2);

  // 4) 封存后修改本 Task 的 input.md（不再整体豁免 taskDir）→ exit 2
  newTask(cwd, 'T04-i', 'explore');
  write(cwd, `${J}/tasks/T04-i/input.md`, 'original input\n');
  sealTask(cwd, 'T04-i');
  write(cwd, `${J}/tasks/T04-i/input.md`, 'tampered input\n');
  output(cwd, 'T04-i');
  summary(cwd, 'T04-i', 'STATUS: DONE\n');
  assert.equal(ctl(cwd, 'verify', J, 'T04-i').status, 2);

  // 5) 修改或删除 .control/<task>/task.json → exit 2
  newTask(cwd, 'T05-x', 'explore');
  sealTask(cwd, 'T05-x');
  const taskJson = path.join(cwd, J, '.control/T05-x/task.json');
  const origMeta = fs.readFileSync(taskJson, 'utf8');
  fs.writeFileSync(taskJson, origMeta.replace('"readonly"', '"scoped-write"'));
  output(cwd, 'T05-x');
  summary(cwd, 'T05-x', 'STATUS: DONE\n');
  assert.equal(ctl(cwd, 'verify', J, 'T05-x').status, 2);
  fs.unlinkSync(taskJson);
  assert.equal(ctl(cwd, 'verify', J, 'T05-x').status, 2);

  // 6) 修改 .control/<task>/snap-pre.json → exit 2
  newTask(cwd, 'T06-x', 'explore');
  sealTask(cwd, 'T06-x');
  fs.appendFileSync(path.join(cwd, J, '.control/T06-x/snap-pre.json'), '\n');
  output(cwd, 'T06-x');
  summary(cwd, 'T06-x', 'STATUS: DONE\n');
  assert.equal(ctl(cwd, 'verify', J, 'T06-x').status, 2);

  // 7) 篡改 .control/<task>/resume.count 重置计数 → verify exit 2
  newTask(cwd, 'T07-x', 'explore');
  sealTask(cwd, 'T07-x');
  assert.equal(ctl(cwd, 'resume', J, 'T07-x').status, 0);
  fs.writeFileSync(path.join(cwd, J, '.control/T07-x/resume.count'), '0');
  output(cwd, 'T07-x');
  summary(cwd, 'T07-x', 'STATUS: DONE\n');
  assert.equal(ctl(cwd, 'verify', J, 'T07-x').status, 2);
});

test('一次性封存与防重置：封存后再次 check-brief → exit 4；task-init --force 拒绝', () => {
  const cwd = makeRepo({ ignoreJobs: true });
  newTask(cwd, 'T01-x', 'explore');
  sealTask(cwd, 'T01-x');
  const snapPath = path.join(cwd, J, '.control/T01-x/snap-pre.json');
  const snapBefore = fs.readFileSync(snapPath, 'utf8');
  write(cwd, 'src/a.ts', 'mutated-after-seal\n');
  assert.equal(ctl(cwd, 'check-brief', J, 'T01-x').status, 4);
  assert.equal(fs.readFileSync(snapPath, 'utf8'), snapBefore);
  assert.notEqual(ctl(cwd, 'task-init', J, 'T01-x', '--profile', 'explore', '--force').status, 0);
  assert.equal(fs.readFileSync(snapPath, 'utf8'), snapBefore);
});

test('并行批次完整闭环：联合封存、非首成员 resume 同步、批级/单任务验权、知识隔离与跨 Task 保护', () => {
  const cwd = makeRepo({ ignoreJobs: true });
  ctl(cwd, 'init', J);
  write(cwd, `${J}/knowledge/old.md`, 'v1\n');

  assert.equal(ctl(cwd, 'task-init', J, 'T01-p', '--profile', 'explore', '--parallel', '--batch', 'b1').status, 0);
  assert.equal(ctl(cwd, 'task-init', J, 'T02-p', '--profile', 'explore', '--parallel', '--batch', 'b1').status, 0);
  assert.equal(ctl(cwd, 'task-init', J, 'T03-p', '--profile', 'explore', '--parallel', '--batch', 'b1').status, 0);
  for (const s of ['T01-p', 'T02-p', 'T03-p']) {
    setField(cwd, s, '目标', `视角 ${s}`);
    setField(cwd, s, '完成判据', '产出观点');
  }

  // 分次部分封存同批次成员必须被拒绝（exit 4）
  assert.equal(ctl(cwd, 'check-brief', J, 'T01-p', 'T02-p').status, 4);
  // 一次联合封存全部成员通过
  assert.equal(ctl(cwd, 'check-brief', J, 'T01-p', 'T02-p', 'T03-p').status, 0);

  // T01 与 T03 正常产出，T02 中断尚未产出 summary.md → verify --batch 必须返回 exit 3（结果不完整）
  output(cwd, 'T01-p', '# View 1\n');
  summary(cwd, 'T01-p', 'STATUS: DONE\n');
  output(cwd, 'T03-p', '# View 3\n');
  summary(cwd, 'T03-p', 'STATUS: DONE\n');
  assert.equal(ctl(cwd, 'verify', J, '--batch', 'b1').status, 3);

  // 遗漏 T03 调用多参数批级 verify → 必须 fail-closed（exit 2）
  assert.equal(ctl(cwd, 'verify', J, 'T01-p', 'T02-p').status, 2);

  // 对非首个成员 T02 执行 resume，随后补齐产物 → 批级与所有成员单任务 verify 均应通过
  assert.equal(ctl(cwd, 'resume', J, 'T02-p').status, 0);
  output(cwd, 'T02-p', '# View 2\n');
  summary(cwd, 'T02-p', 'STATUS: DONE\n');
  assert.equal(ctl(cwd, 'verify', J, '--batch', 'b1').status, 0);
  assert.equal(ctl(cwd, 'verify', J, 'T01-p', 'T02-p', 'T03-p').status, 0);
  assert.equal(ctl(cwd, 'verify', J, 'T01-p').status, 0);
  assert.equal(ctl(cwd, 'verify', J, 'T02-p').status, 0);

  // 并行任务禁止写入 knowledge/（包括新建与修改），避免同名竞争 → exit 2
  write(cwd, `${J}/knowledge/new1.md`, 'k1\n');
  assert.equal(ctl(cwd, 'verify', J, '--batch', 'b1').status, 2);
  fs.unlinkSync(path.join(cwd, J, 'knowledge/new1.md'));

  // 跨 Task 篡改兄弟 brief.md → exit 2
  const t02Brief = path.join(cwd, J, 'tasks/T02-p/brief.md');
  const origT02Brief = fs.readFileSync(t02Brief, 'utf8');
  fs.appendFileSync(t02Brief, 'tamper\n');
  assert.equal(ctl(cwd, 'verify', J, 'T01-p').status, 2);
  assert.equal(ctl(cwd, 'verify', J, '--batch', 'b1').status, 2);
  fs.writeFileSync(t02Brief, origT02Brief);

  // 跨 Task 篡改兄弟控制记录 → exit 2
  const t02Ctrl = path.join(cwd, J, '.control/T02-p/task.json');
  fs.appendFileSync(t02Ctrl, '\n');
  assert.equal(ctl(cwd, 'verify', J, 'T01-p').status, 2);
  assert.equal(ctl(cwd, 'verify', J, '--batch', 'b1').status, 2);
});

test('批级防篡改：batch record 损坏或成员快照不同源 → fail-closed', async () => {
  const cwd = makeRepo({ ignoreJobs: true });
  ctl(cwd, 'init', J);
  assert.equal(ctl(cwd, 'task-init', J, 'T01-p', '--profile', 'explore', '--parallel', '--batch', 'b2').status, 0);
  assert.equal(ctl(cwd, 'task-init', J, 'T02-p', '--profile', 'explore', '--parallel', '--batch', 'b2').status, 0);
  for (const s of ['T01-p', 'T02-p']) {
    setField(cwd, s, '目标', '视角');
    setField(cwd, s, '完成判据', '完成');
  }
  assert.equal(ctl(cwd, 'check-brief', J, 'T01-p', 'T02-p').status, 0);
  output(cwd, 'T01-p'); summary(cwd, 'T01-p', 'STATUS: DONE\n');
  output(cwd, 'T02-p'); summary(cwd, 'T02-p', 'STATUS: DONE\n');

  // 人为让 T02 的快照 HEAD 与 T01 不同源（同时重签 snap.sha256）→ 批级 verify 必须检测到不同源并 exit 2
  const snap2Path = path.join(cwd, J, '.control/T02-p/snap-pre.json');
  const snap2 = JSON.parse(fs.readFileSync(snap2Path, 'utf8'));
  const origSnap2 = fs.readFileSync(snap2Path, 'utf8');
  const origSeal2 = fs.readFileSync(path.join(cwd, J, '.control/T02-p/snap.sha256'), 'utf8');
  snap2.head = '0000000000000000000000000000000000000000';
  fs.writeFileSync(snap2Path, JSON.stringify(snap2, null, 2));
  const cryptoMod = await import('node:crypto');
  const newHash = cryptoMod.createHash('sha256').update(fs.readFileSync(snap2Path)).digest('hex');
  fs.writeFileSync(path.join(cwd, J, '.control/T02-p/snap.sha256'), newHash + '\n');
  assert.equal(ctl(cwd, 'verify', J, '--batch', 'b2').status, 2);

  // 恢复快照，测试损坏 batch record → verify --batch 必须失败（exit 2）
  fs.writeFileSync(snap2Path, origSnap2);
  fs.writeFileSync(path.join(cwd, J, '.control/T02-p/snap.sha256'), origSeal2);
  fs.writeFileSync(path.join(cwd, J, '.control/batches/b2.json'), '{corrupted-json');
  assert.equal(ctl(cwd, 'verify', J, '--batch', 'b2').status, 2);
});

test('review(readonly)：开工前已脏的中文文件被二次修改 → exit 2', () => {
  const cwd = makeRepo();
  write(cwd, 'docs/说明.md', 'dirty1\n');
  newTask(cwd, 'T01-r', 'review');
  sealTask(cwd, 'T01-r');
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
  sealTask(cwd, 'T01-r');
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
  sealTask(cwd, 'T01-r');
  fs.mkdirSync(path.join(cwd, '.pytest_cache'));
  write(cwd, '.pytest_cache/x', '1');
  output(cwd, 'T01-r');
  summary(cwd, 'T01-r', 'STATUS: DONE\nVERDICT: PASS\n');
  assert.equal(ctl(cwd, 'verify', J, 'T01-r').status, 2);
  fs.appendFileSync(path.join(cwd, J, 'ignore.txt'), '.pytest_cache/\n');
  assert.equal(ctl(cwd, 'verify', J, 'T01-r').status, 2);
  assert.equal(ctl(cwd, 'verify', J, 'T01-r', '--sync-ignore').status, 0);

  write(cwd, 'dist/tracked.js', 'v2\n');
  assert.equal(ctl(cwd, 'verify', J, 'T01-r').status, 2);
});

test('.jobs/ 内部保护：修改 INDEX.md 或其他 Task 文件 → exit 2（含 .gitignore 场景）', () => {
  const cwd = makeRepo({ ignoreJobs: true });
  newTask(cwd, 'T01-x', 'explore');
  sealTask(cwd, 'T01-x');
  output(cwd, 'T01-x');
  summary(cwd, 'T01-x', 'STATUS: DONE\n');
  assert.equal(ctl(cwd, 'verify', J, 'T01-x').status, 0);

  newTask(cwd, 'T02-x', 'explore');
  fs.appendFileSync(path.join(cwd, J, 'INDEX.md'), '| T02 | 探索 | explore | executor | - | 无 | RUNNING | - |\n');
  sealTask(cwd, 'T02-x');

  output(cwd, 'T02-x');
  summary(cwd, 'T02-x', 'STATUS: DONE\n');
  assert.equal(ctl(cwd, 'verify', J, 'T02-x').status, 0);

  fs.appendFileSync(path.join(cwd, J, 'INDEX.md'), 'tampered\n');
  assert.equal(ctl(cwd, 'verify', J, 'T02-x').status, 2);

  newTask(cwd, 'T03-x', 'explore');
  sealTask(cwd, 'T03-x');
  output(cwd, 'T03-x');
  summary(cwd, 'T03-x', 'STATUS: DONE\n');
  write(cwd, `${J}/tasks/T01-x/output.md`, 'tampered\n');
  assert.equal(ctl(cwd, 'verify', J, 'T03-x').status, 2);
});

test('HEAD 与暂存区变更检测：git commit 或 git add 均 → exit 2', () => {
  const cwd = makeRepo({ ignoreJobs: true });
  newTask(cwd, 'T01-x', 'explore');
  sealTask(cwd, 'T01-x');
  write(cwd, 'src/a.ts', 'committed\n');
  sh('git', ['add', 'src/a.ts'], cwd);
  sh('git', ['commit', '-qm', 'worker commit'], cwd);
  output(cwd, 'T01-x');
  summary(cwd, 'T01-x', 'STATUS: DONE\n');
  const r = ctl(cwd, 'verify', J, 'T01-x');
  assert.equal(r.status, 2);
  assert.match(r.stderr, /HEAD/);

  write(cwd, 'src/b.ts', 'dirty-before\n');
  newTask(cwd, 'T02-x', 'explore');
  sealTask(cwd, 'T02-x');
  sh('git', ['add', 'src/b.ts'], cwd);
  output(cwd, 'T02-x');
  summary(cwd, 'T02-x', 'STATUS: DONE\n');
  assert.equal(ctl(cwd, 'verify', J, 'T02-x').status, 2);
});

test('no-git：明确标注未做工作区与完整控制面防篡改检查（DEGRADED）', () => {
  const cwd = makeRepo({ git: false });
  newTask(cwd, 'T01-r', 'review');
  sealTask(cwd, 'T01-r');
  output(cwd, 'T01-r');
  summary(cwd, 'T01-r', 'STATUS: DONE\nVERDICT: PASS\n');
  const r = ctl(cwd, 'verify', J, 'T01-r');
  assert.equal(r.status, 0);
  assert.match(r.stdout, /DEGRADED.*完整控制面防篡改检查/);
});

test('brief 全角冒号字段仍可解析并封存', () => {
  const cwd = makeRepo();
  newTask(cwd, 'T01-e', 'exec');
  const f = path.join(cwd, J, 'tasks/T01-e/brief.md');
  fs.writeFileSync(f, fs.readFileSync(f, 'utf8').replace(/^- 范围: .*$/m, '- 范围：src/a.ts').replace(/^- 权限: /m, '- 权限：'));
  setField(cwd, 'T01-e', '目标', '改 a');
  setField(cwd, 'T01-e', '完成判据', 'a 已改');
  assert.equal(ctl(cwd, 'check-brief', J, 'T01-e').status, 0);
  write(cwd, 'src/a.ts', 'a2\n');
  summary(cwd, 'T01-e', 'STATUS: DONE\n');
  assert.equal(ctl(cwd, 'verify', J, 'T01-e').status, 0);
});

test('check-brief：范围路径越界（../、绝对路径、盘符、symlink）与重复字段 → exit 4', () => {
  const cwd = makeRepo();
  newTask(cwd, 'T01-e', 'exec');
  setField(cwd, 'T01-e', '目标', '改文件');
  setField(cwd, 'T01-e', '完成判据', '完成');

  for (const badScope of ['全仓', '../outside.ts', '/etc/passwd', 'C:\\temp\\a.ts', 'src/../b.ts']) {
    setField(cwd, 'T01-e', '范围', badScope);
    assert.equal(ctl(cwd, 'check-brief', J, 'T01-e').status, 4, `should reject ${badScope}`);
  }

  const outsideDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jobs-outside-'));
  fs.writeFileSync(path.join(outsideDir, 'secret.txt'), 's\n');
  try {
    fs.symlinkSync(outsideDir, path.join(cwd, 'src/ext-link'));
    setField(cwd, 'T01-e', '范围', 'src/ext-link/secret.txt');
    assert.equal(ctl(cwd, 'check-brief', J, 'T01-e').status, 4);
  } catch {
    // 无 symlink 权限环境跳过
  }

  setField(cwd, 'T01-e', '范围', 'src/a.ts');
  const briefFile = path.join(cwd, J, 'tasks/T01-e/brief.md');
  fs.appendFileSync(briefFile, '- 范围: src/b.ts\n');
  assert.equal(ctl(cwd, 'check-brief', J, 'T01-e').status, 4);
});

test('check-brief：blind 引用 summary / 改槽位 / 成组篡改锁定字段 → exit 4', () => {
  const cwd = makeRepo();
  newTask(cwd, 'T02-r', 'review');
  setField(cwd, 'T02-r', '目标', '审');
  setField(cwd, 'T02-r', '完成判据', '无 Blocker');
  setField(cwd, 'T02-r', '参考输入', '.jobs/j/tasks/T01-e/summary.md');
  assert.equal(ctl(cwd, 'check-brief', J, 'T02-r').status, 4);
  setField(cwd, 'T02-r', '参考输入', '.jobs/j/tasks/T01-e/tmp/changed.txt');

  setField(cwd, 'T02-r', '槽位', 'primary');
  assert.equal(ctl(cwd, 'check-brief', J, 'T02-r').status, 4);
  setField(cwd, 'T02-r', '槽位', 'peer');

  setField(cwd, 'T02-r', '协议态', 'exec');
  setField(cwd, 'T02-r', '权限', 'scoped-write');
  setField(cwd, 'T02-r', '隔离模式', 'inherit');
  setField(cwd, 'T02-r', '槽位', 'primary');
  setField(cwd, 'T02-r', '范围', 'src/a.ts');
  assert.equal(ctl(cwd, 'check-brief', J, 'T02-r').status, 4);
});

test('task-init：拒绝非法 Task ID，且拒绝覆盖已存在 Task', () => {
  const cwd = makeRepo();
  ctl(cwd, 'init', J);
  assert.notEqual(ctl(cwd, 'task-init', J, '../evil', '--profile', 'explore').status, 0);
  assert.notEqual(ctl(cwd, 'task-init', J, 'a/b', '--profile', 'explore').status, 0);
  assert.equal(ctl(cwd, 'task-init', J, 'T01-x', '--profile', 'explore').status, 0);
  assert.notEqual(ctl(cwd, 'task-init', J, 'T01-x', '--profile', 'explore').status, 0);
});

test('返工链：禁止同父分叉断链，连续链达上限 exit 5；status 列出 BLOCKED 待处理', () => {
  const cwd = makeRepo();
  newTask(cwd, 'T01-d', 'design');
  assert.equal(ctl(cwd, 'task-init', J, 'T02-d', '--profile', 'design', '--rework-of', 'T01').status, 0);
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

test('resume：第 3 次接续熔断 exit 5，且不误报 resume.count / run.log 越权', () => {
  const cwd = makeRepo({ ignoreJobs: true });
  newTask(cwd, 'T01-e', 'exec');
  sealTask(cwd, 'T01-e', { scope: 'src/a.ts' });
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

  fs.writeFileSync(peerFile, fs.readFileSync(peerFile, 'utf8').replace(/^model:.*$/m, 'model: custom-peer-model'));
  assert.equal(ctl(cwd, 'install', '--target', target).status, 0);
  assert.match(fs.readFileSync(peerFile, 'utf8'), /^model: custom-peer-model$/m);

  assert.equal(ctl(cwd, 'install', '--target', target, '--force').status, 0);
  assert.match(fs.readFileSync(peerFile, 'utf8'), /^model: opus$/m);

  const r = ctl(cwd, 'lint');
  assert.equal(r.status, 0, r.stdout + r.stderr);
});
