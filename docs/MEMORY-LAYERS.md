# 分层记忆

本文件描述当前源码实现及默认配置；实际部署与验证范围见 [STATUS](STATUS.md)。仍是原来的四个运行时插件，不增加人格化插件或第二个数据库。某个实例是否启用人格化，应读取该实例 Host 配置和状态工具，而不是根据默认值判断。

## 手动来源与遗忘（test.28）

Memory Tools 的 remember/correct 经 Core `toolSource(issuedHandle, eventSeq)` 获取当前可信用户输入的原始 message/event 引用；模型参数不能指定权限或来源。短输入可在显式保存时进入 L1，仍保持 inference/uncertain，不因关联用户输入就自动确认模型归纳。没有当前可信输入、来源已退休或序号不符时拒绝；基础 MemoryStore 的旧接口不变。`autoCapture:false` 不做自动入库/提取，但保留有界的当前输入索引供显式工具使用。

遗忘/纠错沿现有证据关联退休 L1、阻断兄弟记忆与旧提取结果，并使 L3 失效。Schema 仍为 3，无数据迁移。对旧手动 inference 只有工具时序、没有输入 ID 的已撤销记录，不能伪造精确 L1 关联：同作用域、同原始 Session 中不晚于该序号的旧证据暂缓自动提取及巩固；提取任务标记 `source_review_required`，不反复调用模型。原始 L1 不自动删除、归属不自动补齐；恢复整理需要可靠 Host 证据的人工核对，不能通过简单重试解除。较新输入、其他项目/Session 不受该范围限制。部署没有对存量记录补写来源或执行迁移。

## 层次与数据流

```mermaid
flowchart TD
  H[可信 Host 入口 / memoryIdentity v1] --> L1[L1 experiences / 原始来源引用]
  S[原生 Session 与 Compaction / L0] -->|成功生命周期，仅检查遗漏| L1
  L1 -->|空闲提取 / 明确事实| L2[L2 原有 memories + FTS5 / CAS]
  L1 -->|低频跨事件巩固| L2
  L2 --> G[general / Semantic Episodic Procedural]
  L2 --> P[可选 user relationship self / 按 Agent 隔离]
  G --> L3[L3 有效 L2 的摘录式投影]
  P --> L3
  L3 --> C[每轮上下文]
  L2 -->|当前可信话题检索 / 主动 Recall| C
  L2 -->|trace| L1
```

“统一 L1”指同一授权三元组 `{principalId, namespaceId, projectId}` 内共用经历表，不是跨用户、角色或项目的全局共享。不同项目默认用不同数据库和三元组。管理员若有意配置相同数据库与三元组，就明确建立了通用 L1/L2 共享边界。

- **L0**：沿用原生 Session、持久化、压缩。没有接管或修改官方实现。
- **L1**：保存 Host 已验证的正文、来源种类、原始 Session/message/event 引用、Agent ID、摘要指纹和状态。相同来源重复到达不重复入库；来源 ID 相同但内容不同拒绝。敏感或注入样式文本拒绝进入记忆。后台入口跳过短于 8 字符及本地确认口令的输入。
- **L2**：沿用原有 `memories`、FTS5、修订、CAS、来源、有效期和遗忘表。种类仍是 Semantic/Episodic/Procedural。Host 可把明确事实直接保存为 L2，并留下 L1/来源；模型工具写入默认 uncertain。已有历史 L2 不被伪造出“原始经历”。
- **跨事件巩固**：至多读取最近 40 条有效 L1 和有限的相关旧 L2，模型提出至多 8 项候选，每项必须有 2–8 个不同事件、逐字引文和至少两份不同正文。已有结论可补充证据；近似重复只在相同主题、种类、极高词项相似度且数字/否定一致时复用。当前可见用途中相同 `claimKey` 的不同事实作为冲突，不进入 L3，留给纠错/确认；这是保守主题比较，不是完整语义冲突判定。候选显式提供 `expiresAt` 时保留并校验日期，不代表模型能可靠自动推导有效期。
- **L3**：从有效 L2 选择少量可信条目，复制原文并附 ID、revision、用途、置信状态；不调用模型再次改写摘要。未确认的单次推断不进入；多事件支持仍标 `supported`，不是已确认事实。近期将过期（7 天内）或有冲突的条目不进入。预算默认约 1200、上限 1500 个**估算 Token**，含标题和 JSON 元信息，最多 12 条，不截断单条正文。

