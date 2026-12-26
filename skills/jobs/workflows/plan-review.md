# 预设流程：plan-review（方案独立盲审）

适用：用户已有设计方案、技术规格或评审材料，只需独立盲审并按需修订。

## 前置

- `jobs-ctl init <job_dir> --workflow plan-review`；待审方案路径放进 `--refs`（大段材料用 `--input -`）。

## 阶段与状态转移表

| 阶段 | 协议态（默认槽位） | 输入 | 返回 → 下一步 |
|---|---|---|---|
| `S1` 补探（可选） | `explore` (`executor`) | 待审方案引用的上下文 | `DONE` → `S2` |
| `S2` 独立盲审 | `review` (`peer`) | 最新待审方案（首轮为原方案，修订后为最新 design 的 `output.md`）+ 最新 explore 的 `output.md`（如有） | `PASS` → 结束；`REJECT` 且仅评审 → 结束汇报；`REJECT` 且需修订 → 询问用户后转 `S3` |
| `S3` 方案修订 | `design` (`primary`) | 上轮待审方案 + 本轮 review 的 `output.md` | `DONE` → `S2`（派新的独立子智能体实例复核最新修订版） |

## 检查点与特殊规则

- **复审**：返工后的 review，`--refs` 另加上轮 review 与上版产物，`--done` 写 `复审 上轮=Txx`。首审仅对总体大且同质的判据标「抽样」。
- 首次修订时仓库里还没有 design，`--rework` 自动以最新 Task（触发它的 review）为父；之后以上一次修订为父，最多 2 次，超限 exit 5。
- 需多维度独立评审（如架构 + 安全）时，`S2` 可并行多个 review（注明 `并行`，`--role` 不同）。

## 结束

- 汇报最终 `VERDICT`、`summary.md` 结论；把该 review 的问题索引整段转述一次（如有），并附 review `output.md` 与最新修订稿路径（如有）。
