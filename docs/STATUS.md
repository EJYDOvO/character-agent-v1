# DSH Character 与 QQTK 开发进度和路线图

**2026-12-18 · 当前阶段为迭代 09，部分验收。** 01–08 已合并，Windows CI 修复、Alpha.2 双平台原生验证、macOS 进程管理整合均已完成。下一步建议先验证多角色数据能否完整恢复，再安排真实常驻和手机验收。未核实生产运行版本。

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
| 09 真实验收 | Mac 单 Owner 前台已有样本，模拟网关已验证切回续接 | 按下方三步补证 |
| 10 平台扩展 | 普通 Agent 可独立接 QQ 官方机器人，已有模拟第二适配器 | QQ 个人号、第二真实平台和平台独立安装尚未交付 |

## 09 验收顺序

先核对两仓包、补丁、锁文件和提交。单元、安全、SDK 与宿主验证分别记录失败、跳过和未运行项。部署另行授权，停机前确认空闲，停机后一致备份，切换时保持单活。

1. **先验证数据恢复。** 在隔离副本演练多角色 Home 备份、恢复和版本回退。核对角色注册表与链接、账号授权、会话、记忆、向量索引、旧 Schedule 和通知账本。加入新消息后再回退，记录可恢复时点及新增数据保留情况。切换中断恢复只验证当前角色回退，无法证明整套数据能够回滚。
2. **再验证常驻。** Mac 验证登录启动、异常重启和 QQ 重连。Windows 用实际 watchdog 中断切换。检查单一 Gateway、旧进程退出、锁释放、失败后恢复 A、切回原会话且 B 看不到 A 的记忆与提醒。
3. **最后核对真实交互。** 在授权环境逐项核对 01–08。Owner、Contact、Guest 分别检查公开人设和私人关系。记录手机收件、真实工具结果及 Desktop 与 Inspector 行为。每条记录注明版本、设备、场景、预期、结果和未测项。

## 专项进度与后续范围

09 优先。后续沿用 P2 Worker、P3 记忆与长任务质量的建议顺序。评测先核对原生权限、委派深度与父子通信，再比较同模型的真实任务表现、结构化输出稳定性和受限检索或执行工具组合，不扩大默认授权。

| 专项 | 已交付范围 | 后续建议，未排期 |
|---|---|---|
| [角色管理](MANAGEMENT.md) | 角色卡 V3 第一期、导入导出、运行时编辑、公开版确认。多角色默认关闭，新建 Mac Home 可显式启用 | 设定集关键词触发、冲突、上下文预算及公开范围 |
| [Worker](WORKERS.md) | 原生委派、权限边界与冷恢复 | 用[评测框架](../evaluation/worker-v1/README.md)做同模型对照，记录任务成功、越权、延迟与成本。细粒度授权单独设计 |
| [分层记忆](MEMORY-LAYERS.md) | 来源、修订、遗忘及 [D1 的 L2 语义排序](SEMANTIC-RECALL.md)，异常回退 FTS5 | [长期质量](../evaluation/memory-v1/README.md)、误记漏记、大库冷重建。旧 Task Memory 正式导入和 L1 全历史语义检索尚未交付 |
| 长任务与提醒 | C0 分开报告执行、目标验证和投递，C1 统一任务记录，C2 Lite 汇报活动 | 对取消、重启和未知投递做端到端验证，独立核验业务目标 |
| [管理界面](MEMORY-INSPECTOR.md) | 原生设置页、记忆治理、可选会话轮换 | 离线 Agent 管理与真实轮换后历史提醒的验收 |
| 平台与权限 | QQ 官方 Bot 接入与 Character 可分开安装 | 10 先确定个人号协议与统一适配仓库归属，再验证按平台单独装配和真实账号收发。跨平台账号关联、群聊、完整审批路由及主动社交分别决策 |

## 主线与验收证据

| 项目 | 主线与构建基线 | 证据 |
|---|---|---|
| Character | 7fa898a，Character test.42、Interaction test.12、Character Manager test.4、Semantic Recall test.1、Long Tasks test.7 | [#31](https://github.com/EJYDOvO/character-agent-v1/pull/31) · [主线 CI](https://github.com/EJYDOvO/character-agent-v1/actions/runs/50086540980) |
| QQTK | d70d386，Agent I/O test.9、Conversation Manager test.7、Identity & Access test.3 | [#22](https://github.com/EJYDOvO/harness-qq-toolkit-public/pull/22) · [主线 CI](https://github.com/EJYDOvO/harness-qq-toolkit-public/actions/runs/50086380252) |
| 宿主 | DSH 0.2.3-alpha.2，宿主 Node 24.22.3 | [固定版本与签名](evidence/native-host-pin.json) · [接入与复测](INTEGRATION.md) |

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

- 普通部署不自动启用轮换或长期任务。旧 Schedule 绑定原 Session，不迁移提醒目标。后台主代审批、统一跨平台审批与通知路由、任务授权及项目管理仍需独立设计。主动闲聊不在现行范围。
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