读取先过滤形成模式和失效证据，再排序/预算，不再先按最新 100 条或每用途 20 条截断。Recall 跨可见用途统一相关性排序；同文记录选择一个代表。L3 按置信、种类和证据数评分，同分优先较早建立的事实，避免新更新时间自动挤掉长期约定；尚无语义重要性评分。L3 去重保留一个可追溯代表 ID，不合并或删除底层条目；投影内容指纹不变时不写数据库，仍会重新检查权限、冲突及到期。

估算使用独立的 Unicode 启发式（ASCII 约每 3 字符一 Token，非 ASCII 每码点计 2）。它比本机 SDK 的纯字符比例更保守，但不是当前模型的真实 tokenizer，不能保证任意提供方的实际 Token 数严格等于估算。Host 类构造器允许注入 `estimateTokens`，以后可以接模型 tokenizer。

## 可选人格化

`memoryMode` 由可信 Host 返回；模型工具没有 mode、身份、Agent ID 或作用域授权参数。

| 模式 | 通用记忆 | 人格化巩固策略 |
|---|---|---|
| `off`（默认） | 正常提取、巩固、召回与 L3 | 不读取或生成 user / relationship / self |
| `assistant` | 保留 | 工作偏好、协作约定、实际任务反馈；只读取明确在 Assistant 策略下形成且符合其基本规则的人格化条目 |
| `character` | 保留 | 有依据的用户画像、互动约定/共同经历、Agent 实际反馈认知；不改固定 Persona |

人格化 L2 仍在同一个 `memories` 表。Core 通过内部 WeakMap 能力句柄把根作用域映射为保留命名空间 `@layer3:<hash(root, agent, purpose)>`，授权始终回到原 Host 句柄。外部 Provider 不得使用此保留前缀。内部名称只是兼容存储编码，不代表单独的 L3 数据库。三类人格化用途的记忆种类仍然是 semantic / episodic / procedural。

`agentId` 是 Host 配置的稳定逻辑 Agent 标识，不是每次启动变化的 Session UUID。开启人格化必须提供它；Character 默认使用配置的 Preset ID，示例本地 Provider 默认使用 allowedPresetId。不同 Agent 即使共享根 L1，也不能读取彼此人格化 L2/L3；relationship/self 的证据必须属于该 Agent。self 至少要包含一次 Host 核验的真实任务结果，拒绝姓名、年龄、身份等固定设定内容。Off 的旧 Provider 未提供 agentId 时仅使用 Session 级投影缓存，L2 仍可跨会话召回。

切到 Off 是隐藏并停止人格化，不删除已有数据；恢复原模式和 Agent ID 后可以重新使用其仍有效的记忆。固定 Persona 继续由 Definition/构建时 Preset 管理，记忆正文从不成为授权来源。

审计修复后，新人格化来源 JSON 带 Host 生成的 `memoryPolicy`，模型没有该授权参数。Assistant 不读取 Character 或缺少标记的历史人格化记录，包括 get/inspect/trace/recall/projection；Character 仍可管理这些记录以及 Assistant 记录。旧 namespace、ID 和条目不重写。Assistant 的基本内容检查同时用于形成、纠错和读取，但关键词检查不是任意改写的语义安全证明。人格化纠错在当前模式下重新标记，不能借 Character 修改内容后沿用 Assistant 标签。

跨用途冲突只在当前授权可见集合中计算。确认某项时保存本 Agent/模式对当时其他候选修订的摘要；新候选或被修改的候选会重新触发冲突。摘要不包含其他 Agent 私有 ID；其他模式/Agent 不继承此取舍。general 事实本身仍遵守原共享边界。

## 可信入口与消费

契约 v1 保持兼容，`authorize` 可额外返回：

```js
{ principalId, namespaceId, projectId,
  agentId: 'research-assistant', memoryMode: 'assistant', l3Tokens: 1200 }
```

`onEvidence` 继续传 `(issuedHandle, evidence)`。可接受的 L1 来源只有：

- `direct_user`：Host 认证入口收到的真人正文。
- `verified_tool`：Host 确认的真实任务结果；不能仅因为模型说完成，或任意工具输出里写了成功，就设置此来源。

