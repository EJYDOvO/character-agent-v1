# 状态与用量（只读）

`dsh-character-console` 是 Core 的 Host 插件，给 Owner 的管理页提供两个只读方法。它不注册模型工具、网页路由或任何写操作；由调用它的页面负责验证 Owner 身份。

| `ctx.characterConsole` | 返回 |
|---|---|
| `status()` | `observedAt` 和六个部分：`host`、`qq`、`character`、`tasks`、`deliveries`（异常投递）、`usage`（今天） |
| `usage({from, to})` | 按天的用量行和合计；日期为 `YYYY-MM-DD`，含首尾两天 |

每个部分都有自己的 `state`：`ok`，或 `unavailable` 加原因 `not_loaded`（服务没有启用）、`failed`、`timeout`。一个部分出错不影响其他部分。状态里只有标题、编号、状态和时间，没有任务指令、结果或消息正文。

## 用量怎么算

用量注册为 DSH 原生的会话投影 `characterUsage`：DSH 对每个事件只累计一次，自己保存进度并在重启后接着算。这里没有另外的用量数据库，删掉会话后它的用量也随之消失。

每行的键是 `date, characterId, sessionId, taskId, kind, background, delegated, provider, model`，值是 `calls, unreported, input, output, cacheRead, cacheWrite`。

- `input` 不含缓存读写。`unreported` 是没有返回用量的模型调用次数，这些调用的消耗未知，不是 0。
- 失败后重试的调用会计入；从其他会话分叉来的历史不重复计。
- 子 Agent 的用量归到它所属的会话，`delegated` 为 `true`。
- `kind`：`chat`（Owner 聊天）、`task`（长期任务）、`visitor`（其他账号）、`other`（无法证明归属，如网页里直接开的会话）。角色归属只看各角色自己的会话绑定记录和任务账本，不根据标题或 Preset 猜。
- `pending` 是还没算进来的旧会话数。安装本插件之前的会话要读一遍原始记录，每次最多读 50 个，再次查询会继续。`unreadable` 是读不出来的会话数。

## 已知限制

- 只统计写进会话的模型调用。会话标题生成、记忆整理、语义向量等会话外的调用不在内。
- 按 UTC 整点归集后再换算成当地日期；时差不是整小时的地区，日界线附近最多差 30 或 45 分钟。
- Host 在一轮对话中途崩溃时，这一轮最后几秒的用量可能要等该会话再次打开后才补上。

## 配置

由构建生成：`directory`（当前角色的数据目录）、`root`（启用角色管理时，所有角色目录的上级）、`rolePresets`。可选 `timeZone`，默认用本机时区。
