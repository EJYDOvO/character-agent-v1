# DSH Character 与 QQTK 开发进度和路线图

**2026-12-27 · 主线包含 M0–M3 的功能、三轮复审的修复（[PR #64](https://github.com/EJYDOvO/character-agent-v1/pull/64)，`8d2cc29`）和验收机制的重做（[PR #65](https://github.com/EJYDOvO/character-agent-v1/pull/65)）。后者尚未部署到个人实例。** 宿主固定在 DSH 0.4.0-rc.1。不开始 M4。

| 哪一步 | `8d2cc29` | 验收机制重做（PR #65） |
|---|---|---|
| 源码合并 | 已合并 | 随 PR #65 合并 |
| 双平台 CI（只有源码测试） | [主线](https://github.com/EJYDOvO/character-agent-v1/actions/runs/52111058030) Windows、Ubuntu 通过 | [`7d17ba7`](https://github.com/EJYDOvO/character-agent-v1/actions/runs/52119110410) Windows、Ubuntu 通过 |
| 原生门禁 | macOS 隔离环境通过。Windows 未做 | macOS 受影响的 6 项和切换通过。Windows 未做 |
| 个人实例 | macOS 实例已更新并正常启动 | 未更新 |
| 真实模型与 QQ 验收 | 这一版未做 | 未做 |

## 开发优先级

优先复用 DSH 和成熟开源组件，先说明现有能力缺口再自建。

| 阶段 | 范围 | 状态 |
|---|---|---|
| M0 基线 | 备份边界、长任务补充、候选门禁、文件隔离验证 | macOS 完成。Windows 原生门禁未做，安装固定值为空，安装时会被拒绝 |
| M1 日常入口 | 安装与诊断、状态与用量、Web 页面、真实 QQ 基线 | 前三项完成。QQ 基线只有前台单 Owner 的零散样本，图片与文件、断线重连、常驻未逐项验收 |
| M2 陪伴与工作 | [共享资料](MEMORY-LAYERS.md#共享资料)、矛盾确认、工作经验、[文件夹授权与执行者](../packages/character-work/README.md)、任务操作、[切换处理](MANAGEMENT.md) | 功能、三轮复审的修复和验收机制的重做已合并。共享、验收改判未用真实模型复测，T2 连续 5 次的真实模型验收未做 |
| M3 主动联系 | [按时间关心、自己找话题](../packages/character-attention/README.md)，默认自然频率、不联网 | 功能和复审的修复已合并。真实 QQ 收发过少量样本，真实搜索未测，连续 7 天不超频未验收 |
| M4 多模态与 T3 | 语音、文档、视频、报告 | 未开始。已满足：PR #64 合并、双平台 CI 通过、macOS 实例已更新。还缺：把验收机制的重做更新到实例；用真实模型和 QQ 复测验收（随口说、改口、一句话说几个任务、撤回）、共享（需要多角色实例）、主动联系各一次 |
| M5 固定候选验收 | 两条场景各 3 次、常驻 7 天 | 未开始 |
| 观察与延后 | 官方 IM、数据迁移与完整恢复演练、社交 S3–S4 | 官方 IM 满足下方任一[触发条件](#官方-im-触发条件)时重新评估。现行一致性保护、切换日志、故障恢复和部署前备份继续执行 |

首版目标不变：可长期在线的个人角色 Agent，日常陪伴、人格与记忆连续性、完整的 L1–L3 任务能力同为 P0。macOS 先做日常实机验收，Windows 保持兼容、CI 和原生回归。首版同时只有一个活跃角色。

### 官方 IM 触发条件

满足任一项即重新评估并启动隔离原型，不代表直接替换网关：

- 现行网关依赖的 `dsh-qqbot` 停止维护，或 QQ 接口变化使其无法使用。
- 宿主升级后，现有网关补丁无法以合理成本适配。
- 确定接入第二个即时消息平台，例如飞书。
- 官方组合包转为正式版，且发送鉴权有可靠方案：监听器出错时不照发原文，流式发送和重放不能绕过校验。

启动后先验证普通 Agent 独立收发，再接入身份、路由、审批和 Character，按[迁移检查](../qqtk/docs/GENERIC-INTEGRATION.md)与旧网关逐项对照。每个账号只开一个网关，未达标保留旧实现。观察期间，新功能通过 Agent I/O 与 Conversation Manager 接入，避免直接依赖 `dsh-qqbot` 内部实现。

## 首版场景

以下均为待验收目标。任务 L1–L3 与记忆层级分别记录。每项检查真实结果、权限拒绝、取消以及失败后是否重复执行。

| 场景 | 成功条件 |
|---|---|
| 日常陪伴 | 多轮交谈后切换角色、重启再切回，能续接上下文、修正或遗忘记忆。角色独有的关系、经历和提醒不串用。执行任务前后保持人格连续 |
| 任务 L1 | 完成问答、计算、翻译和联网查询。可复核计算结果和信息来源，查询失败时明确说明缺口 |
| 任务 L2 | 从授权文件提取日程、总结内容、创建或修改提醒。重启后按正确时间、账号和角色送达一次 |
| 任务 L3 | 完整完成多来源检索、交叉核对、分析整理、生成文档并交付。对照主角色独立执行和专业 Worker 协作，检查来源、产物可打开、目标正确和实际收件 |
| 社交 S1–S2 | 在获准来源阅读整理，按原帖和评论链生成可审阅草稿或选择忽略。重启后能续审，拒绝、过期、改稿或撤权均不能凭旧批准外发 |

首版不要求自主长期经营账号。社交 S0–S4 定义见 [账号与外部行为](ARCHITECTURE.md#账号与外部行为)，与文末历史阶段 S0–S5 分开使用。

## 需求与进度

沿用 v0.8 的产品目标和 [后续迭代编号](https://github.com/EJYDOvO/character-agent-v1/blob/7fa898a/docs/architecture-planning/IMPLEMENTATION_ROADMAP.md)。每行分别给出主线已有行为和仍需证明的结果。已合并的交互功能统一在 09 做真机验收。

| 迭代 | 已有行为 | 未完成或未验收 |
|---|---|---|
| 01 消息发送 | Agent I/O 统一发送，按会话排队 | 手机端分片、顺序、失败反馈和重复泡 |
| 02 可信入站 | 账号校验、进程内有界去重 | 断线重连后的重复输入及不同账号隔离 |
| 03 会话路由 | Conversation Manager 持有当前路由。切回保留派生与显式会话，持久化失败保留旧路由 | 真实旧历史和跨版本迁移 |
| 04 [交互](INTERACTION-POLICY.md) | 分泡、插话、等待与取消 | 短回复自然度、工具后插话、取消残留和原生窗口体验 |
| 05 命令与媒体 | 命令解析和业务授权分开，支持基础附件 | 手机端附件、引用、拒绝和限额反馈 |
| 06 人工介入 | 复用原生审批和问答，校验回应人 | 真实按钮、重复回应、取消、过期及工具执行结果 |
| 07 通知 | 稳定投递目标、持久 Outbox、未知结果不盲重发 | 手机实际收件人、重启后是否重复送达 |
| 08 [身份与诊断](IDENTITY-ACCESS.md) | 撤权复核、实例隔离与日志脱敏 | 真机撤权后旧会话和旧句柄不能继续获权 |
| 09 真实验收 | Mac 单 Owner 前台已有样本，模拟网关已验证切回续接 | 补齐常驻、真机、权限与任务交付证据 |
| 10 平台扩展 | 普通 Agent 可独立接 QQ 官方机器人，已有模拟第二适配器 | QQ 个人号、第二真实平台和平台独立安装尚未交付 |

## 09 验收顺序

先核对 Character 与 QQTK 的包、补丁、锁文件和提交。单元、安全、SDK 与宿主验证分别记录失败、跳过和未运行项。部署另行授权，停机前确认空闲，停机后一致备份，切换时保持单活。

1. **验证常驻和切换。** Mac 验证登录启动、异常重启和 QQ 重连。Windows 用实际 watchdog 中断切换。检查单一 Gateway、旧进程退出、锁释放、失败后恢复 A、切回原会话且 B 看不到 A 的记忆与提醒。
2. **核对真实交互。** 在授权环境逐项核对 01–08 和首版场景。Owner、Contact、Guest 分别检查公开人设和私人关系。记录手机收件、真实工具结果及 Desktop 与 Inspector 行为。每条记录注明版本、设备、场景、预期、结果和未测项。

完整恢复演练移至 P2。在隔离副本核对角色注册表与链接、账号授权、会话、记忆、向量索引、旧 Schedule 和通知账本。分别验证备份还原的恢复时点和软件回退能否保留新增消息。切换中断恢复不能证明整库可回滚。

## 专项进度与后续范围

以下按模块区分现有能力和待办，排期统一以上方开发优先级为准。

| 专项 | 已交付范围 | 待开发或验证 |
|---|---|---|
| [角色管理](MANAGEMENT.md) | 角色卡 V3 第一期、导入导出、运行时编辑、公开版确认。多角色默认关闭，新建 Mac Home 可显式启用 | 设定集关键词触发、冲突、上下文预算及公开范围 |
| [Worker](WORKERS.md) | 原生委派、权限边界与冷恢复，只能读写指定文件的执行者 | 按专业分工授权和独立选模。用[评测框架](../evaluation/worker-v1/README.md)做同模型对照，再比较切换模型后的任务成功、越权、延迟与成本 |
| [分层记忆](MEMORY-LAYERS.md) | 来源、修订、遗忘及 [D1 的 L2 语义排序](SEMANTIC-RECALL.md)，异常回退 FTS5 | [长期质量](../evaluation/memory-v1/README.md)、误记漏记、大库冷重建。旧 Task Memory 正式导入和 L1 全历史语义检索尚未交付 |
| 长任务与提醒 | 执行结束、产物、角色核对、Owner 验收和投递分开记录。可立即运行、补充、取消和领取结果 | 真实模型下的端到端验收 |
| 管理界面 | `/character/` 页面（概览、任务、记忆、角色、主动联系）、[记忆治理](MEMORY-INSPECTOR.md)、可选会话轮换 | 离线 Agent 管理与真实轮换后历史提醒的验收 |
| 平台与权限 | QQ 官方 Bot 接入与 Character 可分开安装 | 10 确定第二平台后，先按[触发条件](#官方-im-触发条件)评估官方 IM，再验证第二平台独立装配和真实收发。个人号、群聊、跨平台账号关联和审批路由按平台核实授权与接口 |

## 主线与验收证据

### 验收机制重做（2026-12-27，[PR #65](https://github.com/EJYDOvO/character-agent-v1/pull/65)）

PR #64 复审指出：先说“整理会议：通过”，再说“整理会议：通过，整理发票：不通过”，会议被改成不通过，经验被撤。第一次修复（`17c5328`）继续补固定说法，复审又找到 4 种漏洞，例如“不通过，改判为通过”仍记成不通过。根因是用正则判断自然语言的意思，说法列不完。

现在由角色理解 Owner 的话，写明是谁的结论，记完告诉 Owner，说一句就能改或撤回；宿主只核对消息来源、是否用过、先后和写入，识别说法的正则全部删除。规则与边界见[核对与经验](../packages/character-work/README.md#核对与经验)。**角色理解错时会记错，宿主不拦**，这是 Owner 选定的取舍；理解得准不准要用真实模型测，尚未做。

| 验证 | 结果 | 范围限制 |
|---|---|---|
| 源码测试（`npm run test:all`） | 1456 项通过，0 失败，0 跳过 | 本机 macOS。双平台 CI 0 失败 |
| 外部复审测试，文件未改 | 39 项中 37 项通过。其余 2 项用自由说法验收，但没有写明是谁的结论，按新规则拒绝，需要更新测试 | 同上 |
| 原生门禁，签名版 0.4.0-rc.1 | lifecycle、workers、roles、schedule-restart、character-manager、web-console 和 macOS 切换通过。随口说的验收和固定格式填反被拒，经真实入口验证，在 `character-manager` 里 | 隔离 Home，模型与 QQ 为替身。其余门禁不受影响，未跑 |

### M4 前的稳定性修复（2026-12-27，已合并为 `8d2cc29`）

对 `d868be4` 的复审给出 9 项测试，6 项失败，逐项复核都是真实缺陷，断言未改。

| 问题 | 现在的行为 |
|---|---|
| “限时共享一天”被永久共享 | 聊天里的共享一律走原生审批，期限是独立字段，审批写明原文、对象和有效期，写入前逐项再核对。只会缩短，延长要重新同意，见[共享资料](MEMORY-LAYERS.md#共享资料) |
| 重启后旧的“通过”再次送达，推翻了后来的“不通过” | 用过的消息随结论写进任务记录，任务清理后仍保留；早于现有结论的回复不算。执行者和后台任务规则相同 |
| 改判写盘失败，结论没变，经验却没了 | 任务记录是唯一依据，一次写入；记忆随后按记录补做，可重复执行，见[核对与经验](../packages/character-work/README.md#核对与经验) |
| 执行者启动没有回应时，委派一直等待 | 停止、中止、收回授权、切换、关闭或两分钟超时都立即结算；迟到的执行者被关掉，没有权限 |
| 单改安装或切换门禁时，快速测试什么也不提示 | 门禁规则集中在 `test-select.cjs`，未知文件点名并列出全部门禁 |

修完后又自审了一遍有没有只为通过测试而写的东西，找到两处并已改掉：选择器自己的测试写了一批文件名，这些文件因此被算作“有测试”；记忆写不进去时连续改判两次，第一次结论的旧经验会回来。后一处由随机顺序的对照测试发现（新结论、重投、迟到、写盘失败、重启任意组合），该测试已留在 `work-experience.test.mjs`。

| 验证 | 结果 | 范围限制 |
|---|---|---|
| 源码测试（`npm run test:all`） | 1454 项通过，0 失败，0 跳过，约 12 秒。三份外部复审测试 32/32 | 本机 macOS。主线双平台 CI 0 失败：Character 部分 Ubuntu 1029 项通过、1 跳过，Windows 1028 项通过、2 跳过 |
| 原生门禁，签名版 0.4.0-rc.1 | 名单上的 10 项和 setup 通过。改判后旧消息跨重启重投，现在也在 `character-manager` 门禁里验证 | 隔离 Home，模型与 QQ 为替身。`schedule-migration` 需要旧宿主，未跑 |
| macOS 切换 | 切回续接、强杀后恢复通过 | 前台运行，未注册登录项 |

### PR #63 再次复审（2026-12-27，已合并为 `8d2cc29`）

外部审查给出 8 项测试，6 项在 `5949ef3` 上失败，逐项复核都是真实缺陷，断言未改。

| 问题 | 现在的行为 |
|---|---|
| 模型把公开和私密的事并成一条记忆，Owner 的一句“所有角色都记住”就全部共享 | 弹审批，写明全文（后来改为一律审批，见上节） |
| 一条“整理会议：通过”能先后验收两次同名任务；不带名字的“验收通过”能推翻三天前的否决 | 结论绑定任务、会话和消息，一条消息只用一次。不带名字只适用于唯一、24 小时内、还没有结论的任务 |
| 任务账本写不进去时，文件夹一直被占用，结束的任务一直显示运行中 | 只有启动必须先落盘。结束按真实结果立即生效并释放，之后重试写入。停止后无反应的执行者 30 秒后放弃 |
| 拒绝过的话题先被搜索、再被丢弃 | 发出搜索前核对话题、搜索词和当时的设置 |

复核时另外发现并修复：角色自己的核对可能覆盖正在写入的 Owner 结论；启动失败时新建的上级空文件夹没有清理；写入失败留下临时文件；执行者满 24 小时后只断了文件权限，仍占名额；整理结果期间文件权限还开着。

| 验证 | 结果 | 范围限制 |
|---|---|---|
| 源码测试（`npm run test:all`） | 1439 项通过，0 失败，0 跳过。两份外部复审测试 23/23 | 本机 macOS |
| 原生门禁，签名版 0.4.0-rc.1 | lifecycle、workers、roles、schedule-restart、character-manager、semantic、web-console、interaction、inspector 通过。setup、communication 本轮未跑 | 隔离 Home，模型与 QQ 为替身 |
| macOS 切换 | 切回续接、强杀后恢复通过 | 前台运行，未注册登录项 |

### PR #37–#62 复审（2026-12-27，已合并为 `0bbf52d`）

外部审查的九组问题全部复现并修复，另修 12 处新发现的问题，每条都有正式测试。双平台 CI 通过（Ubuntu 1410 项、Windows 1409 项，0 失败），全部原生门禁、macOS 切换、0.3.0-rc.5 到 0.4.0-rc.1 的能力对照和合成数据的新旧兼容通过。

合并后在实例上用真实模型和 QQ 各测一次：文件夹授权和主动联系通过。验收只部分通过，模型转述了 Owner 的话，已在 `5949ef3` 修复，尚未用真实模型复测。单角色模式没有共享工具，共享未测。

未验证：Windows 原生宿主与真机、真实搜索服务、登录启动与长时间常驻。

### 测试体系审计（2026-12-27）

共 1439 项：Character 1015、审计 35、联合 20、QQTK 369。行覆盖率 96.7%，分支 89.9%（packages 与 scripts，不含门禁）。逐个文件运行从 52.8 秒降到 26.8 秒，`npm test` 约 10 秒，没有删除任何场景。分层用法见[测试分层](INTEGRATION.md#测试分层)。

以下只是候选，删除或改动前另行决定：

- `memory-audit-regression` 里两项“actual … probe body”测的是已无人使用的 `llm-host-probe.mjs`、`layered-host.mjs`，占 5 秒。可与探针一起删除。
- `evaluation/` 的三个测试文件（17 项）针对 0.2.2-rc.1 时期的评测工具，不随产品变化，可改为评测前手动运行。
- CI 对每个 PR 提交跑两遍（`push` 与 `pull_request`）。`push` 限定为 `main` 即可减半，检查名称不变。“QQTK unit regression”与“QQTK exported alone”重复运行 353 项，后者范围更大。
- 直接比对源码文字的测试（`root-policy`、`character-reminder`、`test-home`、`deployment-plan` 各一两项）在改写实现时会误报，宜换成运行结果。
- 主动联系的调度和共享资料适合再加随机序列测试，写法参照 `work-tasks` 最后一项。

2026-12-20 核对的文档基线为 Character [e261175](https://github.com/EJYDOvO/character-agent-v1/pull/32) 和 QQTK [d223b17](https://github.com/EJYDOvO/harness-qq-toolkit-public/pull/23)。下表的 Character 与 QQTK 两行保留 12 月 17 日工程验证对应的原提交，宿主为 Alpha.2，不能外推到现行宿主。RC.5 的门禁结果见[记录](evidence/rc5-candidate-macos.json)。

| 项目 | 主线与构建基线 | 证据 |
|---|---|---|
| Character | 7fa898a，Character test.42、Interaction test.12、Character Manager test.4、Semantic Recall test.1、Long Tasks test.7 | [#31](https://github.com/EJYDOvO/character-agent-v1/pull/31) · [主线 CI](https://github.com/EJYDOvO/character-agent-v1/actions/runs/50086540980) |
| QQTK | d70d386，Agent I/O test.9、Conversation Manager test.7、Identity & Access test.3 | [#22](https://github.com/EJYDOvO/harness-qq-toolkit-public/pull/22) · [主线 CI](https://github.com/EJYDOvO/harness-qq-toolkit-public/actions/runs/50086380252) |
| 宿主 | DSH 0.4.0-rc.1，宿主 Node 24.22.3 | [固定版本与签名](evidence/native-host-pin.json) · [接入与复测](INTEGRATION.md) |

### 12 月 17 日工程验证

两仓主线 Windows、Ubuntu CI 通过。D1 索引测试使用可控时钟验证让步和静默窗口，生产调度保持原行为。macOS 多角色入口合并到现有服务，新 Home 显式启用，旧实例沿用原配置。

原生验证组合为 Character fa111a5 和 QQTK 7b9fcf1，文件树与上述合并结果分别相同。两仓本地回归分别为 672/672、344/344，审计 35/35、36/36，QQTK 两份补丁验证通过。

| 验证 | 已有证据 | 范围限制 |
|---|---|---|
| [Windows 原生](https://github.com/EJYDOvO/character-agent-v1/actions/runs/50081533477) 与本地 macOS 原生 | 官方签名与哈希通过。lifecycle、workers、roles、schedule-restart、character-manager 两端各 5/5 | 隔离 Home，模拟消息与模型。Windows 四种 watchdog 恢复场景模拟进程控制 |
| Mac 服务切换 | 打包实例导入 B、切回 A。实际强杀监管进程，重启恢复 A 并清除切换记录。B 未接收 A 的提醒或记忆 | 前台运行服务入口，未注册登录项。普通 portable 备份不支持多角色 Home |
| Mac 会话 | 模拟 QQ 网关三次 Owner 收发，解压持久化文件确认 A 两次共用同一会话，B 独立。Guest 派生和显式路由均恢复历史 | 未用真实 QQ 验证多角色历史 |
| [12 月 11 日语义验证](https://github.com/EJYDOvO/character-agent-v1/blob/7fa898a/docs/STATUS.md#L39) | Mac 使用真实 bge-m3 q8 嵌入进程，active、shadow、off、unavailable 四种模式通过 | 仅覆盖语义召回路径，不能证明长期记忆准确率 |
| [12 月 14 日真机记录](https://github.com/EJYDOvO/character-agent-v1/blob/7fa898a/docs/STATUS.md#L41) | 较早提交 3418960，Mac 前台单 Owner 手机收发、L1 收录、L2 提取、向量与重启召回成功 | 单个开发机样本。未覆盖常驻、多身份、生产切换或长期质量 |

## 已知限制

- 撤回共享、遗忘记忆不改写已有会话的原文，旧会话里仍能读到当时说过的话。拒绝过的话题和联系频率各归各的角色。
- 自己找话题用的搜索词只能拦下邮箱、网址、路径和长串数字，认不出所有私人内容，因此联网默认关闭，发出的搜索词显示在页面上。后台模型调用计入用量，搜索只在页面记录最近几次，不计费用。
- 切换请求写出后不再接受新的执行者任务。同一时刻被原生 Schedule 触发的长期任务可能在停机时中断，记为中断，不自动重跑。
- QQ 回执不明的消息记为未知，不重发，也可能其实没有送达。
- 普通部署不自动启用轮换或长期任务。旧 Schedule 绑定原 Session，不迁移提醒目标。后台主代审批、统一跨平台审批与通知路由、项目管理仍需独立设计。
- 首次收编角色、跨系统迁移、Linux 原生环境、生产热重载和真实 Provider 下取消延迟尚缺完整证据。旧 Session 的 cwd、附件绝对路径和非标准数据目录逐项审阅。Mac 重新安装依赖，勿复制 Windows 依赖或将活动 SQLite 放入多机同步目录。
- 未证明归属的提醒到期后，原生 Schedule 每次 drive 请求都会重试冷恢复目标，并被 Identity 拒绝（隔离 lifecycle 中每次运行约 20 次，每次 15–55 ms，无执行、无投递），只造成重复开销与警告日志；Home 位于 git 仓库内时，DSH workspace-changes 启动的 git（`add`、`rev-parse`）在宿主停止后可能成为孤儿并长时间不退出，原因未查明，隔离 Home 后不再触发。

## 历史资料

[原生验证细节](https://github.com/EJYDOvO/character-agent-v1/blob/7fa898a/docs/STATUS.md#L31-L53) 保留 macOS 路径、Electron ASAR、嵌入子进程故障和 rc.1 各项成绩。[各轮修复与约束](https://github.com/EJYDOvO/character-agent-v1/blob/7fa898a/docs/STATUS.md#L17-L29) 包括语义索引清理重试、预认领投递丢失的修复、活动汇报频率与投递注意项。具体接口见 [运行架构](ARCHITECTURE.md)，部署前另查 [安装与回滚](INTEGRATION.md)。

### 规划沿革

- 2026-10-29 的 v0.8 工作稿提出八类职责。[ADR-040–062](https://github.com/EJYDOvO/character-agent-v1/blob/7fa898a/docs/architecture-planning/DECISIONS.md) 明确分层与渐进实施。五插件、三仓库仅为早期备选。架构议题 D1 指即时聊天契约，与语义检索 D1 分属不同专题。
- 角色卡 V3 取代旧 definition.yaml，外部消息通过 sendMessage 提交完整气泡，原生窗口保留流式。旧问答包装已退役，Character 网关生命周期不再依赖 Remote Ops。
- 历史 [S0–S5 对照](https://github.com/EJYDOvO/character-agent-v1/blob/91d37a0/docs/IMPLEMENTATION_ROADMAP.md)、[旧版验证与限制](https://github.com/EJYDOvO/character-agent-v1/blob/7fa898a/docs/STATUS.md) 按当时版本阅读。旧部署记录不代表现行实例状态。

### 旧路线图中的阶段记录

[合并前的路线图](https://github.com/EJYDOvO/character-agent-v1/blob/7fa898a/docs/IMPLEMENTATION_ROADMAP.md) 使用以下编号。旧部署信息保留时间和版本，当前事项统一在上表维护。

| 阶段 | 延续的范围与证据 |
|---|---|
| S0 环境 | 早期 ASAR 复核基于 DSH 0.2.1-rc.2 和 Node 24.21.0，覆盖 Worker、Web、认证和工具守卫。现行验证见上方双平台表 |
| S1 装配 | 固定可信项目、可撤销身份、Core/Extras 分离与原生启停。生产 HMR 和实际审批仍需验收 |
| S2 角色 | Creator、原生 Worker、社区白名单、工具与记忆隔离见 [架构](ARCHITECTURE.md) |
| S3 记忆 | 自动抽取、巩固、CAS、分页修订、跨 Session 检索和遗忘屏障保留。旧 Task Memory 仅有预览，L2 语义检索已落地 |
| S4 通知 | 去重、到期与冷恢复保留。手机送达和业务成功分开验证 |
| S5 管理 | 曾在本机启用轮换和长期任务。默认策略仍关闭，验收含旧提醒保护和桌面窗口 |

2026-10-20 已记录万条性能基线、原生 Schedule 完整重启、网页治理、同模型两任务对照和保留新增记忆的回滚。2026-11-02 的受控冷切换记录对应 DSH rc.3、Character test.28、I/O test.8、Manager test.3、Remote Ops test.3。工具后插话、Typing 生命周期、单一路由与持久化失败曾完成隔离验证。这些结果不外推到现行完整 Profile、真实模型分类或多角色恢复。
