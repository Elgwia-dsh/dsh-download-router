# dsh-download-router

[English](README.md) · **简体中文**

把 [download-router](https://github.com/Elgwia-dsh/download-router) 接进 DeepSeek Harness 的一个小插件。

它自己不会下载，只是给 AI 多开四个工具，然后把活交给那个调度器——真正的挑路、测速、重试都在调度器里跑，不占用 AI 的推理，也不烧 token。

这个仓库是 **DSH 插件**；下载器本身在 `download-router` 那个仓库。

## DSH Plugin 收录

本项目授权 [DSH Plugin](https://dsh-plugin.org/) 收录本仓库，并在该站展示插件信息。

> **包名**：npm 上是 `dsh-multiroute-dl`（`dsh-download-router` 在 npm 被占），仓库名仍叫 `dsh-download-router`。
> 插件自带的 `cordis.patch.yml` 里 `name` 必须写包名，否则 profile 加载时报
> `ERR_MODULE_NOT_FOUND`、`bundle application: failed`。这条 **1.0.3 才修**：
> 1.0.2 及以前装完是坏的，请升级，或者手动把 `node_modules/dsh-multiroute-dl/cordis.patch.yml`
> 里的 `name:` 改成 `dsh-multiroute-dl`（重装会覆盖）。

## 工具

| 工具 | 怎么用 | 干什么 |
| --- | --- | --- |
| `download` | 给个链接，可选存哪、校验值、超时、模式，以及 `executionMode`、`waitBudgetMs`、`verify`、`force`、`reverify` | 创建持久任务并由独立 Worker 执行；`background` 立即返回 `task_id`，`sync` 最多等待 `waitBudgetMs`，`auto` 在无可靠预测时保守转后台 |
| `download_cancel` | `task_id` | 取消本会话任务（终止 Worker 进程树并清理尝试产物；终态任务不变） |
| `download_status` | 不用参数，或可选 `task_id`、`limit`、`offset`、`cursor` | 查看当前模式/代理/路径/基准，并查询本会话任务详情或近期任务列表 |
| `download_baseline` | 可选指定模式 | 重新量一遍所有路的速度 |
| `download_probe` | 给个链接，可选 `refresh` | 只探测不下载：对每条可用路径 × 镜像候选试取一小段测速，看哪条通、多快、和基准的比值；只读会话也能用 |

`download` 还有个 `special` 参数，填 `ytdlp` 下视频、填 `git` 拉仓库。转后台或等待预算到期不会取消任务：用 `download_status(task_id=...)` 查进度，用 `download_cancel` 明确取消。同会话同 URL+目标的相同请求会复用活动任务或可复用 completed 任务并返回同一 `task_id`。`reverify:true` 只重新校验已有最终文件，不下载、不改写文件。URL userinfo 与敏感查询参数在历史、面板和工具文本中脱敏。

## 可视化下载面板

会话头部「ComfyUI 面板」按钮右边有一个「下载面板」按钮。点开后的浮动面板会列出
当前和最近的任务，每条显示：

- 下载地址与落盘路径
- 当前速度、已下载 / 总大小与进度百分比（总大小未知时显示滚动进度条）
- 阶段（探测路径 / 测速基准 / 下载中 / 校验中）与所用路径（含镜像标记）
- 完成大小、平均速度、失败原因或降级提示

有新下载任务出现时面板会自动弹出；调 `download` 工具时宿主记录任务（最近 30 条持久化到
数据目录的 `tasks.json`，宿主重载后仍能看到；上次未完成的会标记为「已中断」），
客户端轮询同源接口 `GET /api/download-router/tasks` 更新显示。面板默认贴在头部
「下载面板」按钮正下方（全屏与窗口模式一致）；拖动标题栏可移动位置，
需要复位时点标题栏右侧的 `⟲`。

进度来自内核的可选上报：插件通过环境变量 `DL_PROGRESS_FILE` 让调度器把阶段、已下载字节、
总大小与瞬时速度写进一个临时 JSON 文件，下载结束即删除。没设这个变量时内核行为和以前完全一致。
注意：客户端半边是本次新增的，DSH 宿主对「原本不是客户端插件」的包有启动期缓存，
**升级后需要重启一次 DSH 宿主**才能看到面板按钮。

## 它是怎么工作的

```
AI 调工具
   ↓
插件（dsh/index.js）
   · 把配置整理好
   · 写成一份临时 JSON
   · 启动调度器命令行
   · 把结果读回来
   ↓
调度器（download-router/bin/dl.js）
   探测 → 测速 → 挑路 → 下载 → 降级 → 兜底
   ↓
返回：下好了没、存哪、走的哪条路、多快
```

三个地方是特意这么设计的：

**插件很薄。** 它不碰调度器的内部代码，只负责「找到它、传参数、读结果」。以后调度器升级，插件不用跟着改。

**结果大多走文件。** 在受限的沙箱里，Windows 上开管道会报 `EPERM`。所以下载/测速把请求写成临时文件，
让命令行的输入输出全部丢掉，再从另一个文件读结果；顺带的好处是下载再久也不会卡住插件。
只有一个例外：`download_status` 的结果小，走 stdout（配置走 `DL_CONFIG_JSON`），
这样**只读会话也能查状态**，一个临时文件都不用建。

**配置是翻译，不是照搬。** 你在 profile 里配的下载目录、数据目录、代理，插件会写进一份一次性的 JSON 传给调度器——不会去改调度器自己的配置文件。

## 它怎么找到调度器

按这个顺序找，找到就停：

1. 环境变量 `DL_ROUTER_CLI`（直接指到 `bin/dl.js`）
2. `node_modules/download-router`（正常安装的情况）
3. 旁边的 `../download-router` 目录（两个仓库并排放）

第三条是给开发用的：两个文件夹放一起就能跑，不用先发包。

## 怎么装

**A. 用 DSH 插件 CLI 安装（推荐）**

```bash
dsh plugin --profile web add dsh-multiroute-dl
```

把上面的 `web` 换成你实际运行的 profile（桌面版用 `--profile desktop`）。下载器
（npm 包 `multiroute-dl@1.0.5`）会作为依赖一起装上。面板按钮若未立即出现，重启一次 DSH 宿主。

**B. 从插件市场装**

在 DSH 的「设置 → 插件市场 → 添加索引」里填：

```
https://raw.githubusercontent.com/Elgwia-dsh/dsh-download-router/main/market/index.json
```

然后到 Discover 里装 `dsh-download-router`，下载器会作为依赖自动拉下来。

**两个仓库并排**

```
plugins/
  download-router/        # 下载器
  dsh-download-router/    # 这个插件
```

然后把它加进 profile，跑一下 `pnpm install`：

```json
"dependencies": { "dsh-download-router": "link:/path/to/dsh-download-router" },
"dsh": { "profile": { "bundles": ["...", "dsh-download-router"] } }
```

第一次装要重启一次宿主，或者在插件面板里关掉再打开。

## 怎么配

插件自带的配置只有通用默认值。跟这台机器有关的东西，写在 **profile 的 patch** 里：

```yaml
- id: download-router
  name: 'dsh-multiroute-dl'      # 必须是包名，不是仓库名
  config:
    destDir: '~/Downloads'
    dataDir: '~/.download-router'
    proxy:
      url: 'http://127.0.0.1:7890'
      autoStart: true
      exe: '/path/to/mihomo'
      configDir: '~/.config/clash'
      profile: '~/.config/clash/profiles/xxx.yml'
```

`destDir` 建议留空或写工作区内的路径：受限会话里留空会落到 `<工作区>/downloads`，
写一个天花板外的路径（比如宿主 cwd 在 profile 目录时的 `~/Downloads`）第一次下载就会被拒。
空值不会被传下去：比如 `destDir` 留空，传个空字符串过去反而会把下载器的默认值覆盖掉，所以插件直接丢掉。

### 安全闸怎么配

插件会把这几项一起传给调度器（`lib/guard.js` 执行校验）：

- `security.allowedDestRoots`：允许写入的根目录。它只能是**宿主权限内的收窄**——天花板外的路径会被丢掉；
  不配就等于「用宿主的可写根」。在 `workspace-write` 下，如果白名单和当前工作区完全不重叠
  （典型：换了机器或工作区、profile 里还留着旧路径），会被当作过期配置：工作区根照常保留，
  其余命中的宿主可写根仍按白名单收窄，`download_status` 会输出 ⚠ 提示。白名单指向工作区内子目录时照常收窄。
  配置的 `destDir` 不在最终允许根内时会自动退回允许根，不会等第一次下载才被拒。
- `security.allowPrivateHosts`：默认 `false`，即 `localhost`、内网段、`169.254/16` 这类地址一律拒绝（防 SSRF）。要下内网资源才需要打开。

```yaml
    security:
      allowPrivateHosts: false
      allowedDestRoots:
        - 'D:/downloads'
```

代理也默认沿用宿主环境里的 `HTTPS_PROXY`/`HTTP_PROXY`，没配才退回本机 7890；拉起的子进程会继承同一套环境变量与允许目录。

### 以宿主权限为上限

插件从宿主进程里的 `sandboxPolicy` 服务取**当前会话**的策略（`resolve({ session })`，每次调用现取），
拿不到再退回启动时的 `DSH_PERMISSION_MODE`，两样都没有就按只读处理。这条路模型碰不到——
工具参数、插件配置、CLI 参数都只能在里面收窄，不能放宽。

| 会话模式 | 下载 | 测速（写基准） |
| --- | --- | --- |
| `read-only` | 拒绝：不落盘，连临时文件都不建 | 拒绝：测速要写基准文件 |
| `workspace-write`（默认） | 只写工作区（含宿主额外授予的目录）；数据目录也搬进工作区 | 允许，基准文件同样落在工作区内 |
| `danger-full-access` | 放开到配置白名单（仍不是任意路径） | 允许，落在数据目录 |

三条规矩：

- **参数不能提权**：`download` 的 `dest`、`mode`（请求 `full` 在受限会话里会被降成 `sandbox`）、
  配置文件里的 `security.allowedDestRoots`，一律只能更严。
- **配置文件不是权限来源**：`config.json` 里写 `permission` 会被忽略；权限只来自宿主服务或宿主注入的环境变量。
- **测速与下载同一套判定**：能下的地方才能存档，否则基准一律不写（宁可没有基准）。

会话切到只读之后，工具会当场拒绝，不会先跑一遍再报错。

## 需要什么

- DeepSeek Harness 0.4.0-alpha.1 及以上的 0.4.x 版本（`engines.dsh: ^0.4.0-alpha.1`）
- Node 18 以上
- `download-router` 这个包（作为依赖装，或者放旁边）
- 至少一条能用的下载路——Node 自带的就够
- python、curl、wget、aria2c、yt-dlp、git 全都可以没有

## 它做不到的

- 沙箱里 curl、PowerShell、BITS 用不了（系统 TLS 拿不到凭证），这是权限限制。
- 多线程分片下载默认关着。
- 结果要经过临时文件，所以数据目录得能写：受限会话里它会自动搬到工作区内；只读会话直接拒绝，
  不会偷偷写到系统临时目录。

## License

MIT
