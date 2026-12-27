# 安装、迁移与恢复

新安装用统一入口，步骤见 [README](../README.md#干净设备开始)。私有配置、离线数据备份与回滚的细节在 [安装与恢复](../qqtk/docs/RESTORE.md)。验收状态见 [进度与路线图](STATUS.md)。

## 统一入口

`scripts/dsh-character.cjs` 只决定顺序并解释结果，实际工作仍由 `portable.cjs`、`verify-host.cjs` 和 `macos-service.cjs` 完成。

- **配置**：默认写到 `<安装目录>-config/portable.config.json`。需要多角色、roles、语义检索路径等选项时，先按 `examples/portable.config.example.json` 写好文件，再用 `--config` 指定。已有配置文件时不再询问。
- **非交互安装**：用 `--character-id`、`--card`、`--model-url` 等选项给出全部答案。缺少的会一次列出。
- **诊断**：`doctor --json` 输出 `{id, status, message, fix}` 数组，`status` 为 `ok`、`warn` 或 `fail`。有 `fail` 时退出码为 1。不带 `--home` 时只检查环境和宿主。
- **中断**：`prepare` 出错时，`setup` 会清空它刚生成的内容，修正后可直接重试。进程被强杀留下的半成品会被识别并拒绝使用。
- **角色管理页**：用登录链接打开 DSH 网页后，访问同一地址下的 `/character/`，可看状态、任务、记忆和用量，并切换角色。新配置默认打开只读的记忆查看（`inspector`）；已有配置不会改动。
- **技能**：角色只看得到 `skillsDirectory` 里的技能，加上 DSH 自带的办公文档；共享目录 `~/.agents/skills`、项目目录和面向 DSH 开发的技能不会出现。`setup` 在配置文件旁建一个空的 `skills` 文件夹，放入或链接技能文件夹即可，删掉就不再出现，不用重新安装。不写 `skillsDirectory` 就没有自选技能。
- **办公文档**：角色加载 Office 技能后得到 `document_render`、`document_convert`、`document_recalculate`，并使用 DSH 自带的 Python。第一次使用时 DSH 把它复制到 `<安装目录>/dsh-runtimes`，约 310 MB。
- **语音和材料**：语音转写的模型由 Owner 在 DSH 网页里下载，录音和视频另需 `ffmpeg`、`yt-dlp`，见[听、说、读、看](../packages/character-media/README.md)。语音回复默认用 macOS 自带的声音，可用 `voice` 改频率、换声音或接本机语音服务。
- **电脑操作**：默认关闭，因为它给每个 Agent 固定增加约 5,000 token 的说明。需要时设 `"computerUse": {"enabled": true}` 后重新安装。
- **图片能力**：`setup` 先按 DSH 自带的模型目录填写 `model.input`，标为未实测。填好密钥后运行 `dsh-character.cjs model --home <目录>` 查看服务提供的信息；加 `--test-image` 会发一张小图实测，产生一次很小的费用；加 `--save` 写入配置和已停止的安装目录。启动时从不检测。
- **后台服务**：同一个 `--label` 只能属于一个安装目录。一台 Mac 上装多个实例时用不同的 `--label`。

macOS 上用真实签名宿主验证整条流程（QQ 关闭，模型地址不可达，`launchctl` 用替身，不注册登录项）：

```sh
DSH_CHARACTER_HOST_ROOT=<DeepSeek Harness.app> node scripts/run-setup.mjs
```

## 手动步骤

统一入口依次执行的就是这些命令：

```sh
npm run setup
node scripts/portable.cjs prepare --config <PRIVATE_JSON> --home <NEW_EMPTY_HOME>
node scripts/portable.cjs install --home <NEW_HOME>
node scripts/portable.cjs verify --home <NEW_HOME>
```

QQTK 默认使用仓内 `qqtk/`。`--qqtk <ABSOLUTE_PATH>` 或 `DSH_QQTK_PROJECT` 可指定其他副本，供合仓前的实例继续使用。

私有配置基于 examples/portable.config.example.json。DSH 0.4.0-rc.1、Node 24.22.3；构建只读官方 Creator，不复制发行文件进入 Git。Persona 路径、Preset、Home、数据目录、模型、唯一 Owner 与凭据变量显式配置。input:[text,image] 只在实际模型支持图片时声明，用 `dsh-character.cjs model` 核对。

开启 roles 时 prepare 另外装配 QQTK `dsh-identity-access`、写入私有 `identity-owner.json`，并生成 `character`/`character-contact`/`character-guest`（可选 `qq-character` Owner 别名）。已有单 Owner 实例迁移前先停机一致备份；旧 Session、提醒绑定与 Memory 命名空间按 [Identity & Access](IDENTITY-ACCESS.md) 的兼容规则保留，不改 Memory Schema。

Core 必需四运行包及 QQTK I/O/Manager；Remote Ops 声明可关闭，不要求维护后端。Inspector、Interaction、Long Tasks 与 Extras 根据明确配置选择，无需安装全部可选组件；关闭后不补旧发送路径。Inspector 默认只读，Long Tasks 默认无执行工具。社区 Worker 必须自行审查安装，工具不自动授予。

源码与用户数据分开；binding、Memory、coordination、路由、原生 Sessions/Schedule/storageDomain、通知账本和角色的工作目录（`workspace`）只保存在用户 Home 及本地私有备份。旧安装的非标准绝对路径需额外离线盘点，不自动迁移生产数据。

现有 prepare-deploy/prepare-host-upgrade、deployment-plan、switch/rollback 脚本保留用于已有 Windows 布局的离线候选/回滚回归，不是干净安装入口。它们的 directory/Profile 约定必须按目标实例审阅；本轮不运行生产切换。新安装只用 portable 入口，不依赖这些旧布局工具。

更改官方 Creator、SDK 或包版本后重新构建、固定哈希、隔离测试。回滚先验证旧代码能读取当前数据，不恢复旧 Memory/通知快照覆盖新增数据。版本及实际验证状态见 [STATUS](STATUS.md)。

## macOS 原生门禁

隔离原生门禁可在 macOS 上用 Node 运行器执行，无需 PowerShell。宿主取官方签名的 `DeepSeek Harness.app`（或其 `Contents`），QQTK 默认使用仓内 `qqtk/`（或设 `DSH_QQTK_PROJECT`）：

```sh
export DSH_INSTALL_ROOT="$HOME/Applications/DeepSeek Harness.app"
node scripts/verify-host.cjs                 # 版本、哈希与 codesign/Team ID
node scripts/run-native-gates.cjs            # 五项必需门禁，结果写入 test-data/
node scripts/run-gate.cjs lifecycle          # 单项；另有 workers、roles、schedule-restart、character-manager、communication、interaction、inspector、semantic、schedule-migration、web-console
```

`scripts/host-runtime.cjs` 统一解析两种布局：Windows `<root>/DeepSeek Harness.exe` 与 `<root>/resources`；macOS `Contents/MacOS/DeepSeek Harness` 与 `Contents/Resources`。不是 app bundle 的目录按 Windows 布局处理。运行器把每个宿主放在独立进程组中，结束时按组停止（Windows 仍按 PID 树）；隔离 Home 用真实路径（macOS `/var` → `/private/var`）。新官方宿主经审核后由维护者在对应平台运行 `node scripts/verify-host.cjs --write-pin` 更新固定记录：Windows 写顶层字段，macOS 写 `platforms.darwin`，版本必须一致。`run-*.ps1` 继续用于 Windows。

候选提交的逐项结果与未测项记录在 [rc5-candidate-macos.json](evidence/rc5-candidate-macos.json)。

- **外部 MCP**：workers 门禁通过宿主自带的 MCP 管理器连接仓内的本地 stdio 服务，验证主角色能实际调用、Worker 看不到也调不到。第三方服务、HTTP 传输和 OAuth 不在内。
- **semantic**：须先备好[运行时与模型](SEMANTIC-RECALL.md)，并设置 `DSH_SEMANTIC_RUNTIME_DIR` 与 `DSH_SEMANTIC_MODEL_DIR`。
- **web-console**：用无头 Chrome 走通角色管理页，需要本机装有 Chrome，或用 `DSH_TEST_BROWSER` 指定。浏览器用隔离配置，只能访问本机。
- **schedule-migration**：仅用于仍存有 Schedule v1 的旧实例，另需旧宿主。新装实例不适用。

## macOS portable 部署与常驻服务

macOS 用 portable 流程部署（`prepare`、`install`、`verify`，`runtimeRoot` 写 `DeepSeek Harness.app` 路径），常驻由 launchd 用户代理负责：

```sh
node scripts/macos-service.cjs install --home <HOME> [--qqtk <QQTK>] [--label <id>]   # 先 verify，并要求 <HOME>/.env 存在
node scripts/macos-service.cjs status --home <HOME>
node scripts/macos-service.cjs stop|start|restart|uninstall
node scripts/macos-service.cjs unlock --home <HOME>
```

普通单角色实例的代理在 `~/Library/LaunchAgents/<label>.plist`（默认 `local.dsh-character`），登录即启动，用 Home 记录的官方宿主可执行文件（`ELECTRON_RUN_AS_NODE`）运行 QQTK `portable start`，运行期间 `caffeinate -ims` 防止空闲与接电源时的系统休眠。宿主非零退出时 launchd 30 秒节流后重启；`stop` 或注销时 SIGTERM 经 `portable start` 转给宿主，宿主退出后才释放 `portable-operation.lock`，下次可正常启动。若服务进程本身被强杀，锁会留下，服务以成功状态退出而不循环重启，直到 `unlock` 确认没有宿主仍以该 Home 为工作目录后删锁。日志在 `<HOME>/logs/service.{out,err}.log`。语义检索运行时与模型用 `packages/memory-semantic/provision.mjs` 准备，配置 `semanticRecall.runtimeDir`/`modelDir` 相对配置文件解析；走 HTTP 代理时下载需 `NODE_USE_ENV_PROXY=1`。

普通单角色服务曾在离线（QQ 关闭、模型地址不可达）Home 上验证以下行为。启动、宿主被杀后重启、`stop` 释放锁且不重启、服务进程被强杀后拒绝启动与 `unlock`、卸载。真实 QQ 与模型上线、跨系统迁移 Windows 数据均未验证。Windows 的生产部署、watchdog 与开机自启脚本不变。

### macOS 多角色实例

配套使用含 `maintenance/macos-supervisor.mjs` 的 QQTK。仅在**新建的空 Home** 上启用，在 portable 私有配置中增加 `"characterManager": {"enabled": true}`，填写用户名 `userName`，并指定 `card`、`rules.system` 和 `rules.reminder` 的文件路径。`characterId` 用 1–48 位小写字母、数字或连字符，不能为 `current`。`dataDirectory` 省略或填 `data`。启用 roles 时，公开人格使用角色管理器内的已批准版本，不指定单独的 `roles.publicPersona`。

沿用上面的 prepare、install、verify 和 macos-service 命令。启动链为 launchd → macos-service → QQTK portable start → 宿主，前台 start 也使用同一套监管逻辑。无需再安装第二个登录项。服务与宿主共享 Home 文件锁。监管器在宿主空闲后切换角色，核对新进程、角色和人格，QQ 开启时还要等网关就绪。若切换中断，重启时先恢复上一个角色。自动拉起默认每小时最多三次。用 `status --home <HOME>` 查看 watchdog 和宿主状态。入口文件 `data/maintenance/macos-login-url` 含临时登录凭据，不要分享或复制到日志。

旧 Home 继续按原配置启动，不会自动转换。多角色实例用 `data/character-current` 链接指向角色目录，普通 portable backup/restore 不支持迁移此布局。不要用旧版 QQTK 启动或还原多角色实例。

设置好上文的宿主路径后，单独运行 `node scripts/run-macos-switch.mjs` 验证角色隔离、切回后的会话续接和强制中断恢复。它与五项门禁共用测试目录索引，须顺序运行。Windows 可手动触发 Native Host gates，设 `hosted=true`，在临时运行器上校验安装包和签名后解压测试。两端均使用隔离数据和模拟消息、模型。

## 测试分层

| 层 | 什么时候 | 命令 | 本机耗时 |
|---|---|---|---|
| 1 快速 | 改动过程中 | `npm run test:quick`：相对 `origin/main` 改过的文件能影响到的测试。`npm run test:quick -- work memory` 按模块名选，`-- --list` 只列出 | 单个模块 2–5 秒 |
| 2 源码回归 | 每批完整改动之后一次，推送前 | `npm run test:all`：源码、审计、QQTK、补丁、联合审计 | 约 15 秒 |
| 3 原生门禁 | 改动碰到宿主行为时，按 `test:quick` 末尾列出的名单和命令 | 名单上的命令，见 [macOS 原生门禁](#macos-原生门禁) | 每项 6–116 秒，切换约 95 秒 |
| 4 发布验收 | 发布候选、换宿主、更新实例前 | 双平台 CI、全部原生门禁、切换与恢复、部署前检查。真机、真实模型和收费服务另行授权 | 门禁顺序运行约 8 分钟 |

- 快速层从源码读出每个测试会用到哪些文件（import、require 和写在代码里的仓库路径），不需要维护名单。改动的文件没有任何测试用到时会全部运行。它不能代替第二层。
- 需要哪些原生门禁只由 [test-select.cjs](../scripts/test-select.cjs) 决定：产品文件按其中的 `RULES`，权限、身份、存储、Schedule 和切换至少是 `CORE` 里的四项；门禁自己的脚本、场景和共用工具从源码读出。没有规则的文件会点名要求人工判断，并先列出全部门禁。新增模块或门禁时在这里补一行。
- 改名按新旧两个路径判断，删除的文件按原路径判断。`schedule-migration` 另需一个旧宿主，只在它自己的文件改动时列出。
- 门禁在同一份检出里顺序运行。要并行时，每条线用独立的代码副本、安装目录和测试 Home。
- `npm run test:stats` 逐个文件列出数量和耗时，用来找变慢的测试。新测试不要等固定时长：等一个条件，或用可控时钟。
- 以上命令给每次运行一个专用的临时目录，跑完整个删除。单独跑一个文件用 `node scripts/test-tmp.cjs tests/x.test.mjs`；直接用 `node --test` 会把测试没删的目录留在系统临时目录里。

## DSH 更新检查

开始宿主适配、发布或升级实例前执行。只跟进官方桌面稳定版，发现新版先报告差异，下载和升级另行确认。

1. 以官方桌面更新源的 `version`、`releaseDate`、`sha512` 为准，两个平台分别核对：

   ```sh
   curl -fsS -m 15 https://download.deepseek.com/dsh-desk/feeds/mac-arm64/stable-mac.yml
   curl -fsS -m 15 https://download.deepseek.com/dsh-desk/feeds/win-x64/stable.yml
   ```

   [GitHub Releases](https://github.com/deepseek-ai/deepseek-harness/releases) 和 npm 会先出现 alpha 版，只作参考。当前固定版本见 [native-host-pin.json](evidence/native-host-pin.json)。
2. 阅读发布说明和两个 tag 之间的提交，重点核对工具注册、权限与审批、会话格式、子 Agent、Schedule 和 Creator 结构。
3. 改动不涉及上述接口时，更新固定值（`native-host-pin.json` 与 `qqtk/versions.json` 一起改）并重跑门禁。接口有调整时单独立项适配。alpha 版只记录差异，不适配。
4. 依次核对安装包 SHA-512 与官方签名，与旧版并存解压，`verify-host.cjs --write-pin` 写入固定值，运行 `npm run test:all`、五项门禁、切换测试和[能力对照](#宿主能力对照)。
5. 全部通过后，停机备份实例再升级。任一项失败则实例保持原版本。

## 宿主能力对照

两个官方签名宿主可重复对照，使用隔离 Home 和本地模拟模型，不需要 QQ、账号或付费模型：

```sh
node scripts/capability-baseline.cjs --baseline <旧宿主> --candidate <新宿主> --out test-data/capability.json   # --static 只比较安装文件
```

检查包、工具服务接口、官方 Creator 结构，以及原生 Creator 的工具调用、越界写入、子 Agent 选模、切换与冷恢复。越界写入分别验证未申请、批准、拒绝和取消审批四种情况，并核对文件是否真的写入。

两个宿主都须在[已审阅清单](evidence/reviewed-hosts.json)内，发布者、Team ID 和文件哈希全部核对。新版本先用 `verify-host.cjs --write-pin` 登记。工具、服务、Skills 或接口减少默认判为退化，例外须在脚本内写明造成变化的版本。候选宿主不满足的约束一律失败，基线同样不满足也不例外。

`DSH_RESOURCES_DIR` 指向其他宿主时，校验和门禁直接报错。外部 MCP 的实际调用和桌面操作不在该脚本覆盖范围内。

## 从 0.3.0-rc.5 升到 0.4.0-rc.1

固定宿主是 0.4.0-rc.1，macOS 原生门禁全部通过，Windows 未测。同一份代码也能在 0.3.0-rc.5 上运行，但安装时只认固定版本。

- 官方 Creator 去掉了 `delegation` 分组和工作流工具，`official-creator.cjs` 两种布局都认。
- `ctx.agents.create()` 只能建空会话。换模型时带历史建会话，改用两个版本都有的 `sessionData.create()` 加 `createFromData()`。
- 官方 Creator 新增 `progress-updates`，要求模型在多步任务中先发一两句进展。角色目前沿用。
- 定时任务存储从第 2 版变成第 3 版。0.4 写过之后，0.3.0-rc.5 会拒绝启动。回退时恢复升级前的 `storages/schedule.json` 即可启动，0.4 期间的会话历史仍可读；0.4 期间新建或改过的定时任务会丢，已提醒过的一次性任务可能再提醒一次。
- 升级前先离线备份 Home（含 `storages/`）。

## RC.4 / RC.5 会话数据与回滚

RC.5 相对 RC.4 只调整 pwsh 参数与终端结果显示，会话格式不变。RC.4 沿用 JSONL 后端、Schedule v2 与现有 D1 数据路径，会话文件为 `session.v4.jsonl.zstd`。RC.4 新增多种消息来源与会话来源（如 `side`、`rewind`），Alpha.2 能否读取由 RC.4 写过的会话未验证，宿主回退按候选数据另行检查，并保留切换前快照。切换子 Agent 模型时，RC.4 先按目标模型的 `contextWindow` 检查上下文，未声明容量则拒绝切换后的回合。

## Alpha.2 会话数据与回滚（历史）

Alpha.2 沿用默认 JSONL 和现有 D1 数据路径。验证升级时使用独立 Home，保留切换前的数据快照。旧 Host 会拒绝读取含有 Alpha.2 新增的 `workspace-root/change` 事件的会话，因此宿主版本回退前须按候选数据做可读性验证。恢复切换前快照会回到快照时点。详见 [上游持久化变更](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.2.3-alpha.2/docs/persistence-changes/2026-11-13-workspace-root-change.zh.md)。

## 从 DSH 0.2.1 升级到 0.2.2-rc.1（历史）

Character 0.1.0-test.30 与 QQTK Conversation Manager 0.1.0-test.5 只使用 0.2.2 的 Schedule API（`create/edit/view/catalog`），不能运行在 0.2.1 Host 上；旧版 Character 也不能运行在 0.2.2 上。宿主、Character 与 QQTK 必须作为一组切换。

**Schedule 存储惰性升级。** 0.2.2 直接读取 v1 Schedule 存储，启动与读取不写盘；第一次修改或到期投递把存储单元升级为 v2，未被写入的行保持原形状并照常解码（v1 的 Session 绑定成为 `target:{kind:'session'}`，`inactive` 读作 `ended`）。不使用自制迁移脚本。**旧 0.2.1 Host 不能加载 v2**（Schedule 服务启动失败：`stored version 2 != expected 1`），所以一旦新宿主写过 Schedule，回滚宿主就不再是可用路径。

**升级前检查清单（另行授权的停机窗口内）：**

1. 记录当前宿主、Character、QQTK、Preset Manager 版本与包哈希；在隔离 Home 用目标宿主跑完单元、安全、原生宿主、冷恢复与 `scripts/run-schedule-migration.ps1`。
2. 切换前版本锁定（只读）：保留生产实例的旧 testedRuntime 不变。在独立 Home 装配并审核目标候选 Profile，使用 QQTK `maintenance/pin-check.mjs --phase pre-switch --runtime <目标宿主> --profile <隔离候选Profile> --instance-profile <实际Profile>`。候选必须与实例 Profile 不同且互不包含；两者不得指向同一目录。检查目标 Host、精确依赖、补丁文件哈希、实际安装文件与候选 plugin-policy.json。缺失/损坏/不合法策略直接失败；本工具不创建或修改策略，不安装插件。仅候选检查通过不代表已切换。窗口内不确认 Desktop 更新或单独更新 QQ 包。
3. 确认空闲：没有运行中的 Agent、未完成的 Long Task occurrence 或待发送 Outbox；记录将在切换窗口内到期的提醒与任务。
4. 维护锁下停止宿主，做一致快照：Profile、Sessions、storages（含 Schedule 与 `character_long_tasks`）、coordination.sqlite、Memory（含 `-wal`/`-shm`，同一时刻复制）、QQ prefs 与通知账本；记录 Schedule 任务清单（id、target/session、状态、下次时间）。在快照上运行 `node scripts/rollback-gate.mjs record --home <DSH_HOME> --sqlite <coordination.sqlite> --sqlite <memory.sqlite> [--file <QQ prefs/会话状态>] --out <manifest>`，清单随快照保存。
5. 离线只读审计：`scripts/audit-qq-schedules.mjs` 对快照报告 bound / verified_missing / unproven / untrusted_target，未证明的提醒按原规则保持不执行。
6. 切换：一次性替换宿主与匹配的 Character/QQTK 包；Profile 实例自己的 `plugin-policy.json` 只更新 `testedRuntime` 与本次固定的包版本/哈希，不用仓库模板覆盖。
7. 切换后只读检查实际 Profile：`node <QQTK>/maintenance/pin-check.mjs --phase post-switch --runtime <目标宿主> --profile <实际Profile>` 必须通过；确认实际策略 testedRuntime、依赖与已安装补丁全部匹配。失败则保持维护状态、停止验收，不自动降级或恢复快照。启动后验收：单一 QQ Gateway 就绪、Preset 无 broken、Owner 提醒归属审计无新增异常、Schedule 清单与快照一致、Memory quick_check 与 Schema 不变；在 QQ 中实际收发与审批另行验收（mock 通过不等于手机送达）。

**回滚门禁（`scripts/rollback-gate.mjs check`，宿主停止后只读运行）：** 只比较 Schedule 文件哈希不够。门禁把当前数据与快照清单对比，逐项检查：每个 storage 单元的版本与内容（Schedule v1→v2 等）、per-record 域（`character_long_tasks`）的记录版本与运行中的 occurrence、Session 日志的格式版本与新增/改动、每个 SQLite 的 Schema/`user_version` 与经只读连接读出的逻辑内容（已提交的 WAL 帧计入）、Outbox `sending` 行，以及指定的状态文件。结论：

| 结论 | 退出码 | 含义 |
|---|---|---|
| `host_rollback_allowed` | 0 | 自快照后无任何改动：可停止新宿主，换回旧宿主与旧包，数据原地保留 |
| `host_rollback_needs_replay` | 2 | 格式与 Schema 未变，但新宿主写入了 Session/行/记录：先把当前数据复制到隔离 Home，用旧宿主加载验证后才可换回 |
| `host_rollback_refused` | 3 | 有存储单元、Session 格式或 Schema 前进（如 Schedule 已是 v2），或存在进行中的 Outbox/Long Task：不能只换宿主 |

被拒绝时只剩整体恢复快照：门禁列出的所有改动（新提醒、投递回执、任务账本、Session、Memory、通知）都会丢失，这与“不覆盖新数据”的规则冲突，须由维护者明确决定；默认修复前进。门禁不复制、不恢复也不写入任何数据。四进程演练中，rc.3 写入后为 `allowed`，rc.1 首次写入后为 `refused`（`schedule version 1 -> 2`），rc.3 随后确实无法加载 v2。

**已知残余：** 0.2.1 写入、此后从未修改过的 Schedule 行没有 `updatedAt`，原生工具参数无法携带 null CAS，Owner 对这类行的第一次修改不能钉住修订号；执行时的新鲜视图仍会先确认归属，窗口只剩该次视图与原生写入之间。


### 部署门禁补充：候选与实例分离

切换前只检查隔离候选：

```sh
node <QQTK>/maintenance/pin-check.mjs --phase pre-switch --runtime <TARGET_HOST> --profile <CANDIDATE_PROFILE> --instance-profile <INSTANCE_PROFILE>
```

旧实例保留旧 testedRuntime；候选的 plugin-policy.json 须经维护者审阅，明确 schemaVersion、profile、testedRuntime、精确 targets、qqPatch 和 localPackages。不要为通过校验而修改旧实例，也不要用模板覆盖实例策略。

另行批准切换后，检查实际实例：

```sh
node <QQTK>/maintenance/pin-check.mjs --phase post-switch --runtime <TARGET_HOST> --profile <INSTANCE_PROFILE>
```

两阶段均严格检查目标版本、补丁 pin/文件哈希和已安装文件；工具没有安装、修改策略或切换能力。

回滚门禁使用格式版本 2 清单。停机维护锁下 record，check 使用完全相同的绝对 Home、全部 --sqlite 与 --file 参数；不得省略或替换监控路径。新增、修改、删除 Session/记录域/记录/状态文件均计入，Schedule 版本及 SQLite Schema 前进、损坏、缺失或无法确定状态均拒绝。指定 --file 是 JSON 状态文件。旧清单须重新从一致快照生成，不能编辑为通过。SQLite 主文件和 WAL 按一致快照保管；WAL 内容变化也需回放验证。

allowed（退出 0）只表示监控状态完全未变；needs_replay（2）须复制当前数据到隔离旧 Host 验证；refused（3）不得只换宿主。任何可能丢失新增数据的整体快照恢复均须维护者单独明确决定，默认向前修复。

旧 TaskMemoryStore 的 task-memory/*.json 为自定义 vault（taskId/title/updatedAt/entries），不按原生 per-record 解码；门禁完整记录原始哈希，仅完全未变允许，新增、修改、删除或损坏均拒绝，不自动迁移或排除这些文件。

SQLite WAL 允许保留前一轮 checkpoint 的物理尾部。门禁按官方 WAL-index 格式校验双份 SHM 头、校验和、salt、页尺寸、mxFrame 和全部已提交帧；只有已证明属于旧 salt 的剩余空间可作为复用容量。整个 WAL 仍计算哈希，缺失/损坏/不一致或未提交尾部均拒绝，不执行 checkpoint、截断或修复。参考：https://sqlite.org/walformat.html 与 https://sqlite.org/fileformat2.html#walreset 。

0.2.2 并行初始化下，QQ Adapter 仅对原生 agent-preset/not-found 做最多两秒的有界等待；预设必须真实注册且可解析后才启动 Gateway。损坏预设、其他错误或 Context dispose 均立即拒绝，不回退 Creator，不绕过 Owner 校验；发行版 0.1.0-test.31。


## 自定义模型预算门禁（0.2.2）

升级前须为每个自定义模型显式设置 contextWindow 和 maxTokens，不能依赖宿主默认 1M/128K。两者是模型/路由上限；每次请求仍由原生 SDK 根据输入估算和安全余量动态裁剪。不要将所有模型统一固定为 8192，也不要依据模型名称猜容量。

QQTK 的只读能力探测（只输出 policy/diff，不写 Profile；当前支持环境凭据的 OpenAI-compatible /models）：

```sh
node <QQTK>/maintenance/model-budget-probe.mjs --profile <PROFILE> --home <HOME> --provider <PROVIDER> --runtime-version 0.4.0-rc.1
```

它拒绝缺少容量、非法容量、重复路由、超大响应和重定向。可先使用 DSH Models 页原生发现；其他协议或凭据方式使用原生发现并人工审核。探测结果须经管理员审核再应用，仅将差异字段添加到现有模型对象，不覆盖提供商、凭据或输入模态。无法发现容量时填写经复核的手动声明，source=reviewed-manual，不能随意补默认值。

将配套 model-policy.json 放在目标 Profile，包含 schemaVersion=1、profile、testedRuntime、maxAgeDays（默认30，最多90）以及模型记录（provider/id/contextWindow/maxTokens/endpointSha256/source/observedAt）。策略不含密钥或明文服务地址。端点、模型集合、数值、目标运行时或 Profile 名称改变，均须重新复核；证据过期须重新探测或人工核实，不应只修改日期。

```sh
node <QQTK>/maintenance/model-budget-check.mjs --profile <PROFILE> --runtime-version 0.4.0-rc.1
```

pin-check 的 pre-switch/post-switch 已调用此门禁；模型定义存在但缺少策略或预算时失败。候选与实际 Profile 的策略 profile 字段应各自匹配目录名。检查全程只读，不发网络请求、不安装插件、不修改配置。没有声明自定义模型的官方内置目录无需此实例策略。

portable 配置的 model 对象可显式传入 contextWindow、maxTokens、observedAt、capabilitySource；prepare 会保留这些数字并生成配套策略。未提供预算的旧 prepare 输入不会被自动填值，切换前 pin-check 会拒绝它。新安装也必须运行此门禁，不能只用 portable verify 的包校验代替。

静态文件检查不等于运行时已加载：配置应用后还须用已认证 Settings describe 比较有效值，并做隔离原生模型请求，确认 request/context 的窗口与实际发送的输出预算符合预期。直接由第三方插件覆盖输出参数的路径不属于此配置门禁的强制拦截范围，未改宿主/SDK。

回滚仅恢复本次模型配置与 model-policy.json；不恢复 Session、Memory、Schedule 或数据库快照。真实模型测试单独授权、使用合成数据，不将手机收发或原生审批视为已验证。
