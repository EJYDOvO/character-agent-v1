# Worker V2：原生 Preset 权限

当前角色会话由 Character 作为唯一面向用户的 Root，基于 Creator 装配工具、Skills、原生委派和模型偏好。Worker 使用 DSH 原生 `subagent` / `spawn`、独立 Preset 和独立 Session。默认目标为 `worker-general`，配合可信 `allowedAgentPresets` 白名单和 `maxDepth:1`。Fork/workflow 是 Creator 的其他通道，不具有相同隔离语义。当前宿主见 [STATUS](STATUS.md)。自 0.2.2 起在 spawn 时解析目标 Preset，缺失目标时拒绝创建子 Agent。

## 执行与选模目标

以下是 RC.4 适配与复杂任务的目标，现有默认权限见下节。主角色可直接完成任务，也可委派分析和执行。原生 Agent 保留独立入口，Character 负责核验结果和对用户交付。

- 通过原生 Preset 提供可编辑模板。General 做通用分析，Explore 按授权只读文件与代码，Librarian 检索资料，Oracle 分析指定材料，Metis 澄清风险，Planner 拟定计划，Momus 与可选 Review 评审。Executor 目前是文件版：在指定文件夹里生成文件，不能执行命令。分析结果和计划不授予执行权。
- 每个 Worker 可配置默认模型、推理强度、是否允许主角色动态选模、工具、Skills、MCP、文件与网络范围、终端、继续委派、深度、并发和任务预算。优先使用原生能力，管理页标出实际生效值。无法执行的限制应明确拒绝相应操作。
- 保留[原生子 Agent 模型切换](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.3.0-rc.4/packages/subagent/subagent/README.zh.md)。验证启动选模、运行中切换、冷恢复、父子通信、并发与取消。切换模型不得改变身份或工具权限，也不应改写其他 Worker 和用户的默认模型。
- 委派时限制工具与数据范围。子 Agent 不接收主角色的一次性授权、私有记忆句柄或账号凭据。额外授权需求交回主角色走原生审批。桌面操作授权可能覆盖子 Agent，须单独验证其应用、账号和操作范围。

升级时先核对 Creator 的插件结构与实际可用工具。`worker-scope.mjs` 已改用 RC.4 的 `getAll`。后续升级继续按[工具注册表接口](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.3.0-rc.4/packages/core/tools/README.zh.md)复核 `getAll`、`restrict`、`guard` 和 Native/PTC 两条调用路径。测试晚加载 MCP、工具撤销、未授权写入和跨账号发送。保留插件 ID 仅是构建检查，还需实际调用验证。

## 工具范围（test.23）

实机发现 Worker 继承了 Host 全局工具（全套 Browser MCP 含 `browser_run_code_unsafe`、`long_task_*`、`qqbot_send_file`、`working_directory` 等），委派审批固定为 `never`，曾在只读任务中经浏览器快照写入工作区文件。内置 Worker Preset 现在除 Persona 外装配 `dsh-character-memory-tools/worker-scope.mjs`：

- 在 Worker Preset 自己的组合内调用原生 `ctx.tools.restrict({deny})`，屏蔽除只读搜索名单（`advanced_search`、`multi_search`、`platform_search`、`domain_search`、`video_search`、`research`、`cache_search`、`weather`）外的全部 Host 全局工具；schema、查找和执行同时生效，不只是隐藏列表。
- 全局工具变化（MCP、晚加载插件）时按原生 `tools/change` 重新计算；在此之前，原生 `ctx.tools.guard()` 拒绝执行任何未列入名单的全局工具。
- Worker Preset 自己装配的工具（例如 Owner 通过 Preset Manager 添加的插件）不受影响；Root、其他 Preset 和原生全局权限不变。可在该行 `config.allow` 填写名单，`[]` 表示连搜索也不继承。
- Worker 不获得文件、终端、浏览器或写入能力，网络只保留上述只读搜索。需要代码或文档时由 Root 读取并随任务下发材料（见 Root 策略）；是否给某个 Worker 装配只读文件工具是单独的授权决定。

真实 Host 验证：十个 Worker Preset 在冷恢复与整机重启后，Spawn 前后注册的全局工具都不可见，模型提交的调用不执行；只读搜索与 Preset 自带工具保持可用。

RC.4 起（test.43）另有两点：

- 注册到单个 Agent 自身作用域的工具不受 `restrict` 约束，桌面操作 `cua_run_code` 即以此方式加到每个 Agent。Worker Preset 因此用 `ctx.tools.setRoot()` 选择自己的工具根，只提供 Preset 自带工具和名单内全局工具。后台任务与 Contact/Guest Preset 用原生 `dsh-tool-registry-native` 的 `allow` 达到同样效果。Owner 角色和 Creator 保留桌面操作。
- 屏蔽名单取自宿主交给 Preset 根的注册源，不依赖全局根当前是 Native、PTC 还是不可用。运行中切换根或之后才注册的全局工具，同样不会列给 Worker，也不会执行。workers 门禁包含 PTC 切换与切回。

