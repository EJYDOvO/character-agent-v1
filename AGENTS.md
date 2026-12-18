# Character 开发入口

先读 [双仓进度与路线图](docs/STATUS.md)，按任务查 [运行架构](docs/ARCHITECTURE.md)、[现行决策](docs/ARCHITECTURE.md#当前实现决策) 或 [接入与复测](docs/INTEGRATION.md)。具体版本查 package.json、各包清单和 [QQTK 版本](https://github.com/EJYDOvO/harness-qq-toolkit-public/blob/main/versions.json)。

- Character 负责角色、人设、身份授权、记忆、交互、Worker、任务和管理界面。QQTK 负责网关、消息进出与当前会话路由。复用宿主原生会话、审批和调度。
- 角色切换保留账号授权边界，隔离角色的记忆、会话与提醒。记忆改动保留来源、权限复核、修订和遗忘约束。
- 源码回归用 `npm test` 和 `npm run test:audit`。宿主相关改动按接入说明在隔离 Home 验证。五项原生门禁与 macOS 切换验证顺序运行。
- 需求、进度或验收变化只更新 STATUS 相关行。注明两仓提交、环境、验证范围与未测项。接口变化更新对应专题。旧规划用于追溯。
- 区分合并、隔离验证、真机验收和生产部署。真实凭据、私有角色、消息与登录入口留在仓库外。生产及收费操作按授权范围执行。
