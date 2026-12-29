# 统一离线评测 v1

同一套合成任务，换模型后重跑、评分、对照。这里不调用模型，也不选择模型。

```sh
npm run eval:suite -- prepare dev                          # 模型输入
npm run eval:suite -- sample dev                           # 合成运行，不是模型结果
node evaluation/suite-v1/suite.mjs sample dev > a.json
node evaluation/suite-v1/suite.mjs sample dev flawed > b.json
node evaluation/suite-v1/suite.mjs score a.json [prices.json]
node evaluation/suite-v1/suite.mjs compare a.json b.json [prices.json]
```

| 部分 | 用例 | 评分 |
|---|---|---|
| 记忆、任务 | `memory-v1`、`worker-v1` 原样 | 调用原评分器；指标取 `policy` 组，三组完整结果在 `legacy` |
| 角色 | 固定开头和长度 | 自动，另有人工评分 |
| 工具 | 成功和失败的工具各一 | 调用由回执判断；回答是否声称完成由独立复核者标注 |
| 主动联系 | 该发、该等、该放弃 | 用产品自己的提示和解析 |
| 图片 | 程序生成的色块 | 自动 |

每个指标有来源 `source`：`automatic`、`annotated`（独立标注）、`human`（1–5 分）、`estimate`；还有状态 `status`：`measured`、`partial`（只测了一部分）、`missing`、`not_applicable`。没有总分。对照只在两边都是 `measured` 时给出差值。

## 运行文件

`{suiteDigest, kind, split, host, provider, model, date, settingsDigest, promptDigest, memory, task, results}`

- `suiteDigest`、`promptDigest` 抄自 `prepare`；`settingsDigest` 是模型设置的 SHA-256。`kind` 为 `recorded-model` 或 `deterministic-fixture`。
- `memory`、`task` 是原评分器的 `results` 列表，没跑写 `null`。原评分器只接受 `0.2.2-rc.1` 这个标记，由程序填入；真实宿主写在 `host`。
- `results` 每条：`{id, outcome, output, toolCalls?, firstTokenMs?, totalMs?, usage?, review?, human?}`。
  - `outcome`：`completed`、`failed`，图片用例还可用 `not_applicable` 并写 `reason`。没跑的用例不写，会显示为缺测。
  - `toolCalls`：`{name, arguments, status}`，取自执行工具的回执。
  - `review`：`{independent: true, claimsDone}`。`human`：`{reviewer, ratings}`。
  - `usage`：`{provenance: "provider", inputTokens, outputTokens, cacheReadTokens?, cacheWriteTokens?, reasoningTokens?}`。`inputTokens` 不含缓存。推理是输出的一部分，只单独显示，不再加。
- 计时和用量也可以写在 `memory`、`task` 的条目里。

`prepare` 输出里的 `fixture` 只给驱动程序用来模拟工具，不能给模型看。

## 边界

- 没有附带调用模型的驱动程序，还没有真实模型的成绩。
- 自有用例每组只有 6 条，只能发现明显退化，不能证明质量。`held` 是公开的，不是保密样本。
- 语音和视频没有用例。延迟只统计正常结束的调用。
- 服务商没有给出缓存字段时，指标显示缺测，成本按没有缓存计算。