已有 Worker 可由宿主通过原生 `ctx.subagents.selectModel` 切换模型，隔离验证中 Preset、工具和主角色模型不变，宿主重启后保留。该接口只检查模型能否解析，不应用 `allowedModels`，今后向主角色或 QQ 开放时须自行校验名单。

### test.17 的权限变化（历史）

当时内置 Worker 只装配 Persona，**不再装配 worker-boundary，不使用 Character 的 restrict/guard 或额外工具名单**；test.23 起由上面的工具范围替代。工具、Skills、审批和 Scope 以原生 Preset 实际装配为准。用户可以通过独立 Preset Manager 修改 Worker 的 Profile Override，添加已安装的 Plugins 和分配 Skills；不修改 Core 源定义。添加 Skill 不会自动授予终端、文件或网络工具；需要读取 Skill 时显式装配原生 `dsh-tool-skill` 等所需能力。

独立 Spawn 不复制 Root 的 Preset 工具、历史、Persona、QQ Identity 或 Memory capability。Host 全局工具除只读搜索外由工具范围屏蔽；即使某个工具可见，也不等于 QQ/Memory/Long Tasks 授权，这些服务仍验证可信身份。不要把 Root capability、凭据或身份字段传给 Worker，也不要把 Worker 结果当成审批或授权。

Root 的白名单/一级深度不变。Worker 默认没有委派插件；即使为它装配原生 subagent，仍应配置 `maxDepth:1`，由原生 Host 拒绝第二级委派。本项目没有新增管理器、Spawn Provider 或第二套 Worker 权限系统；工具范围只使用原生 restrict/guard。可信 Host 插件可运行进程代码，原生 Scope 校验不是恶意插件沙箱。

## 角色与结果

