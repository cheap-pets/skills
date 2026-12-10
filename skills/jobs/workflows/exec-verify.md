# 预设流程：exec-verify（按图执行与独立验收）

适用：已有定稿方案或明确规格，按约定范围执行落地并由独立第三方盲审验收。

## 前置
- `node <skill_dir>/scripts/jobs-ctl.mjs init <job_dir> --workflow exec-verify`。
- `T01/brief.md` 锁定 `范围` 与完成判据；方案若缺「改动清单 / 验收判据 / 实施步骤」之一，先询问用户补全或转 `plan-review`。

## 阶段与状态转移表

| 阶段 | 协议态（默认槽位） | 读 | 写 | 返回/事件 -> 下一步 | 计数与上限 | 耗尽去向 |
|---|---|---|---|---|---|---|
| `S1` 按图执行 | `exec` (`primary`) | 定稿方案 + 声明 `范围` | 范围内文件 + 本轮 exec 的 `summary.md` | `verify` exit 0 & `DONE` -> `S2`；exit 2 / `BLOCKED` -> 停点 | `resume <= 2` | 停点汇报 |
| `S2` 独立验收 | `review` (`peer`, `blind`) | 定稿方案/判据 + 最新 exec 的 `tmp/changed.txt` | 本轮 review 的 `output.md`, `VERDICT` | `PASS` -> 结束；`REJECT` -> `S1`（exec 返工，`--rework-of` 本轮被打回的最新 exec Task，参考输入本轮 review 的 `output.md`） | 执行链 `返工 <= 2` | 停点升级 |

## 检查点与特殊规则
- `S2` 不得获得任何 exec 的 `summary.md`，由验收员独立运行验证命令。

## 结束
- 按 `references/escalation.md` §4 汇总改动与验收证据。
