# 角色管理页、状态与用量

`dsh-character-console` 是 Core 的 Host 插件，提供 `/character/` 管理页和两个只读方法。它不注册模型工具，自己也没有写操作。

## 管理页

先用 DSH 的登录链接打开网页，再访问同一地址下的 `/character/`。

| 页面 | 内容 | 数据来自 |
|---|---|---|
| 概览 | Host、QQ、角色、任务数、异常投递、最近 7 天用量 | 本插件 `/character/api` |
| 任务 | 每个长期任务的状态、下次和最近一次执行；角色想关心的事和已经发出的主动消息，可以取消，也可以改频率；已批准的可写文件夹，可以收回 | 本插件、`/character-attention/api`、`/character-work/api` |
| 记忆 | 分层查看、搜索、来源；`inspector.writable: true` 时可以共享和撤回，其余只能查看 | `/memory-inspector/api` |
| 角色 | 角色列表，确认后切换 | `/character-manager/api` |

- 只接受本机、已登录的 Owner、同源请求，检查与原生设置页共用一份代码（`character-identity/owner-http.mjs`）。
- 所有内容按纯文本显示，页面不在浏览器里保存数据。没有启用的插件会在对应页面说明。
- Host 停止时页面打不开，用 `dsh-character.cjs status` 查看。Web 监听地址不是本机时不提供这个页面，下面的方法仍可用。
- 编辑角色、纠正或遗忘记忆仍在 DSH 设置里操作。

## 只读方法

| `ctx.characterConsole` | 返回 |
|---|---|
| `status()` | `observedAt` 和六个部分：`host`、`qq`、`character`、`tasks`、`deliveries`（异常投递）、`usage`（今天） |
| `usage({from, to})` | 按天的用量行和合计；日期为 `YYYY-MM-DD`，含首尾两天 |

每个部分都有自己的 `state`：`ok`，或 `unavailable` 加原因 `not_loaded`（服务没有启用）、`failed`、`timeout`。一个部分出错不影响其他部分。状态里只有标题、编号、状态和时间，没有任务指令、结果或消息正文。

## 用量怎么算

会话内的用量注册为 DSH 原生的会话投影 `characterUsage`：DSH 对每个事件只累计一次，自己保存进度并在重启后接着算。删掉会话后它的用量也随之消失。

会话外的调用（记忆整理、等待提示、插话判断，以及其他插件自己发起的调用）不在任何会话里，由 `background.mjs` 在 DSH 的 `llm/stream` 上记到数据目录的 `background-usage.sqlite`：只有小时、角色、用途、模型和 token 数，没有内容，保留一年。DSH 的约定是普通会话请求不带 `purpose`，据此区分，两边不会重复计。

每行的键是 `date, characterId, sessionId, taskId, kind, background, delegated, worker, purpose, provider, model`，值是 `calls, unreported, input, output, cacheRead, cacheWrite`。

- `input` 不含缓存读写。`unreported` 是没有返回用量的模型调用次数，这些调用的消耗未知，不是 0。
- 失败后重试的调用会计入；从其他会话分叉来的历史不重复计。
- 子 Agent 的 `delegated` 为 `true`，`worker` 记录其 Preset。普通 Worker 归到根会话，有任务记录的执行者按子会话单列。
- `kind`：`chat`（Owner 聊天）、`task`（长期任务）、`executor`（执行者）、`visitor`（其他账号）、`background`（会话外的调用，`purpose` 是用途）、`other`（无法证明归属，如网页里直接开的会话）。角色归属只看各角色自己的会话绑定记录和任务账本，不根据标题或 Preset 猜。
- `pending` 是还没算进来的旧会话数。安装本插件之前的会话要读一遍原始记录，每次最多读 50 个，再次查询会继续。`unreadable` 是读不出来的会话数。`backgroundMissing` 为 `true` 时，后台用量读不到，合计里没有它。

## 已知限制

- 后台用量从启用这项记录起算，之前的调用补不回来。语义向量在本机计算，不是模型调用，不计。
- 按 UTC 整点归集后再换算成当地日期；时差不是整小时的地区，日界线附近最多差 30 或 45 分钟。
- Host 在一轮对话中途崩溃时，这一轮最后几秒的用量可能要等该会话再次打开后才补上。

## 配置

由构建生成：`directory`（当前角色的数据目录）、`root`（启用角色管理时，所有角色目录的上级）、`rolePresets`。可选 `timeZone`，默认用本机时区。

## 成本估算

把 `usage()` 的返回值（或管理页 `/character/api` 的 `usage` 响应）存成文件，再离线计算：

```sh
npm run usage:cost -- usage.json prices.json
```

```json
{"currency": "CNY", "per": 1000000, "prices": [{"provider": "示例", "model": "示例", "from": "2030-01-01", "input": 1, "output": 2, "cacheRead": 0.1, "cacheWrite": 1}]}
```

- 单价自己填，程序不带价格。`from` 是这个价格开始的日期，可省略。
- 结果按日、类别、任务、日加任务汇总，`lines` 是逐行明细。`byTask`、`taskUnknown`、`outsideTasks` 相加等于合计。
- `cost` 只含已知部分，全部未知时为 `null`。`complete` 为 `false` 表示有未报告的调用、没有单价的 token 或没读到的会话。
- 重复的行、与合计不符的导出会被拒绝。
- 推理 token 属于输出，不能重复计价。仅在有报告时显示 reasoning 和提供数据的调用数 reasoningCalls。服务商没给缓存字段时，记录里是 0，无法与真的没有缓存区分。
- Executor 的任务编号来自它的任务记录，仅当前角色保留的任务记录可提供编号。缺少记录时按 Preset 区分，无法证明是执行者时归入 Worker。
- 单独记录 `voice-preference` 之前的语音偏好调用混在 `interaction-judge` 里，无法拆开。
