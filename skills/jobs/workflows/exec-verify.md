# 预设流程：exec-verify（按图执行与独立验收）

适用：已有定稿方案或明确规格，直接按约定范围执行落地并由独立第三方盲审验收。

## 前置
- 运行 `node <skill_dir>/scripts/jobs-ctl.mjs init <job_dir> --workflow exec-verify`
- 在 `T01/brief.md` 严格锁定允许修改的 `范围` 与验收判据。

## 阶段与状态转移表

| 阶段 | 协议态（默认槽位） | 读 | 写 | 返回/事件 -> 下一步 | 计数与上限 | 耗尽去向 |
|---|---|---|---|---|---|---|
| `S1` 按图执行 | `exec` (`primary`) | 定稿方案 + 声明 `范围` | 范围内文件 + `T01/summary.md` | `verify PASS & DONE` -> `S2`；越权 -> 停点 | `resume <= 2` | 停点汇报 |
| `S2` 独立验收 | `review` (`peer`, `blind`) | 定稿方案/判据 + 实际改动 | `T02/summary.md` | `PASS` -> 结束；`REJECT` -> `S1`（新开返工 Task） | `fix_loop <= 2` | 停点升级 |

## 检查点与特殊规则
- `S2` **严禁传入 `T01/summary.md`**，确保验收员独立运行验证命令或核验产物。

## 结束
- 按 `references/escalation.md` 汇总改动路径与验收证据。
