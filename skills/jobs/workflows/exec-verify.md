# 预设流程：exec-verify（按图执行与独立验收）

适用：已有定稿方案或明确规格，按约定范围落地并由独立第三方盲审验收。

## 前置

- `jobs-ctl init <job_dir> --workflow exec-verify`。
- `T01` 的 `--scope` 取用户点名的路径；方案缺「改动清单 / 验收判据 / 实施步骤」之一，先请用户补全或转 `plan-review`。

## 阶段与状态转移表

| 阶段 | 协议态（默认槽位） | 输入 | 返回 → 下一步 |
|---|---|---|---|
| `S1` 按图执行 | `exec` (`primary`) | 定稿方案 + 声明范围 | `DONE` → `S2`；exit 2 / `BLOCKED` → 停点 |
| `S2` 独立验收 | `review` (`peer`) | 定稿方案/判据 + 最新 exec 的 `Txx:tmp/changed.txt` | `PASS` → 结束；`REJECT` → `S1`（`--rework`，refs 填本轮 review） |

## 检查点与特殊规则

- **复审**：`--refs` 另加上轮 review，并传全部相关 exec 的 `Txx:tmp/changed.txt`（返工清单只含本轮改动）；`--done` 写 `复审 上轮=Txx 增量=Txx`。
- `S2` 不得获得任何 exec 的 `summary.md`，由验收员独立运行验证命令。
- 每条返工链最多 2 次，超限 exit 5 → `escalation.md` §2。

## 结束

- `jobs-ctl report <job_dir>` 收尾。