工作经验走这个入口：`learn(handle, {lesson, scope, run}, eventSeq)` 只由 Host 在一次任务核对之后调用（见 [character-work](../packages/character-work/README.md#核对与经验)），存为通用分区里的 `procedural` 记忆，来源带 `taskRun`，所以默认的 `off` 模式也能用。单次经验只在相关话题出现时召回，不进入 L3。`reviewed(handle, {id, outcome})` 在结论改变时让相反的经验作废。

Core 不导入 QQ SDK。现有 Character Provider 继续提供 Owner QQ 原始正文。**本版未把任意工具输出正文自动升级为 verified_tool**。原生 turn/end 会核对最近 400 个事件中的 tool/call 与 tool/result 引用、callId、turn、role、source 和 isError，仅记录工具名、返回状态、计数和事件编号，不保存参数、输出或错误正文，也不把“正常返回”当作目标完成。记忆工具本身不参与这种任务记录，避免形成自我引用循环。其他有语义的任务结果须由可信 Host 适配器验证后发布相同契约。

self 的存储、策略、隔离和上述原生执行元信息入口已实现；从复杂工具输出自动判断任务成败未实现，生产 QQTK/Schedule 到 self 的专用语义桥接未启用。通知账本保持原用途，没有被当成任务成功证据。原生工具配对入口有确定性测试，尚未完成真实模型多轮任务形成 self 认知的端到端验收。

DSH 普通 `user/message` 可能来自插件、摘要或模型决策，不能直接建立真人身份。`session/event` 只处理实际注册 Agent 的同一个 Session 对象，监听 `turn/end` 和无 error 的 `compaction/end`；不读取普通消息或 checkpoint 正文形成 L1。遗漏检查补排已经在可信 L1 中、尚无对应任务/记忆的证据，并在最近 400 个原生事件内补记遗漏的已结束工具调用元信息。无法找回入口插件未捕获的原始 QQ 正文，也不扫描旧私聊历史。

每轮系统上下文调用 `store.context(handle)`：

1. 重新验证并生成当前 Agent 的 L3。
2. 用可信入口同步更新的当前话题检索 L2；寒暄等没有内容的短消息也更新话题，不写 L1。按根作用域/Agent/Session 保存在内存中，30 分钟过期；重启后等待新可信输入，不从旧 L1 猜当前话题。少量明确追问可拼接 5 分钟内的前文，显式新话题直接替换。
3. 无可信话题时只加载 L3。敏感/不合格或确认口令输入清空话题，不沿用陈旧文本。L3 的 ID 和相同内容先从候选排除，再排序、预算；自动 L2 使用实际渲染字段的约 5000 字符预算，主动 Recall 保留原有返回结构及默认 2400 字符预算。它们都不是整轮模型 Token 硬上限。
4. 原有主动 `recall` 保留；需要证据时调用 `trace`。

## 后台节奏与一致性

- 入站轻量记录 L1 与持久提取任务，不阻塞到模型完成。
- 值得整理的消息才进入队列：长度达到 8，或按“汉字算 2、字母数字算 1”达到 8，并且不全是寒暄、语气词、标点或表情。
- 同一会话的消息合在一次模型调用里整理，满足任一条就开始：安静 10 分钟；攒够 20 条；已经换了新会话。对应 Agent 正在 running 时等待。每条记忆的引文只能来自其中一条消息，来源就记那一条。
- 失败后隔 5 分钟重试，每批减到 5 条、再到 1 条，三次后标为失败，避免一条有问题的消息拖累其他消息。
- 明确要求“记住”时由 `remember` 工具当场保存，不等整理。跨事件巩固只在安静时进行。
- 跨事件巩固默认同作用域/Agent/模式间隔 6 小时；完全相同输入跳过。成功后的输入指纹也记为已处理，避免自己的输出触发下一轮相同整理。
- 同一输入最多 3 次失败尝试；重启把 running 标记恢复为可重试状态。失败记录不保存模型原文或凭据。当前尚无独立的“重置巩固重试次数”Agent 工具。
- 模型请求发出前后重新核对 Host 权限、证据与策略指纹。等待期间发生遗忘、纠错、模式改变或作用域撤销时，不提交旧结果。
- 每个候选用 SQLite savepoint 隔离，保存 L2、来源、证据关联、置信更新和冲突记录同时提交。
- 纠错、遗忘和过期会退休关联旧 L1、清空其正文、取消并清空对应提取任务，清除根作用域所有 L3 缓存。所有关联此证据的 L2 在普通召回/投影中失效，不从旧证据重建。
- 根作用域同时保留退休指纹/来源屏障，遗忘还复用原有近似词项墓碑；不能把已遗忘的 user/relationship/self 内容改存为 general 来绕过屏障。模型仍可看到原 Session 的旧文本，但手动 remember/correct 和巩固都要经过屏障检查。
- 根作用域退休指纹也应用于已有 L2 的有效性检查；若不同用途已存在完全相同的副本，遗忘后这些副本不会重新出现在 Recall/L3，且不能被确认复活。
- 这是保守的“整条经历退休”：同一事件含多个事实时，纠错其中一项可能使同事件其他推断也失效。新的纠正值单独保留，可能需要新的可信证据/确认。它优先防复活，尚未实现句子级证据编辑。

置信值 0.8 是“多事件支持”的排序等级，不是校准概率。引文检查证明候选引用了真实事件，不自动证明归纳逻辑正确；模型仍可能理解错误。原有人工检查、纠错、确认和遗忘用于治理。所有记忆均以参考资料注入，不能改变 Host ACL、审批或固定 Persona。

## 说法不一时的确认

同一主题（`claimKey`）下正文不同的记忆互相标记冲突，不进入 L3。提取和巩固时会看到已有记忆的主题名，让同一件事用同一个主题。

- **只问一次**：Owner 的消息用具体的词提到这个主题时，当轮上下文附上这几条，让主模型先判断是否真的矛盾，真矛盾才顺带问一句。同一组说法只在一条消息里提供一次，重启后也不再问；组里多了新说法，隔 7 天才会再提。一条消息最多带一个问题。Core 不能确认模型是否真的问出了口；没问成的仍可在管理页看到“说法不一”。
- **怎样了结**：用 `settle` 工具。`replaced` 表示用户说明了以某条为准，其余标为 `superseded`，不再出现在召回、上下文、L3 和共享资料里；同一条原话里的其他事实不受影响，这一点与“更正”“遗忘”不同。`both_true` 表示并不矛盾，都保留，出现第三种说法时才重新算冲突。
- **旧值不会自己回来**：重新提取旧消息不能恢复 `superseded` 的记忆，只有之后新说的话可以。
- `settle` 需要当前有 Owner 的消息作为来源，后台提取不能调用。Host 不核对用户原话与选择是否一致，这与“更正”相同。
- 记录在新表 `memory_questions`，只有哈希和消息编号，没有正文。Schema 版本仍是 3；旧版本会忽略这张表，并把 `superseded` 当作无效记忆。

## 共享资料

开启角色管理后，Owner 可以让一条记忆对所有角色生效。每个角色仍然各用一个数据库；共享的只是 `data/account/shared-memory.sqlite` 里的副本，配置项是 Core 的 `sharedDatabase`。没有开启角色管理的安装没有这项功能。

- **怎样共享**：角色先保存记忆，再调用 `character_share` 提出申请，参数里必须写明 `until`（`forever` 或带时区的截止时间）。每次都弹出 DSH 原生审批，写明原文、对象（全部角色，包括以后新建的）和有效期；Owner 的话不是正好这一句时，原话也一并显示。聊天里的任何说法都不直接生效，因为期限、条件和例外无法从文字里可靠判断；写在正文里的期限也不会自动生效。没有审批通道时拒绝。
- **同意的范围**：同意只对当时显示的记忆编号、修订、正文、类别和期限有效，写入前逐项再核对一次；等待期间有任何变化，或会话不再属于 Owner，同意作废。实际期限取同意的期限与来源记忆到期时间中较早的一个。
- **管理页**：在 `/character/` 的“记忆”里选一条，选有效期和类别后直接共享（需要 `inspector.writable: true`），这里操作的是 Owner 本人，不再审批。
- **改期限**：同一条记忆用更早的 `until` 再申请会直接缩短，不用审批；延长要重新同意。
- **其他角色看到什么**：正文、类别（基本情况、长期偏好、工作资料）和来源角色，并注明不是自己亲历。看不到来源角色的其他记忆；角色用工具把共享资料另存成自己的记忆会被拒绝，除非 Owner 也亲口对它说过。Contact 和 Guest 看不到共享资料。
- **撤回**：在任一角色里要求撤回（`character_unshare`），或在管理页撤回；正文会从共享库擦除，来源角色自己的记忆保留。来源记忆被遗忘、更正或过期时，副本自动撤回；更正后的内容要重新共享。撤回之前已经写进聊天记录或工具结果的内容，仍留在那次会话的历史里。
- **合并不扩大范围**：来源记忆并入另一条时，只有两条除句末标点外完全相同，副本才跟过去，并保留 Owner 同意过的原文和期限（取较早的到期时间）；否则撤回。副本的期限只会缩短，延长要重新同意。
- **限制**：最多 50 条，每条不超过 300 字；`relationship` 和 `self` 类不能共享。共享资料按词匹配排序，不进入语义索引。

## 工具与配置

原有九个通用工具及 `character_*` 别名保持；增加 `memory_trace`、`memory_projection`、`memory_layers_status`，Character 入口对应 `character_trace`、`character_projection`、`character_layers_status`。`remember` 仍保存通用 L2，人格化条目由专用后台巩固策略生成；Owner 可用原有 inspect/correct/confirm/forget/merge 管理它们。

```yaml
# Profile config 覆盖会替换整块配置：先复制已安装 Core 的完整 Identity config，
# 保留实际 presetId、bindingFile、stateFile，再设置模式；以下路径只是占位。
- id: character-identity
  config:
    presetId: qq-character
    bindingFile: '<ABSOLUTE_PROJECT_DATA>/binding.json'
    stateFile: '<ABSOLUTE_PROJECT_DATA>/coordination.sqlite'
    memoryMode: character  # off / assistant / character
    memoryAgentId: qq-character  # 保留既有稳定 ID；更改会切换人格化投影作用域
    l3Tokens: 1200
- id: character-memory-core
  config:
    database: '<ABSOLUTE_PROJECT_DATA>/memory.sqlite'
    autoCapture: true
    consolidation: true
    idleMs: 600000        # 安静多久后整理
    batchSize: 20         # 攒够多少条就整理
    consolidateIntervalMs: 21600000
    extractTimeoutMs: 90000
```

普通 Host 示例用 `agentId`，Character Provider 用 `memoryAgentId`，均返回契约中的 `agentId`。`autoCapture: false` 停止自动 L1、提取和巩固；工具与读取仍可用。`consolidation: false` 只停跨事件巩固。模式/权限是 Host 配置，修改后应按正常插件生命周期重载；不要让模型直接改授权字段。

## Schema 3 与迁移、回滚

保留原表，新增 `experiences`、`memory_evidence`、`memory_lanes`、`core_projections`、`consolidation_runs`、`memory_checkpoints`。旧 L2、修订、来源、FTS 和遗忘记录原位保留；旧持久队列仅在处理真实存量证据时补充 L1，不给历史 L2编造来源。迁移事务失败回滚。

首次用 test.8 打开数据库会迁移。**不能只把插件退回 test.7：旧版本拒绝 Schema 3。** 推荐先用副本验证：

```sh
node scripts/migrate-memory.mjs /backup/memory-v2.sqlite /staging/memory-v3.sqlite
```

此脚本以只读连接打开来源，用 SQLite backup API 生成一致副本，仅迁移新目标，拒绝覆盖，校验完整性和记忆条数。Windows 同样使用两个绝对路径。脚本不修改 Profile 或激活生产。

未来获准上线时：等待空闲、停止写入、保存原数据库及一致性备份/原 Profile 和固定包版本；在新目标完成迁移和隔离回归后单活切换。回滚时停止新版，恢复旧包/配置和**迁移前数据库副本**；不能把旧版直接指向 Schema 3。切换后新产生的数据不会自动合并回旧库，需要另行审计；禁止以删除版本标记方式伪装降级。

原 test.8 的发布记录已确认生产迁移为 Schema 3；回滚验证仍是隔离副本，不是生产降级。本次审计修复未访问生产库，也未部署；不新增 Schema 版本，模式/冲突取舍使用现有来源 JSON，短期话题不持久化。旧数据不会被自动删除或重新分类。后续发布必须使用新包版本，不能覆盖同名 test.8 产物；回退原 test.8 会重新引入已修复问题。

## 明确限制

L2 语义检索见 [SEMANTIC-RECALL](SEMANTIC-RECALL.md)（Character 构建默认开启，模型未准备时退回 FTS5）。未实现 L1 全历史语义检索、全量历史回扫、独立 UI、新 Worker、主动聊天或 Skills 生成。跨事件窗口目前是最近 40 条有效经历，不保证跨多年全库聚类；原有 L2 的中文 FTS5 召回仍保留。没有全局多进程写入/后台调度租约，同一数据库应只由一个 Host Core 实例管理。模型质量、长时间压力及真实 QQ 新模式验收不由单元测试代替。
