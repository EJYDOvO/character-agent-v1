# Character 开发入口

先读 [双仓进度与路线图](docs/STATUS.md)，按任务查 [运行架构](docs/ARCHITECTURE.md)、[现行决策](docs/ARCHITECTURE.md#当前实现决策) 或 [接入与复测](docs/INTEGRATION.md)。具体版本查 package.json、各包清单和 [QQTK 版本](https://github.com/EJYDOvO/harness-qq-toolkit-public/blob/main/versions.json)。

- [开发优先级](docs/STATUS.md#开发优先级)统一排期。当前双仓以 RC.5 为宿主基线，下一阶段按[目标架构](docs/ARCHITECTURE.md#目标架构)整合为单仓多包，再推进角色与任务。官方 IM 为观察项，满足[触发条件](docs/STATUS.md#官方-im-触发条件)再启动。宿主升级、网关替换和合仓分别验收。
- 开始宿主适配、发布或升级实例前，先按[更新检查](docs/INTEGRATION.md#dsh-更新检查)核对官方版本。只跟进桌面稳定版，发现新版先报告差异，不自动下载或升级。
- 现行 Character 负责角色、人设、身份授权、记忆、交互、Worker、任务和管理界面。QQTK 负责网关、消息进出与当前会话路由。保留 DSH 原生入口和 Creator 能力，优先复用宿主及成熟组件，新增实现说明现有缺口。
- 即时消息、非实时内容和软件操作分别接入。区分角色自己的账号与受托账号，按目标与动作复核授权。Worker 切换模型不扩大权限。首版社交至 S2，外发草稿须确认。
- 角色切换保留账号授权边界，隔离角色的记忆、会话与提醒。记忆改动保留来源、权限复核、修订和遗忘约束。
- 源码回归用 `npm test` 和 `npm run test:audit`。宿主相关改动按接入说明在隔离 Home 验证。五项原生门禁与 macOS 切换验证顺序运行。
- 需求、进度或验收变化只更新 STATUS 相关行。注明两仓提交、环境、验证范围与未测项。接口变化更新对应专题。旧规划用于追溯。
- 区分合并、隔离验证、真机验收和生产部署。真实凭据、私有角色、消息与登录入口留在仓库外。生产及收费操作按授权范围执行。
