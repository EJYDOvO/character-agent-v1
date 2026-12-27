# DSH Character Agent

基于官方 Creator 构建的完整主 Agent，提供可信身份、分层长期记忆、QQ 组合适配及原生独立 Worker。QQ 接入与通用 I/O/Conversation Manager 位于 [qqtk/](qqtk/README.md)，可脱离 Character 单独安装。本仓库不分发 DSH 本体、真实 Persona、凭据或用户数据。

当前源码：Character **0.1.0-test.43**，Interaction **0.1.0-test.13**；目标宿主 **DSH 0.4.0-rc.1 / Node 24.22.3**（使用原生 Schedule API）。进度与待验收范围见 [STATUS](docs/STATUS.md)，生产版本以实际实例为准。

## 内容

| 目录 | 用途 |
|---|---|
| packages/character-definition | Character Card V3/V2/V1 角色卡读取、校验与 Persona 渲染；Creator 构建派生 |
| packages/character-console | Owner 的角色管理页（`/character/`），以及只读的运行状态与用量汇总 |
| packages/character-work | Owner 批准一次后可写的文件夹；把只涉及指定文件的事交给执行者 |
| packages/character-attention | 记录以后值得主动关心的事，到时按频率和休息时段主动联系 Owner |
| packages/character-media | 听懂语音、用语音回答，读 PDF、录音、视频和视频链接，经批准截图 |
| packages/character-manager / memory-semantic | 可选多角色管理与 L2 语义召回 |
| packages/character-identity | Owner、可信 Session、Memory 授权与通知 Outbox |
| packages/character-memory-core / character-memory-tools | SQLite/FTS5/CAS、L1–L3、通用记忆工具 |
| packages/character-qq-adapter | 复用唯一 QQ Gateway 的 Character 组合适配 |
| packages/interaction-policy | 可关闭的 Agent 层表达、插话、气泡与等待提示 |
| packages/long-tasks / memory-inspector | 可选原生定时任务及内嵌 Web/Desktop 管理页 |
| bundles/character-core / character-extras | 核心装配及默认停用的可选长期任务 |
| qqtk | QQTK：QQ 网关补丁、Agent I/O、Conversation Manager、Identity & Access、Remote Ops。有独立的锁文件、测试和版本清单 |
| examples / characters | 无真实身份的配置、Provider 和角色示例 |
| scripts / tests | 构建、迁移与必要权限/生命周期回归 |

生成的 Core YAML、tarball 和私有构建配置都忽略，不提交 Git。Extras 不复制第三方 Bundle，不创建第二个 Gateway。

## 干净设备开始

1. 从官方渠道安装 DSH 桌面版 0.4.0-rc.1 和 Node 24.22.3，再克隆本仓库。
2. 在仓库根目录运行下面的命令，按提示回答。安装目录放在仓库之外：

   ```sh
   node scripts/dsh-character.cjs setup --home <安装目录>
   ```

3. 按提示把密钥填进 `<安装目录>/.env`，再运行一次同样的命令，就会启动。

角色会写进安装结果。没有角色卡时，`setup` 先复制一份模板给你填写。同一条命令可以重复运行，已有的配置和数据不会被覆盖。

| 命令 | 用途 |
|---|---|
| `doctor` | 检查环境和安装，逐项说明原因和下一步。只读，不显示密钥内容 |
| `start` / `stop` / `status` | 启动、停止、查看状态。macOS 在后台运行并在登录时自动启动，Windows 在前台运行 |

这些命令都用 `--home <安装目录>` 指定实例。全部选项见 `node scripts/dsh-character.cjs help`。数据迁移、备份、多角色和手动步骤见 [安装、迁移与恢复](docs/INTEGRATION.md)。

开发时用 `npm run setup` 安装根目录与 `qqtk/` 的锁定依赖。构建不依赖已有 desktop Profile，官方 Creator 从选定的发行包只读获取。

`npm run test:quick` 只跑受当前改动影响的测试，`npm run test:all` 运行全部源码回归，都不连接真实 QQ。何时用哪一层见[测试分层](docs/INTEGRATION.md#测试分层)。`npm test`、`npm run test:audit` 只测 Character，`npm run test:qqtk` 只测 QQTK，`npm run test:joint` 联合审计两者，`npm run test:qqtk-export` 把已提交的 `qqtk/` 单独导出后安装并测试。原生宿主测试另需 DSH；不能把 Node 测试或 QQ API accepted 当作手机验收。

## 使用与边界

- [架构与可信契约](docs/ARCHITECTURE.md)、[开发入口](AGENTS.md)、[进度与路线图](docs/STATUS.md)、[v0.8 历史设计](docs/architecture-planning/README.md)、[跨项目复用](docs/REUSE.md)。
- [记忆](docs/MEMORY-LAYERS.md)、[Inspector](docs/MEMORY-INSPECTOR.md)、[Interaction](docs/INTERACTION-POLICY.md)、[Worker](docs/WORKERS.md)、[Long Tasks](packages/long-tasks/README.md)。
- [管理](docs/MANAGEMENT.md)、[来源与许可](docs/PROVENANCE.md)、[第三方声明](THIRD_PARTY_NOTICES.md)。

默认单 Owner QQ 私聊；人格化默认 Off。记忆与 Worker 结果不能修改 Persona、ACL 或审批。第三方 Preset 必须先审查安装，再加入真实 ID 白名单。Self Model 长期质量、真实模型任务表现、手机投递和跨系统数据迁移仍需专门验收。

修改操作方式时同步维护对应文档。临时报告、日志、测试库和性能输出仅保留本地；公开库保留可复现的安全与功能回归。

可选角色模式（`roles.enabled`，默认关闭）：白名单准入的其他私聊默认为 guest，Owner 用 `/role` 授予 contact；两者使用独立的 `character-contact`/`character-guest` Preset，只有公开 Persona 与基础聊天，无 Memory、Worker、Schedule 或工具。Owner 保持原有能力，旧 `qq-character` Session 兼容。见 [Identity & Access](docs/IDENTITY-ACCESS.md)；未部署，未经真实 QQ/手机验收。
