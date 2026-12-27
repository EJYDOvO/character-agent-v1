# QQTK 开发入口

项目需求、验收与排期统一看 [进度与路线图](../docs/STATUS.md)。QQTK 查 [版本清单](versions.json)、[通用接入](docs/GENERIC-INTEGRATION.md)、[维护说明](maintenance/README.md) 和 [恢复限制](docs/RESTORE.md)。

- 保留普通 Agent 独立接入 QQ 官方机器人的能力。Agent I/O 管理收发，Conversation Manager 唯一写入当前路由。按账号复核授权，持久化失败保留旧路由，未知投递不盲重发。
- 当前以 0.4.0-rc.1 为宿主基线，继续使用现行网关。本目录须能脱离 Character 单独安装和测试，不引用上级目录的运行代码。官方 IM 为观察项，满足[触发条件](../docs/STATUS.md#官方-im-触发条件)后，按[迁移检查](docs/GENERIC-INTEGRATION.md#官方-im-迁移检查)先验证普通 Agent，再接角色。禁止同一账号双开。评论、文章和软件操作独立接入。
- 开始宿主适配、发布或升级实例前，先按 Character 的[更新检查](../docs/INTEGRATION.md#dsh-更新检查)核对官方版本，`versions.json` 与 Character 的宿主固定值一起更新。
- macOS 多角色服务与前台共用 portable start。检查同一 Home 的锁、旧进程退出、目标就绪、会话续接及中断恢复。普通备份不支持含角色链接的多角色 Home。
- 源码回归用 `npm test`、`npm run test:audit`、`npm run test:patch`。补丁变更核对上游固定版本和生成结果。宿主验证使用独立 Home。
- 接口或版本变化更新本目录专题及清单。涉及项目进度时在 PR 写明验证提交和结果，并更新 STATUS。区分模拟网关、API 回执和手机收件。
- 按 [公开提交边界](docs/REPOSITORY.md) 脱敏，账号、凭据、聊天和备份不入库。生产及收费操作按授权范围执行。
