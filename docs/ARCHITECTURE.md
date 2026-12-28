# 运行架构与复用边界

[进度与验收](STATUS.md) · [目标架构](#目标架构) · [当前运行链路](#当前运行链路) · [安装与恢复](INTEGRATION.md) · [模块接口与维护入口](#模块接口与维护入口) · [当前实现决策](#当前实现决策)

## 目标架构

以下为 2026-12-20 确认的开发方向，适配目标为 DSH 0.4.0-rc.1。安装按 [接入说明](INTEGRATION.md) 执行。单仓多包统一维护，依赖按能力组合，保留独立发布和一键装配完整角色系统两种用法。

| 组合 | 职责与边界 |
|---|---|
| DSH 原生入口 | 保留原生 Agent、Creator、模型、工具、Skills、MCP、Session、Schedule 和审批。升级时以原生运行结果为基线，分别标注角色策略限制、桌面专属交互和适配缺口 |
| 官方 IM 与可选增强插件 | 长期方向，满足[触发条件](STATUS.md#官方-im-触发条件)前沿用 QQTK 网关。普通 Agent 可独立接入。官方负责平台连接、消息持久化和回执，增强插件负责身份、路由、远程审批、命令和授权通知。每个账号仅一个网关，每个会话仅一个当前路由写入者 |
| 通用 Memory 与 Worker | 可分别用于普通 Agent。记忆按可信主体与用途授权，[专业 Worker](WORKERS.md#执行与选模目标)复用原生委派，按任务授予执行范围 |
| Character | 个人助理能力与独立人格并存。主角色默认派生完整 Creator，统一面对用户、委派和交付。日程、文件、任务和知识库按显式授权共享，角色经历、关系、私聊与私人记忆默认独立 |
| Supervisor | 独立提供 macOS 与 Windows 启停、监测、单活和切换恢复。按实际通道检查上线状态，区分进程启动、凭据可用和网关就绪 |

### 账号与外部行为

角色可以使用自己的独立账号，也可以受托使用用户或项目账号。每次操作明确发言身份、平台、账号、目标对象、可见范围和授权来源。平台账号默认隔离，关联同一用户不自动共享会话、记忆或权限。发布前重新核实当前角色和账号，禁止把私聊内容自动带入公开回复。

同一平台可以同时提供私信、内容发布和软件操作。三类插件共用账号绑定和授权记录，分别核对阅读、起草、回复、发布和管理权限。平台限制自动化或账号缺少权限时，只提供获准的辅助功能，例如本地起草和人工发布。不能通过更换操作方式扩大权限。

| 交互 | 接入策略 | 核心验证 |
|---|---|---|
| 即时消息 | 私信、群聊现由 QQTK 网关接入，迁移后走[官方 IM](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.3.0-rc.4/packages/experimental/im/README.zh.md) 与增强插件。按平台、机器人账号、聊天、用户身份和角色确定会话范围 | 不同聊天和角色不能串用历史，撤权、切换或重启后旧请求不能借新身份发送 |
| 非实时内容 | 博客、贴文、动态和评论由独立内容插件处理。保留平台对象 ID、作者、原帖、父评论、正文、附件、可见范围、修订和发布时间。邮件保留自身线程关系 | 迟到或重复事件不重复处理，原文变化能触发复核，回复指向正确的内容与账号 |
| 软件操作 | 优先官方 API/SDK 与成熟 [Connector、MCP 或 CLI](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.3.0-rc.4/packages/connector/README.zh.md)。低频网页任务可用 [Browser Use](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.3.0-rc.4/docs/subsystems/browser-use.zh.md)，客户端可用 [Computer Use](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.3.0-rc.4/docs/user/guide/computer-use.zh.md)。高频流程再固化为插件或技能 | 仅在平台允许自动化且账号获权时操作。锁屏、登录验证、账号不明或无法可靠限制动作时暂停，交人工处理。应用访问许可不代替业务授权，子 Agent 也要复核 |

### 非实时互动与发布

1. 由平台事件或原生 Schedule 触发检查，用平台账号与内容标识去重，读取原帖和相关上下文。由角色决定忽略、稍后处理或起草。宿主停机后恢复时核对遗漏内容。
2. 复用 Long Tasks 保存处理进度。草稿、版本、目标、可见范围、审批人及有效期跨会话持久化。用户可修改、拒绝或取消。普通消息、模型输出和旧聊天按钮都不构成新发布授权。
3. 执行前复核授权、内容版本和目标。改稿、换账号、改变受众、过期或撤权均使原批准失效。重启或切换角色后只恢复原归属的工作，不能把待办转给当前角色。
4. 按稳定操作 ID 记录发布意图与平台回执。结果未知时先查询核对，禁止盲重发。区分保存草稿、实际发布与用户收到通知。只有获准的互动经历才进入对应角色记忆。

| 社交等级 | 行为范围 |
|---|---|
| S0 | 仅响应明确指令 |
| S1 | 在授权范围内主动阅读、浏览、整理 |
| S2 | 自主判断是否互动，生成待确认草稿。首版最高到此，公开发布须经确认 |
| S3 | 在明确授权的账号、对象与动作范围内自主回复或发布，默认关闭 |
| S4 | 按长期目标规划创作、维护关系与经营账号，默认关闭，不能扩大 S3 的授权 |

用户个人账号默认逐次确认外发。删除内容和修改账号设置单独确认，支付及消费须另获明确授权。角色独立账号也不因启用高等级而自动获得这些权限。

## 当前运行链路

当前外部通信主链：QQ SDK 的真实连接与准入 → Agent I/O 可信 Inbound（platform / adapter / account / Conversation 去重）→ Conversation Manager 唯一当前路由 → 原生 Agent / 可选 Interaction → Agent I/O 队列 → QQ Adapter 的分片、限额及平台 API。Web/Desktop 继续使用原生窗口通道。

| 出口 | 发送权威与调用链 |
|---|---|
| 普通正文、Interaction 气泡/等待/工具错误 | 原生事件/Interaction 提交完整逻辑消息 → `sendMessage` → QQ 文本 Adapter；同一逻辑 ID 不重复交出 |
| Commands 与会话获取失败提示 | 已认领/验证的入站对象 → `conversation.reply` 的短期输入回复授权 → 同一 I/O；不需要新建 Session，不授予 Memory 或通知权限 |
| 审批、问答 | 原生 Approval/userQuestions 唯一结算 → 可选 HITL Bridge → 同一 I/O；QQ 只渲染/解码按钮 |
| Schedule、Long Tasks、维护通知 | Character Outbox 唯一持久交出者 → `openNotifications` → 同一 I/O；独立 QQ 的 Remote Ops 使用其 JSON Ledger，二者不同时发送同一事件 |
| Media | 路径授权与资源校验 → I/O 附件 → QQ Adapter → 上传及媒体消息 API；上传成功不是消息送达 |
| Typing、WebSocket/Token、交互 ACK | QQ 协议控制操作，留在平台 Adapter；ACK 不结算或批准原生请求 |

所有 I/O 目标新增显式 `adapter`；这是进程内身份范围补全，不重算持久 ID。旧的低层 `sendMessage/registerAdapter` 调用可在独立 `legacy` 范围配对使用；不能借缺少 adapter 的请求进入具名平台通道。排队任务绑定注册时的 Adapter 实例，HMR/撤权后不会接管新实例继续发送。

Character Adapter 通过 QQ 自有入口的 Host-only `integration.qqGatewayLifecycle@1` 参数挂接 Identity（`lifecycle.mjs`），不再修改 Remote Ops 的 `attach`。它必须在 SDK 启动前完成绑定；不依赖同一 Cordis apply 中刚提供的服务立即可见。普通 QQ 不需要这个参数或 Character。Identity 保留 Manager 生命周期包装，使用公开 records/current/ownership 契约；当前授权还复核 Gateway Owner 策略、真实当前 record 与 Context 活性。原始 Memory 证据从 I/O 去重后的输入钩子进入，不再向 SDK Bot 插入 Character 中间件；platformData、昵称、群 Conversation 和模型参数不颁发能力。

| 持久状态 | 唯一写入者 |
|---|---|
| Conversation Session/模型/Preset/轮换偏好 | Conversation Manager 的共享 PrefsStore；Identity routes 只是历史证据 |
| Session 历史、Compaction、Schedule | 原生 DSH Session/Persistence/Schedule |
| qq_bindings、历史 routes、身份 scope | Character Identity；不把历史绑定恢复为完整 Owner 权限 |
| Character 通知 Outbox 与来源 | `character-identity/outbox.mjs`；Remote Ops 只委托并记录交接摘要 |
| 独立 Remote Ops 的通知 JSON Ledger | Remote Ops；不能作为 Character Outbox 的第二个发送者 |
| Memory/修订/治理/L1-L3 | Memory Core；Inspector 和 Tools 都调用 Core |
| 主动联系的意图、频率和结果 | `character-attention`；发送只经 Identity 的 `proactive()` 和同一个 Outbox，交接前由它再次确认。各角色的来信和联系时间合计在 `data/account/attention-contacts.json`，只存时间 |
| 语音转写、材料读取 | `character-media` 不保存用户数据；下载的声音和字幕在 `cache/media`，一天后删除。录音只交给本机识别服务 |
| 语音回复的频率 | `character-media` 写角色数据目录的 `voice-replies.json`。Owner 的每条消息另问一次模型是否在改它。自动的语音由 `interaction-policy` 代替文字发出，`voice_reply` 经 Identity 的 `reply()`；两者都进入同一个 Unified I/O，只到 Owner 当前对话 |
| 长任务 task/run 记录 | Long Tasks 的原生 storageDomain；调度仍由原生 Schedule 执行 |

诊断为可选、进程内有界观察，规范见 QQTK 的 `docs/DIAGNOSTICS.md`。同一 I/O 实例共享 HMAC 关联，原始身份/正文/凭据不进入事件；观察异常不改变授权或发送结果。SDK 默认错误中间件的直发异常路径已移除：进入 I/O 前的异常只记录固定 Host 提示，不能在没有输入授权时恢复旧 Sender 回退。

Identity 通过公开 `records / ownershipState / isCurrentSession` 契约绑定真实 Agent，SQLite routes 仅保留历史证据，不再作为当前主路由权威。Owner、项目/角色和 Memory capability 仍由 Identity 授权；Manager 不发放权限。平台 pending approval/question、额外 prompt 和 Typing 清理通过 Adapter 回调提供。

rc.3 的 Character Spawn 通过既有 Tools 包内的轻量适配转调原生实现：仅为组件重载时的注册表扫描过滤已关闭 Context，保留原生配置与授权。它不改变 Conversation Manager 的销毁顺序、不修改官方模块，也不增加 Agent Manager。确定性复现与移除条件见 [Worker 文档](WORKERS.md#rc3-销毁与热重载适配)。

Worker V2 使用官方 `subagent` 的 `agentPreset / allowedAgentPresets` 和 `spawn`。Core 声明 general、explore、librarian、oracle、metis、momus、planner；review 仍可选，社区引用经可信构建配置审查。Character 唯一 Root 保留完整 Creator，按需向 Planner 请求草案；Worker 是独立 Preset，工具/Skills 按原生 Scope 装配，不继承 QQ/Memory 或父历史，`maxDepth:1`。角色/白名单/Root 策略共用词表；Worker Preset 用原生 restrict/guard 屏蔽只读搜索以外的 Host 全局工具（见 WORKERS），不增加 Manager、Spawn Provider 或 Agent Loop；隔离验收及部署边界见 STATUS。Inspector 是额外可选双端插件：原生 `dsh.client` 将 React 页面注册到 `settings.section`，复用 DSH 导航、组件与主题；通过 Connection RPC 与受控 Core API 访问记忆。四个核心插件与可选 Extras 边界保持；详见 [Worker](WORKERS.md) 和 [Inspector](MEMORY-INSPECTOR.md)。

| 组件 | 之前 | 现在 |
|---|---|---|
| 版本化 QQ 基础适配 | `agents + qqRemoteOps` 必需 | `agents + conversationManager`；原生 `agentPresets` 组合会话；Remote Ops 可选 |
| Remote Ops | 显式安装根目录下的私人维护脚本 | 独立状态目录和 Owner；可选 Host `qqMaintenance` 后端；兼容旧 root 后端 |
| Memory Core | `characterIdentity` | 标准 `memoryIdentity@1`、DSH LLM/Agent/默认模型；不导入 QQ/Character |
| Memory Tools 默认入口 | Character 身份、提示词、通知查询 | `memoryIdentity@1 + dshMemory + tools + systemPrompt`，Agent-scoped |
| Tools `character.mjs` | 无独立边界 | 同包内专用入口：旧工具名、Character 提示、QQ 通知查询 |
| Character Identity | QQ Owner、会话绑定、通知账本 | 原有职责 + 标准可信身份适配、QQ 全消息确认策略；通知 Outbox（`outbox.mjs`，唯一写入者）经 Agent I/O 通知器发送 |
| Character QQ Adapter | 包装 Remote Ops attach | Host-only 生命周期参数；只允许配置的 Character Preset，不接受解析失败降级 |
| Definition / Creator 派生 | 固定默认路径和 Preset | 角色路径、Preset ID、数据目录可配置；官方 Creator 指纹变更触发重建 |

## 数据流

```mermaid
flowchart LR
  QQ[QQ SDK 与入口白名单] --> G[单一 QQ Gateway]
  G --> IN[Agent I/O Inbound]
  P[模拟第二平台 Adapter] --> IN
  IN --> CM[Conversation Manager / 唯一路由]
  CM --> A[原生 DSH Agent / Interaction]
  A --> OUT[Agent I/O Outbound]
  OUT --> G
  G <--> H[原生 Approval / HITL Bridge]
  G -.可选.-> O[Remote Ops]
  O -.可选.-> M[可信维护后端]
  G --> CI[Character QQ Adapter + Identity]
  L[其他项目的可信 Host 入口] --> LI[独立 Identity Provider]
  CI --> I[memoryIdentity v1]
  LI --> I
  I --> C[Memory Core / SQLite]
  A --> T[Agent-scoped Memory Tools]
  T --> I
  T --> C
  C --> E[原有 LLM 提取队列与治理引擎]
```

图中 CI 和 LI 是替代配置，单个作用域只装配一个 Provider。其他项目不需要安装 Character Identity、QQ Adapter 或两个 Character Bundle。

Inspector 可以直接依赖 Core 的管理 API；Core 不反向依赖 Inspector，不新增接口服务。Character Adapter 对 Identity、Memory 的组合依赖是项目边界，不要求 Remote Ops；基础 QQ 或通用 Memory 也不要求安装这些 Character 组件。旧 Worker 模块仅保留无操作兼容入口，新 Preset 不引用它。

v0.7.8 主体目标已有实现，但项目范围仍由可信 binding 固定；尚无任务级 grants 或项目管理 UI。主路由/生命周期现由独立 Manager 管理，稳定通知目的地和 Outbox 仍在 Identity。原生 Schedule 固定原 Session，经持久 qq_bindings 冷恢复原根，不迁移提醒；长期任务仍使用原生 storageDomain 和独立任务根。旧 Task Memory 只有只读预览，正式导入未开发。

后续 NapCat/OneBot Adapter 可复用 Manager，只负责协议、可信入站/发送和审批展示；当前没有 NapCat 连接器。跨平台账号关联、多用户/群聊策略、Approval/Notification Router 尚未实现。未来审批必须沿用唯一原生 Approval，Identity 验证审批人，Router 选渠道；通知使用稳定 Conversation 目的地，不能绑定临时 msgId。namespace 不自动代表身份或跨平台共享权限。

## 可信契约

Host 服务 `memoryIdentity`：

- `contractVersion: 1`。
- `forSession(sessionId)`：查询真实 Host Agent/Session，返回不可伪造、可撤销的句柄。不得把模型提供的 principal/project/namespace 直接包装成权限。
- `authorize(handle, 'read'|'write')`：验证句柄仍有效，返回 `{principalId, namespaceId, projectId}`。
- `current([principalId, namespaceId, projectId])`：只返回同作用域的可用 Session，供中断提取任务恢复；不得跨项目退回默认用户。
- `onEvidence(listener)`：订阅可信入口证据，返回卸载函数。事件是 `(handle, {sessionId, eventSeq, origin, messageId, text, receivedAt})`。真实用户原文使用 `direct_user`；模型记忆工具只产生 `inference`。工具输出不可冒充用户。
- 可选 `confirmationEvidence(handle, {memory, quote})`：Host 核对真实、近期的完整确认输入，返回来源。未提供时 confirm 工具拒绝执行，不静默确认。

Core 提供 `dshMemory`，保留 `characterMemory` 服务别名。SQLite 原有 `character` 列承载通用 namespace；旧 Character scope 值保持不变。test.8 的部署记录已确认生产迁移到 Schema 3；本次审计修复没有访问生产库，也没有再次部署。可选 Host 字段 `agentId`、`memoryMode`、`l3Tokens` 控制人格化与投影；模型不能填写这些权限字段。

当前源码的读取先验证 Host、Agent 和形成模式，再排除退休证据，汇合可见用途做相关性排序与预算。冲突检查只在当前可见集合内进行，避免暴露另一 Agent 的私有条目。新形成的人格化来源带 `memoryPolicy`；Assistant 不读取 Character 或缺少模式标记的历史人格化记录。详细兼容边界见 STATUS。


身份句柄只在当前进程有效，Session 恢复后重新由 Host 确认。示例 Provider 用实际 Agent 对象、挂载的 Preset 和 WeakSet 颁发/验证句柄。它用于可信单用户本机入口，不是互联网登录或多租户认证系统。能够加载任意 Host 插件的代码属于可信计算基，插件同进程执行不构成恶意代码沙箱。


存量审计只读原生 `schedule.catalog()` 与 `sessionPersistence.stat()`；仅从固定作用域的 `routes/qq_bindings`、QQ prefs 当前/previousSessionId 出发，沿原生持久 `parentSession` 向祖先查证，并核对 Preset 与非委派根。Preset/cwd/消息正文相同都不能单独证明归属。启动/冷恢复可事务补齐已核实的**提醒绑定**，不修改主路由、Schedule 或 Memory；并发证据变化拒绝补写。归属不明的冷恢复在原生投递确认前拒绝，保留任务；已存活的未绑定根在原生 `followup` 接入前拒绝 Schedule，避免消费 occurrence，工具及模型也被拒绝。重载扫描已有 Character 根，实际 Agent 上的门禁动态查询新 Provider；不增加 inbox、调度器或权限存储。此处不替代有权加载任意 Host 插件的可信计算基。

DSH 0.2.2 的 Schedule 目录项以 `target` 表示投递目标：只有 `{kind:'session'}` 的固定 Session 进入上述归属链审计；`new_once`/`new` 或缺少目标的行一律记为 `untrusted_target`，不从 Session ID、Preset 或记录推定 Owner。0.2.2 的 `schedule_*` 模型工具改为 Host 范围，Owner 根上限定为 Owner 自己的提醒：`schedule_create` 只能 `target:this_session`；`schedule_view`/`schedule_edit` 只能操作固定投递到调用 Session，或投递到持有持久提醒绑定（`qq_bindings`，与提醒送达使用同一证据）的早先 Owner Session 的任务，改投只能是 `this_session`。Long Task 根、角色/其他主体与未证明归属的 Session 一律拒绝。准入守卫（同步）只检查参数；归属在原生工具体运行前的 `tools/execute` 环节，用新鲜的原生 `view()` 判定，修改再以该修订号钉住原生 `expectedUpdatedAt` CAS，因此不依赖缓存，也不会因并发改投而写到别人的任务上。视图失败、服务缺失或调用方已被轮换下线时拒绝。`schedule_list` 仍是同一 Owner 的 Host 范围只读列表。0.2.2 新增的 `[SCHEDULE CHANGE]` 管理通知不是到期提醒，不进入 Outbox。Long Tasks 的新任务使用 `new` 目标（每次触发新建任务 Preset 的 Session），在这份审计中按上述规则记为 `untrusted_target`，这是预期结果：它们不是 Owner 提醒，归属由 Long Tasks 在 pre-step 认领时用任务账本、原生计划 ID 与 `view()` 证明，Owner 的 `schedule_view`/`schedule_edit` 也因此无法触及它们。

可选角色模式（I1/I2）：QQTK Identity & Access 是 Agent I/O 与 Conversation Manager 之间的第二道闸门，决定 Principal、角色与可撤销授权；Character Identity 只对 Owner 绑定身份、Memory、提醒与 Outbox，对其他角色仅放行其角色 Preset Session。细节见 [Identity & Access](IDENTITY-ACCESS.md)。

## 生命周期与单例

- QQ 接入、问答与审批只由基础 Gateway 建立。Core 的 Adapter 调用该 Gateway；Extras 不包含 QQ 条目。Preset 不创建连接。
- 维护补丁在进程级共享注册表中按 QQ appId 占用租约；重复模块副本也拒绝重复启动。卸载先停止 SDK/Session，再释放租约。
- 多进程不能靠内存租约互斥；部署脚本用维护锁和单活检查隔离真实 QQ 验证与生产。
- 上游 QQ 用户目录偏好会跨 Profile 共用；维护补丁优先使用 DSH_HOME/qqbot。不同项目必须分开 DSH_HOME；无环境配置时保留旧路径，不自动迁移或覆盖旧数据。
- Remote Ops 在 Gateway 引导时可选绑定。运行中新增/移除它应重载 Gateway 或重启 Profile；暂不支持无重载的动态能力发现。
- Character Adapter 保留 QQTK 通知到 Character outbox 的桥接，卸载撤销身份。Outbox 只经 Gateway 交来的 Agent I/O 通知器发送（稳定 Owner 目标，不要求当前 Session；每个分片前复核 Gateway 附加、Owner-only 策略与提醒来源 Session 的绑定证据），没有通知器时保持待发。失效 Preset 拒绝服务，不能退回权限不同的宿主组合。

## 记忆与兼容边界

保留既有三类记忆、FTS5、CAS、近重复处理、时效、来源、遗忘防复活和提取队列。test.8 已新增 L1、跨事件 L2 巩固、L3 摘录投影及话题消费策略；不追溯改变 test.7 交付声明。test.12 增加受限分析 Worker。冲突的完整语义判断、网络投递 exactly-once、提醒目标迁移与跨机器认证仍不是已完成能力；test.13 的可选 QQ 轮换已隔离验证并在本机启用，实际收件待验收。

## 模块接口与维护入口

新装时从 [安装说明](INTEGRATION.md) 开始。macOS 多角色实例沿用 launchd → macos-service → QQTK portable start → Host。监管器与 Host 共享 Home 锁，确认空闲且旧进程退出后切换链接，再校验新进程、角色、人设和启用时的网关。恢复未完成事务时先等待旧进程释放锁。角色目录中的会话、记忆和语义索引随角色切换，账号授权由实例持有。

分层筛选、授权和回滚见 [Inspector](MEMORY-INSPECTOR.md)、[身份权限](IDENTITY-ACCESS.md) 与 [接入说明](INTEGRATION.md)。Inspector L3 Browse 现在返回逐条投影引用，不再返回单个投影容器；原 `projection()` 接口不变。

| 模块 | 当前接口/位置 | 管理与停用 |
|---|---|---|
| Identity | `packages/character-identity`，memoryIdentity v1 / QQ binding / outbox；新增 `characterIdentity.route(handle)` | Core 管理；撤销绑定即撤销记忆访问 |
| Memory Core | `LayeredMemory`；Inspector 接口在 `layered.mjs`，仍由 Core 强制 ACL/CAS/屏障 | 关闭 UI 不影响 Core；Schema 3，无本轮迁移 |
| Memory Tools | 通用 `index.mjs` / Character `character.mjs` / 分析 Worker `worker.mjs` | 每个 Agent Preset 单独装配 |
| Definition / Worker | `packages/character-definition` 构建派生 Creator；`worker-policy.mjs` 同源角色/白名单/Root 策略 | Core 七个分析角色、可选 review/审查社区引用；验证范围见 STATUS |
| QQ Adapter / QQTK | 现有专用 Adapter + 独立 QQTK | 复用唯一网关，Remote Ops 可选 |
| Interaction | 独立可选 Agent 插件 | 外部通道提交完整气泡，原生窗口保留流式 |
| Inspector | `packages/memory-inspector`，原生 `settings.section` 客户端、Connection RPC 和受控 Core API | 普通插件，Extras/Profile 声明一次；默认只读，可独立禁用 |
| Session / Schedule | Manager 持有当前路由，Identity 保留历史 routes 和 Outbox | 自动轮换默认关闭，旧提醒不迁移，详见下方决策 7 |
| 角色管理 | `packages/character-manager` 注册表、运行时人设和切换请求 | 默认关闭。由监管进程停稳旧 Host 后切换角色目录，详见 [管理](MANAGEMENT.md) |
| 语义召回 | `packages/memory-semantic` 为 L2 排序 | 可退回 FTS5，详见 [检索](SEMANTIC-RECALL.md) |

测试入口：`tests/inspector.test.mjs`、`tests/workers.test.mjs`、`tests/workers-host.mjs`、`tests/notifications.test.mjs`、`tests/inspector-host.mjs`。`scripts/run-inspector.ps1` 创建全新数据目录，不读取生产配置或凭据；`--workers` 验证 Worker Preset 的原生委派/攻击及两个 Host 进程重启，`--extras` 验证 UI/review 可选装配。`--preview` 仅用于合成数据预览，临时登录便利路由只存在于测试探针，不在发布插件中。

`--modules` 使用普通 Creator 和示例通用 Identity，真实挂载/卸载 Core、Inspector 与 Interaction；不加载 Character Identity 或 QQTK。`--extras` 从原生测试 Bundle 加载工具并验证停用/恢复；不是再次注册 QQ Gateway。候选准备契约集中在 `scripts/deployment-plan.cjs`，回归在 `tests/deployment-plan.test.mjs`，不形成新的运行时服务。

边界、示例与验收见 [Worker](WORKERS.md)、[Inspector](MEMORY-INSPECTOR.md)、[test.12 历史验证](https://github.com/EJYDOvO/character-agent-v1/blob/91d37a0/docs/RELEASE-test12.md)。

## 当前实现决策

沿用 v0.7.8 的权限与数据保护约束。设计沿革见 [ADR-040–062](architecture-planning/DECISIONS.md)，其中 ADR-050、055、058–062 涵盖身份、兼容、投递和迁移。编号保留原实现决策顺序。旧版本的验证与部署记录仅适用于当次环境。

1. 四个核心运行插件、Core/Extras、Creator 构建派生保留。QQTK 位于 `qqtk/`，可独立安装，一个 QQ Gateway 和审批处理器。
2. Worker V2 使用原生独立 Preset/Spawn，Character 是唯一 Root。Core 声明 general 与六个专业分析角色；review 仍可选；声明、白名单和 Root 策略同源构建，`maxDepth:1`，不继承 Root 的 Memory/QQ 身份，工具范围见 WORKERS。Planner 只是按需计划草案角色，不引入第二套调度。社区 Preset 先由 Host 审查安装再加入显式构建白名单；不采纳上游旧 toolFilter/persona 接口。
3. Memory Inspector 是可选通用 Host 插件，复用原生 Web listener 和认证。使用原生 `dsh.client` 和 `settings.section` 内嵌到网页/桌面共用设置页，不提供外置 HTML 或 iframe；不新建管理服务。
4. GUI 不颁发身份。Host 认证 Owner 只可选择可信 Provider 已授予 Core 的上下文，所有操作再次经过授权和 CAS。
5. 版本恢复受现有屏障限制，只恢复仍有效的同内容元数据；不会恢复被纠正或遗忘的正文。
6. Schema 继续为 3；Inspector 不新增库。关闭 UI 不关闭记忆和整理。
7. Schedule 仍绑定 Session。test.13 在 QQTK 中提供默认关闭的主 Session 轮换：真实 Host 重启或 12 小时无用户输入后，下次安全交互创建空白根 Session。忙碌/审批/未完成收件箱延后处理；旧提醒保留原根 Session，Identity 持久绑定冷恢复，不能劫持当前主路由。通用 QQ 无可信桥接时因已有提醒而延后轮换。
8. 历史 test.12 及当次审计均在隔离环境验证，未修改生产配置或连接真实 QQ。部署执行遵循有效授权及当次发布门禁；不得把默认部署授权当作已通过门禁。
9. Inspector L3 管理以有效引用条目为单位，投影元数据单列。各层类型/状态不混用，日期从用户时区转为带时区 ISO；公开脱敏不能参与内部形成模式判断。
10. 回滚首先保全当前记忆。旧代码须在一致副本上验证 Schema、内容和治理屏障；兼容则只恢复 Profile/配置，不用旧快照覆盖新记录。版本与打包摘要分别核验，不能按主版本号假定 Inspector/Interaction 同步版本。
11. Inspector 直接消费 Core 管理 API；只约束 Core 不反向依赖 UI。候选准备共用版本与补丁校验，按有效声明选择可选产物，Remote Ops 保留已验证的安装版本，不隐式降级。
12. 公开库保留运行代码、模板、维护脚本和有复现价值的回归测试。逐轮审计、原始输出及一次性调试材料只留本地忽略目录；当前状态统一在 STATUS，历史文件不作为新部署门禁。
13. 独立长期任务是 Extras 中默认停用的可选包。复用原生 Schedule/Session/Preset/storageDomain 与既有 Outbox，执行账本在 pre-step 认领 occurrence，不重放不确定副作用。任务根 Session 没有 QQ/Memory 身份，默认无工具；需要工具时必须由 Host 同时声明 taskPlugins 与 allowTools。此功能不是开放执行权限的通用 Worker 或主代审批实现。
14. Iteration 08 不重算历史身份、路由或通知 ID。Adapter 纳入进程内 I/O 范围；旧发送绑定原注册实例。Character 使用显式 Host 生命周期参数，不通过 Remote Ops 挂接，也不增加统一 Identity 服务；Manager 仍唯一当前路由权威。
15. scoped input reply 只回应已验证/认领的输入，五分钟有效并逐片复核准入；不创建 Session，不等价于稳定通知或 Memory capability。缺少可信输入时不能用旧 Sender 回退。
16. Diagnostics v1 共享 I/O 实例的脱敏关联，但不统一日志器或新增数据库。诊断开关、异常和存储失败不能影响授权/发送；原生业务异常不会被诊断吞掉。发布条件见 [09 验收](STATUS.md#09-验收顺序)。
17. 需要 Agent 执行的定时任务只有一套 Task / Run 生命周期（Long Tasks），不为普通 Schedule 另建结果回传。新任务使用原生 Schedule `target:new`：每次 occurrence 由 Host `sessionController` 新建任务 Preset 的独立 Session，Run ID 只由任务 ID 与 occurrence 决定，Session 在 pre-step 认领时绑定到 run；缺少 Session 创建器时明确失败，不降级到共享根或 QQ 主会话。历史 `target:session` 任务原样兼容，不迁移。纯提醒仍走 Identity 的到期提醒轻量路径，不启动 Agent。结果与活动汇报都只经 Identity Outbox 发出，Interaction 的 schedule 来源过滤不放开。