| Preset | 用途 |
|---|---|
| worker-general | 默认通用分析 |
| worker-explore | 代码、索引与调用关系 |
| worker-librarian | 资料、版本、来源与许可证 |
| worker-oracle | 复杂故障与架构取舍 |
| worker-metis | 需求、约束与风险澄清 |
| worker-momus | 计划、回滚与验收评审 |
| worker-planner | 复杂任务的计划草案；不接管 Root 调度 |
| worker-review | 可选兼容审阅角色 |
| worker-executor | 只在交给它的文件里完成一件事；由 `work_delegate` 启动，不在原生 `subagent` 名单里，见 [character-work](../packages/character-work/README.md#交给执行者) |

前七项由 Core 构建声明。`private/build-config.json` 的 `specialistWorkers:["worker-review"]` 按需增加 review，不需要 Extras。Persona 允许使用真实装配的能力补充证据，缺材料或能力时报告 blocked/needs_input，不假装已搜索或执行。

结果契约 WorkerResult V1：`worker/status/summary/findings[{claim,evidence[{reference,quote}]}]/uncertainties/proposals`。这是提示与 Root 核验契约，不是运行时强制 JSON Schema。最终用户回复与决策由 Root 负责。

Root 策略（test.23）：内置 Worker 没有文件工具，Root 先读取所需材料并随任务附上摘录与来源。`subagent` 返回子 Agent ID，不是 job ID；结果由原生 settlement 自动送达，不用 `job_output`/`list_agents` 轮询。Worker 返回 blocked/needs_input 时，Root 向用户说明缺什么和可选下一步，不把未核验推测当作结论，也不复述内部工具名、ID 或重试过程。真实 Host 探针验证每个 WorkerResult 以 `subagent-settled` 消息回到 Root。

## 社区真实 ID

可信构建配置可显式声明已安装、已审查的第三方 Preset：

```json
{"communityWorkerPresets":["third-party-worker",{"id":"root-planner-worker","alias":"external-planner"}]}
```

原生白名单、`agent_preset`、持久目标和冷恢复均使用真实 `id`；alias 仅用于展示，不能作为调用目标。拒绝重复、别名冲突、内置 ID、Character 自引用和已知高权限 Root（含 cordis/creator/root/long-task）。ID 不能是路径、含空白或不可见字符；声明只接受 id/alias。名字不证明权限安全，必须审查实际工具、Scope、身份和依赖。不会自动安装插件或给第三方授予权限。

目标未安装、装配失败或冷恢复时已卸载，都安全拒绝，不回退 Creator。恢复原真实 ID 后才可继续原有子 Session。更名时需要保留旧 ID 供历史 Session 恢复，不能靠展示别名迁移目标。

## 升级与回滚

`prepare-deploy.cjs` / `prepare-host-upgrade.cjs` 仅在候选 Profile 清除精确的旧 `dsh-character-memory-tools/worker.mjs` 行（含 Group、自定义 Preset 和 Manager 合并 base）。只刷新与旧发行模板完全相同的内置 Worker Persona，保留用户改动、其他工具、排序、Skills 分配、版本和历史。状态暂存后若再变化，切换会拒绝，需重新准备候选。

旧模块地址保留为无操作兼容入口，避免历史 Override/Session 缺模块而失败。新 Core 不引用它，兼容入口不限制或授予权限。构建清单 `workerPolicyVersion:4`（test.23 增加工具范围；Preset Manager 的三方合并会把新内置行加入已有 Override）。回滚需要恢复匹配的旧 Core/Tools、Profile 与 Manager base；不回滚 Memory/Session 数据。回滚到 test.16 会恢复当时的强制无工具策略。

## 验证

### rc.3 销毁与热重载适配

Character 的 Spawn 声明使用现有 Tools 包内的 `subagent.mjs` 转调原生 `dsh-tool-subagent`，保留原生 Config、注入、模型选择、Provider、白名单、深度与工具授权。仅在原生组件重扫 Agent 注册表时，跳过 `fiber.assertActive()` 明确抛出 `INACTIVE_EFFECT` 的已关闭 Context；不修改注册表，不吞掉其他初始化错误，不新增运行时或权限服务。官方 Creator 和 Fork 声明不改。下一次安装须从本次源码重建匹配的 Core 与 Tools 包，不复用缺少新模块的旧产物。该适配是为 0.2.1-rc.3 加的：在 0.2.2-rc.1 隔离宿主上用原生 `dsh-tool-subagent`（`run-lifecycle.ps1 --native-subagent`，两个进程各 3 轮“关闭中 Context + Spawn 重载”）同样通过，原生实现已不再在此处抛出 `INACTIVE_EFFECT`。适配在 0.2.2 上不再必要但行为中性，本轮保留，移除另行处理。

rc.3 的原生销毁先关闭 Context、后移除注册表项。普通工具变更通常有缓存保护；在该窗口热重载 standing Spawn 后，缓存重建会重新向已关闭 Context 注入工具。真实 Host 对照在首轮复现相同调用点的异常，适配后隔离压力验证 30 轮通过。原首次失败缺少阶段信息，无法证明当时发生了完全相同的热重载顺序。

`scripts/run-lifecycle.ps1` 默认在两次 Host 启动中分别验证三轮上述竞态，同时检查活跃及新建 Agent 仍可获取原生 Spawn。`--native-subagent` 仅供隔离诊断：改用官方未适配模块，在 rc.3 上预期失败，用于未来宿主升级后复核并决定是否移除适配。它不是正常发布门禁的跳过开关。还须运行下面的 Worker Spawn/冷恢复与安全回归。

- `npm test`、`npm run test:audit`：角色/名单、兼容入口、候选配置迁移、完整 Manager 状态、并发修改拒绝和切换失败回滚。
- `scripts/check-interaction-build.cjs`：合成构建保留 Creator/Extras、真实 ID、无旧 Boundary 声明，每个内置 Worker 都装配工具范围。
- `scripts/run-inspector.ps1 --workers`：十个原生 Preset 实际工具调用、未装配的 Root 工具缺席、QQ/Memory/任务授权拒绝、白名单、原生深度、父子通信、冷恢复与第二次 Host 启动。
- 设置 `DSH_PRESET_MANAGER_PROJECT` 指向独立管理器仓库，再执行 `scripts/run-inspector.ps1 --workers --manager`：Manager 经 Owner API 修改真正的 Character Worker 插件/Skills，并验证 Spawn 与重启。
- Core-only/Core+Extras 另验证 Creator、Memory/Compaction、Schedule/Outbox 和 Inspector。模型和 QQ Sender 为合成替身，不证明真实模型质量、审批收件或手机送达。

当前部署与未验收事项见 [STATUS](STATUS.md)。职责划分参考 [dsh-plugin-cluster-preset](https://github.com/hu568/dsh-plugin-cluster-preset)，未复制其旧 toolFilter、委派 persona 或 Agent Loop；来源见 [第三方说明](../THIRD_PARTY_NOTICES.md)。

Iteration 08 不修改 Spawn 适配或 Worker 授权。追加验证活跃 Agent 不被过滤、非 INACTIVE_EFFECT 和未初始化 Context 错误透传、Registry 替换不引入全局所有权；原生 Host 再跑销毁/HMR、十种 Preset/工具/白名单/一级深度/父子通信及完整重启。Context 已关闭但尚在注册表时，Manager 也拒绝新的普通输入，并将已证明未交接的输入保留为可重投；这不授予历史 Session 执行能力。真实模型质量与手机主代审批仍未验收。
