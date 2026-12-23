# dsh-download-router × multiroute-dl 源码审计报告（第一阶段 · 只读）

> 审计日期：2026-12-24  
> 审计对象：`dsh-download-router` 1.2.0（仓库 dsh-download-router，npm 包名 dsh-multiroute-dl）与 `multiroute-dl` 1.0.5（仓库 download-router）  
> 总体设计参考：《dsh-download-router 下一代智能下载架构优化方案.docx》（方案稿 v1.0，2026-12-24，下称“方案文档”）  
> 本阶段只读：未修改任何项目源代码、配置或依赖；仅在 `D:\dsh工作区\2026-12-24_下载路由架构审计\` 写入交付文档与 `_tmp` 下的分析中间文件。

## 0. 环境与能力确认（已实际验证）

| 能力 | 结果 | 验证方式 |
| --- | --- | --- |
| 插件源码可访问 | 是，完整 | `E:\dsh-home\plugins\dsh-download-router`（dsh/index.js 1040 行、client/client.js 539 行、测试 3 套） |
| 内核源码可访问 | 是，完整 | `E:\dsh-home\plugins\download-router`（bin/dl.js、lib/*、test.mjs、test-e2e.mjs） |
| 两项目是否同目录 | 否，是并列目录；插件通过 `../download-router` 找到内核 | `dsh/index.js:51-65` 解析顺序；`profile/node_modules/dsh-multiroute-dl` 为指向插件目录的符号链接；两处 `node_modules` 下均未安装 `multiroute-dl` |
| 能否读取 Word 方案 | 能 | 用 Python zipfile + XML 解析出正文 393 段/行（含表格），全文已读 |
| 能否执行 Node / Python / Shell | 能 | Node v24.22.1、Python 3.15.2、Bash、git 可用 |
| 能否查看 Git | 能 | 两仓库均可 `git log`/`git status` |
| 能否创建文件 | 能，限工作区与额外可写目录 | 交付文件写入会话文件夹，未写入项目目录 |
| 受限项 | 沙箱下 Node 子进程管道受限，内核 4 个 CLI 子进程冒烟测试被跳过（`EPERM`）；未做任何外网真实下载（本阶段不需要，也不应改动/依赖网络状态） | 内核 `test.mjs` 输出 60 passed / 0 failed / 4 skipped；本地 HTTP 端到端 6 项通过；插件 35 + 5 + 12 项全部通过 |

**Git 状态**：两个仓库工作区在审计前后均仅有原先存在的未跟踪文件 `CON`，无源码改动。

---

## 1. 审计结论（先看这里）

1. **项目不是 MCP 服务**。插件是 DSH 原生插件，通过 `ctx.tools.register` 把 4 个工具（download / download_status / download_baseline / download_probe）注册给 DSH Agent，没有 MCP Server、JSON-RPC 或 stdio 协议实现。方案文档“面向 MCP Host 复用”的目标需要额外的 MCP 适配层，不能假设现有插件已是 MCP。
2. **download 是唯一的下载执行入口，但只支持同步阻塞**：工具调用 `await runCli`，直到内核 CLI 结束或超时；没有后台任务、没有 `task_id` 返回给模型、没有取消、没有任务查询/结果获取工具。现有“任务表”只是**面板展示用的内存记录 + 最近 30 条历史**，不是任务管理器。
3. **重启只做“把 running 标成 failed（已中断）”的历史清理，不是恢复**。磁盘上的 `.part` 在内核失败/换路时被主动删除；没有资源标识（ETag/Last-Modified）、没有任务锁、没有执行器存活检测。历史文件 `history.jsonl` 只写不读。
4. **内核确实做多线路调度，但选择算法是“本轮 1 MB 探测测速 + 基准阈值过滤 + 同层按 kbps 排序”**，不是加权综合评分。基准数据参与判定（跳过基准判死的路、算 ratio 判定 slow/ok、兜底线筛选），但**没有**域名级记忆、成功率/稳定性评分、熔断、半开恢复、下载中速度下跌换线。
5. **断点续传仅存在于个别传输栈的就地续传**：node 在 206 时向 `.part` 追加；wget 带 `--continue`。但无 `If-Range`/ETag/Last-Modified/Content-Range 起始偏移校验；且调度器在失败/换路时会清理 `.part` 与目标文件，因此**跨路、跨尝试、跨进程的续传基本不成立**。存在把变化后的远端内容拼进旧文件的风险。
6. **存在明确的正确性与安全缺陷（均已用源码或本地复现证实）**：
   - `special=ytdlp` 失败后会**继续落入通用 HTTP 候选**，把视频页面 HTML 当作 `ok:true` 的下载成功（本地复现已证实，`router.js:241-277` 后无 return）。`special=git` 同理。
   - SSRF 校验只检查 URL 里的主机名字符串，**不做 DNS 解析**：`http://localtest.me/a.bin` 通过校验（该域解析到 127.0.0.1，已实测）；DNS rebinding、IPv6 若干特殊段（如 `fe80::/10` 的 fe90:: 等、NAT64/6to4）未覆盖。
   - 两个并发下载写同一 `dest` 会共用 `dest.part`，无任务锁/唯一临时文件；无幂等去重。
   - 目标文件已存在时会被直接覆盖/续写：node 用 rename 覆盖；wget `--continue -O dest` 直接写目标文件，可能把旧文件内容拼接进去。
   - 凭据/敏感 URL 未脱敏：完整 URL（含 query token）写入插件 `tasks.json`、内核 `history.jsonl`、面板与返回文本；代理 URL 作为命令行参数传给 curl/wget/aria2/git/yt-dlp，可能出现在进程列表。
7. **测试全绿，但覆盖面窄且与方案要求冲突**：内核单测 60 通过、本地 e2e 6 通过、插件 35+5+12 通过；但 e2e 只跑 node-direct 一条栈，python/curl/wget/aria2/iwr/bits/ytdlp/git 的真实流程、跨路故障切换、续传、取消、恢复、并发、DNS/重定向安全均无测试；**契约测试在内核缺失时静默 `skip` 并 exit 0**（`test-contract.mjs:24-28`），与方案文档“CI 缺少内核时必须失败”直接冲突；仓库内没有 CI 配置。
8. **接口无版本化**：插件未读取/校验内核版本，CLI JSON 契约没有 contractVersion/version 字段（仅 status 有 VERSION 字符串），错误码不统一（部分 `code`，大量只有 `reason/error` 文本）。

---

## 2. 两个项目的实际架构

### 2.1 dsh-download-router（插件接入层）

- **形态**：DSH 插件包，host 入口 `package.json` `main: dsh/index.js`，client 入口 `exports./client: client/client.js`；bundle patch `cordis.patch.yml` 插入 id `download-router`，name `dsh-multiroute-dl`。
- **启动**：DSH 加载 `dsh/index.js` 的 `apply(ctx, config)`（`dsh/index.js:1002-1040`）：日志、创建内存任务表并尝试从磁盘 hydrate 历史、注册 4 个工具、向宿主 `webServer` 注册同源任务接口；client 半边由 DSH client-modules 加载 `client/client.js`，注册头部按钮与浮层面板。
- **工具**（`dsh/index.js:675-952, 1024-1037`）：
  - `download`：唯一执行下载的工具，参数 `url, dest, sha256, timeoutMs, mode(auto|sandbox|full), special(ytdlp|git), refreshBaseline`；输出 schema 仅 `{text, ok, path}`。
  - `download_status`：只读查询，跑 `--status`（stdout 抓取）。
  - `download_baseline`：跑 `--baseline`（临时配置文件 + 结果文件）。
  - `download_probe`：跑 `--probe <url>`（stdout 抓取），只读会话可用。
- **请求 → 内核**：每个工具调用先 `buildRuntime(hostPolicy(ctx, exec), config)` 算权限/目录/白名单（`dsh/index.js:399-508`）；`runCli` 用 `process.execPath` spawn 内核 CLI（`dsh/index.js:557-637`）。下载/测速/探测走临时 cfg/result JSON 文件（沙箱不能开管道）；status/probe 用 `DL_CONFIG_JSON` 环境变量 + stdout。权限同时以 `DL_HOST_MODE / DL_HOST_ROOTS / DL_ALLOWED_DEST_ROOTS` 传给内核（`dsh/index.js:567-575`）。
- **任务记录**：`createTaskRegistry`（`dsh/index.js:84-221`）内存 Map，最多 30 条；下载工具开始时 `create`，每 200ms 读内核进度文件 `patch`（`dsh/index.js:740-763`），结束时 `finish`；每次 create/finish 都写 `<dataDir>/tasks.json`（`dsh/index.js:676-679, 731, 802`）。task id 形如 `dl-<timestamp36>-<seq36>`（`dsh/index.js:187`），仅在进程内生成，**不返回给模型**。
- **历史恢复**：`apply` 启动时按“配置 dataDir → DSH_HOME/data/dsh-download-router → 工作区/.dsh-download-router → cwd/.dsh-download-router”找第一个有内容的 `tasks.json`（`dsh/index.js:251-260, 1014-1022`）；`hydrate` 把旧 `running` 一律改写为 `failed` + 错误“宿主重启或插件重载，任务已中断”（`dsh/index.js:145-182`）。
- **任务接口**：`GET /api/download-router/tasks`（`dsh/index.js:954-1000`），仅允许 GET/HEAD、同源；返回 `{ok, tasks, active, now}`。无按 task_id 查询、无分页、无会话隔离（所有任务的 URL/path 对同源调用方可见）。
- **面板**：`client/client.js` 每 800ms 轮询上述接口（`client/client.js:22, 479-516`）；头部按钮 order 110（ComfyUI 之后）、overlay 面板；新出现 running 任务自动打开；展示 URL、目标路径、进度条、字节/速度、阶段、路线、平均速度、失败原因、降级提示；本地 localStorage 保存拖动位置。

### 2.2 multiroute-dl（下载内核，1.0.5）

- **形态**：零依赖 Node CLI + 可 import 的 ESM 库；`bin/dl.js` 是 CLI 入口（`--status/--baseline/--probe/--version/--help` 与默认下载）；`lib/index.js` 导出库入口；`package.json` `main: lib/router.js`。
- **一次下载的主流程**（`lib/router.js:161-496`）：
  1. `classify(url)` → domestic / overseas / video / unknown（未知按 overseas）；
  2. `resolvePermission(cfg)` 判定能否写；`checkDownload({url,dest,security,permission})` 校验 URL 与落盘路径；
  3. 启动共享截止时间 `deadline = now + timeoutMs`（基准测量、探测、所有尝试、兜底共用）；
  4. `detectEnv(cfg)` 探测工具/代理/TLS（`lib/detect.js:188-248`）；境外/视频且代理没开时尝试拉起代理；
  5. 读取或重测基准（`lib/baseline.js`）；`planRoutes(url, env)` 生成按 tier 分组的可用路径（`lib/routes.js:106-130`）；
  6. 若显式 `special` 先走 yt-dlp 或 git（成功后直接返回；**失败则继续走通用 HTTP 候选**）；
  7. 候选 = 原 URL × 所有可用路径 + 镜像 URL × 前两级 node 栈（tier + 0.5）；
  8. `probeCandidates` 对每个候选做 1 MB Range 探测（并发 `probeConcurrency`，默认 4），`judgeProbe` 对照基准算 ratio/verdict/small；
  9. 按整数 tier 从小到大：该层内取 `ok && verdict==='ok'` 的候选，`rankCandidates` 排序（小文件优先 → 有 ratio 的优先 → kbps 降序），逐个 `fetchToFile` 直到成功；失败则清掉 `.part/.aria2` 并（目标原先不存在时）删目标后换下一条；
  10. 所有正常层失败后：用探针结果中 ratio ≥ floorRatio（默认 0.5）的候选按 kbps 降序做 degraded 兜底；再失败则 Windows 完整权限下 BITS 最后兜底；都失败返回 `fallback:true`。
- **传输栈**：`lib/transport.js` 的 `IMPL` 映射 7 个 stack（node/python/curl/wget/aria2/iwr/bits），每个提供 `probe/fetch`；重定向处理分两类：node/curl/python 逐跳自校验，wget/aria2/iwr/bits 先用 node 的 `resolveSafeRedirects` 解析整条链再交给工具（`transport.js:560-571`）；python 由 `lib/pyfetch.py` 执行。
- **特殊路径**：`lib/special.js` 的 `ytdlpDownload` / `gitClone`，各用自身 spawn + 超时 `p.kill()`。
- **权限/安全**：`lib/permission.js`（模式规范化、`writeRoots` 收窄、数据目录须在允许根内）、`lib/guard.js`（URL 语法/私网字面量/IPv4 映射 IPv6、`validateRedirect`、`validateDest` 借助 `realResolve` 的符号链接解析）、`lib/paths.js`。
- **持久化**：`baseline.<mode>.json`（按 full/sandbox 分档，24h 过期，代理开关或模式变化触发重测）、`history.jsonl`（只 append，从未被读取）、CLI 进度文件 `DL_PROGRESS_FILE`（可选）；**没有任务数据库/状态文件**。
- **死代码**：`lib/index.legacy.js` 是旧插件入口（引用不存在的 `../cli.js`、三工具），无任何文件引用它；配置项 `shards / shardThresholdBytes` 只在 `config.js:89-90` 声明，全仓库无实现（aria2 固定 `-x 4 -s 4` 是两个不同的东西）。

### 2.3 实际调用关系图

```mermaid
flowchart TB
  subgraph Agent[AI Agent / DSH 会话]
    T[download 工具调用]
    S[download_status / baseline / probe]
  end
  subgraph Plugin[dsh-download-router 1.2.0]
    P1[apply / 工具注册 dsh/index.js]
    P2[buildRuntime 权限与白名单]
    P3[createTaskRegistry 内存表 + tasks.json]
    P4[runCli: spawn node bin/dl.js<br/>临时 cfg/result 文件 或 stdout]
    P5[GET /api/download-router/tasks]
    C1[client.js 面板 800ms 轮询]
  end
  subgraph Kernel[multiroute-dl 1.0.5 download-router]
    K1[bin/dl.js CLI]
    K2[lib/router.js download / probeUrl]
    K3[permission.js + guard.js]
    K4[config.js + detect.js]
    K5[baseline.js baseline.*.json]
    K6[routes.js planRoutes / classify / mirrors]
    K7[transport.js 7 stacks + resolveSafeRedirects]
    K8[special.js yt-dlp / git]
    K9[progress.js 进度文件]
    K10[history.jsonl 只写]
  end
  Net[网络 / 本地文件系统 / 代理 / 系统工具]

  T --> P1 --> P2 --> P4 --> K1 --> K2
  S --> P4
  P1 --> P3
  P3 --> P5 --> C1
  P4 -. DL_PROGRESS_FILE .-> K9 -. 200ms 读取 .-> P3
  K2 --> K3
  K2 --> K4
  K2 --> K5
  K2 --> K6
  K2 --> K7 --> Net
  K2 --> K8 --> Net
  K2 --> K10
  K7 --> K9
  P2 -- DL_HOST_MODE / DL_HOST_ROOTS / cfg json --> K2
```

### 2.4 基础信息速查

| 项 | dsh-download-router | multiroute-dl |
| --- | --- | --- |
| 目录 | `E:\dsh-home\plugins\dsh-download-router` | `E:\dsh-home\plugins\download-router` |
| 包名 / 版本 | dsh-multiroute-dl / 1.2.0 | multiroute-dl / 1.0.5 |
| 运行时要求 | node >=18，engines.dsh ^0.3.0-rc.1 | node >=18，零运行时依赖 |
| 依赖 | `multiroute-dl ^1.0.5`（但实际从并列目录解析） | 无 |
| 配置 | profile patch（`cordis.patch.yml`）+ config 对象；patch 里 `destDir/proxy/probeConcurrency/failRatio/floorRatio/baselineTtlHours/mirrors` | `~/.download-router/config.json` + `DL_*` 环境变量 + CLI 参数；defaultConfig 见 `lib/config.js:25-102` |
| 权限环境变量 | 宿主 `sandboxPolicy.resolve({session})` 优先，退回 `DSH_PERMISSION_MODE/DSH_WORKSPACE_ROOT` | 显式 `cfg.permission` 优先，退回 `DL_HOST_MODE/DL_HOST_ROOTS/DSH_PERMISSION_MODE/DSH_WORKSPACE_ROOT`；配置文件中的 `permission` 被删除 |
| 入口 | `dsh/index.js#apply`；client `client/client.js` | `bin/dl.js`；库 `lib/index.js`（`main` 指向 `lib/router.js`） |
| 测试 | `test.mjs`（35）、`test-client.mjs`（5）、`test-contract.mjs`（12） | `test.mjs`（64 项中 60 执行通过/4 skip）、`test-e2e.mjs`（6） |
| 仓库卫生 | 无 CI、无 coverage 配置；未跟踪 `CON` | 同左 |

---

## 3. dsh-download-router 审计要点逐项

| # | 问题 | 结论与源码证据 |
| --- | --- | --- |
| 1 | MCP 启动与工具注册 | **不是 MCP**。DSH 原生插件：`apply(ctx, config)` 里 `ctx.tools.register(tool)`（`dsh/index.js:1024-1037`），模块导出 `inject = ['tools']`（35 行）；client 通过 `window.__ModuleLoader__.load` + `slots` 注册（`client/client.js:12, 518-530`）。全仓库无 `@modelcontextprotocol`、无 JSON-RPC、无 stdio MCP server。 |
| 2 | 下载请求如何传给内核 | `makeDownloadTool.execute` → 组装 `cliArgs`（`dsh/index.js:765-773`）→ `runCli` 把 `rt.cfg` 写成 `<dataDir>/tmp/cfg-*.json`，`--config`+`--result` 交给内核，`stdio: ['ignore','ignore','ignore']`（`dsh/index.js:579-593, 597-602`）；结果从 result 文件读 JSON（629 行）。超时 `budget = (args.timeoutMs ?? cfg.timeoutMs) + 90s`（765 行）。 |
| 3 | 下载任务如何创建/执行/结束 | 工具调用内 `tasks.create({url,dest,sessionId})`（726-731）；每 200ms 轮询内核进度文件并 `patch`（740-763）；`await runCli` 返回后 `tasks.finish`（781-803），写 `tasks.json`；返回文本（805-806）。任务生命周期完全绑定在这一次工具调用内。 |
| 4 | 是否存在统一下载入口 | **是（执行层面）**：只有 `download` 一个执行工具，HTTP/Git/视频都走它。但来源选择没有自动化：`special` 必须由调用方显式传 `ytdlp` 或 `git`（696-702 行）；否则普通视频页/仓库 URL 会落入 HTTP 通用下载。 |
| 5 | 同步/异步执行模式 | **只有同步**：`await runCli(...)`（775 行），工具 hang 到结束/超时；无 `executionMode`、无 background 分支。内核也是同步 await（`router.js:161-496`）。 |
| 6 | 唯一 task_id | 有内部 id（`dl-<base36 时间>-<seq>`，187 行），仅任务表/面板用；**工具返回值不含 task_id**（输出 schema 只有 text/ok/path，706-713 行），模型无法引用；进程重启后 seq 归零，靠时间戳避免碰撞，不是 UUID/幂等键。 |
| 7 | 后台任务管理器 | **没有**。`createTaskRegistry` 只是内存 Map + 最多 30 条修剪（84-221 行），没有队列、执行器、租约、取消、并发上限。 |
| 8 | 状态查询/取消/结果获取 | 无工具级查询（`download_status` 只查环境与全局状态，无参数，885 行）；无 `download_cancel`；结果只能从阻塞的 `download` 返回获得。唯一任务读取途径是面板用的同源 HTTP GET（970-990 行），无按 id 查询、无分页。 |
| 9 | 下载历史如何存储 | 插件：`<dataDir>/tasks.json`（`{version:1,savedAt,tasks}`，≤30 条，原子写临时+rename，失败回退直接写，`dsh/index.js:234-249`）；内核：`<dataDir>/history.jsonl` 只 append（`router.js:28-35`），从未读取；另有 `baseline.<mode>.json`。 |
| 10 | 重启后未完成任务 | 仅历史清理：`hydrate` 把旧 `running` 改为 `failed`+“任务已中断”（146-182 行）；不检查/不杀原进程、不续传、不恢复。若进程仍在跑，面板会显示“失败”，与实际矛盾。 |
| 11 | 面板如何获取任务 | `GET /api/download-router/tasks`（970-989 行）→ 客户端 `fetch` 800ms 轮询（`client/client.js:479-516`）；新 running 出现自动打开（489-500 行）；状态来自插件内存任务表。 |
| 12 | 权限与目录白名单 | 两层：插件 `buildRuntime`（399-508 行）从 `hostPolicy`（382-388 行）取会话策略→模式/可写根；白名单只能收窄；过期白名单在 workspace-write 下保留工作区根；destDir 不在最终允许根时退回工作区/downloads 或第一个允许根；dataDir 也移入允许根。内核再用 `resolvePermission/writability/validateDest` 复核（`permission.js:96-156`，`guard.js:121-154`）。缺陷：内核 `pickWritableDir`（`config.js:186-198`）在首选目录不可写时会退到系统 `tmpdir()`，不受 root 白名单约束；插件与内核的权限逻辑有重复，靠 12 条契约测试约束。 |
| 13 | SSRF、重定向、路径穿越 | **URL 校验不完整**：`validateTarget` 只做字符串/协议/字面量 IP 检查（`guard.js:61-102`），无 DNS 解析、无连接 IP 绑定。已实测 `validateTarget('http://localtest.me/a.bin')` 返回 ok（localtest.me 解析到 127.0.0.1），DNS rebinding 同理；IPv6 `fe80::/10` 正则只匹配 `fe80:` 前缀（`guard.js:93`），fe90::/fea0:: 等漏网；未拦截 6to4/NAT64/组播/保留段。**重定向**：node `follow` 每跳校验（`transport.js:85-102`）、curl 逐跳（338-366）、python 交回 Node 校验（`pyfetch.py:10-15` + `transport.js:261-278`）、wget/aria2/iwr 预解析（113-129, 560-571）；但所有校验仍只查语法不查解析 IP；BITS 的 `Start-BitsTransfer` 没有关闭自动重定向的选项，预处理后 BITS 自身仍可能再跟随重定向（`transport.js:484-505`）。**路径**：`realResolve` 逐级 realpath 防 `../` 与符号链接逃逸（`paths.js:16-31`，`guard.js:121-137`）；但校验与写入之间存在 TOCTOU 窗口；无 O_NOFOLLOW/独占创建；目标可被覆盖/续写。 |
| 14 | 返回结果冗余/Token | `download` 成功返回多行文本（路径、大小、平均速度、路径、镜像、tier、用时、sha256、降级/兜底说明、警告），失败返回原因/权限/URL/建议路径/最快线路/hint（`dsh/index.js:649-668, 805-806`）；`download_probe` 返回全部候选逐条测速（812-834 行）；`download_status` 返回路径表+特殊表全部逐条（897-914 行）。无统一 JSON、默认含较多细节，且没有 task_id/状态/error_code 这类机器可读字段。 |
| 15 | 重复执行/资源泄漏/子进程回收 | 无重复提交去重、无同名目标锁：两个并发 download 写同一 dest 共用 `dest.part`，会互相覆盖/追加。超时：插件对 CLI 用 `taskkill /T /F` 结束整棵进程树（540-550 行，仅 Windows），非 Windows 只 `child.kill(SIGKILL)`；工具自身超时 15min 固定（715 行），用户 `timeoutMs` 无上限，预算可超过 15min → 宿主超时/中止工具时插件无 abort 处理，子进程继续跑。内核内层 `runToFiles` 超时只 `child.kill()`（`detect.js:72-75`）、`special.js:17` 同样只杀直接子进程，孙进程（.cmd shim/工具子进程）可能成为孤儿。临时文件：正常/超时路径有 cleanup（`dsh/index.js:589-592, 614`），但宿主强杀插件时 `cfg/res/进度` 临时文件残留；内核 `pyCall` 解析失败时 `req/res` 文件不清理（`transport.js:252-258`）；python fetch 失败留下的 `.part` 由调度器清理，yt-dlp 的 `.part`/git 半成品目录无人清理。 |

---

## 4. multiroute-dl 审计要点逐项

| # | 问题 | 结论与源码证据 |
| --- | --- | --- |
| 1 | 多线路下载的实际实现 | 路径表 13 条（`routes.js:56-70`）：node/python/curl/wget/aria2 各自 direct+proxy，iwr direct+proxy，bits 一条；`routeUsable` 按工具存在/代理存活/TLS 模式过滤（85-101 行）。一次只沿一条路径真实下载；但探测阶段所有候选并发匹配，失败按 tier/候选逐个降级重试（`router.js:280-437`）。不是“多路同时下同一文件”。 |
| 2 | 线路探测机制 | `probeCandidates`（`router.js:121-146`）对每条候选做 1 MB Range 探测（`cfg.probeBytes`，默认 1 MB）；镜像候选只配给 node 栈前两条（294-302 行）；并发 `probeConcurrency` 默认 4。`probeUrl`（499-529 行）是诊断入口，流程相同但不做基准过期检查的重测（只在 `perm.canWrite && (refresh || stale)` 时测）。 |
| 3 | 线路测速机制 | 探测返回 `kbps = bytes/1024/(ms/1000)`（`transport.js` 各栈），`judgeProbe` 四舍五入到 0.1（`router.js:75-88`）。基准测量 `runBaseline` 对 2 个固定靶（Cloudflare 1MB、npmmirror tgz）× 所有可用路线测速（`baseline.js:71-146`，`routes.js:165-168`），按 `baseline.<mode>.json` 存；过期条件：不存在、模式不同、代理开关不同、>24h（`baseline.js:56-64`）。下载过程中没有持续测速/滑动窗口速率估计（仅进度条用 0.6/0.4 EWMA 展示，`progress.js:124-165`）。 |
| 4 | 线路评分与选择 | 判定：`judgeProbe`：失败→fail；小文件→ok；有基准且 kbps/base < failRatio(0.8)→slow；否则 ok（`router.js:75-88`）。选择：按整数 tier 升序；每层取 `ok && verdict==='ok'`，`rankCandidates`（58-66 行）：小文件优先 → ratio 非空优先 → kbps 降序。全层失败：探针结果中 ratio ≥ floorRatio(0.5) 按 kbps 降序兜底（395-437 行）。无综合加权评分、无成功率/稳定性/延迟项。 |
| 5 | 历史速度记录 | 有基准文件（最近一次按模式+网络环境；不是逐任务历史速度样本）；`history.jsonl` 记录每次结果（含 attempts/tiers/kbps/route），但**从无代码读取它**（grep 全仓库仅 `router.js:33` 一处写入）。 |
| 6 | 域名级线路表现记忆 | 无。只有 `classify` 的 domestic/overseas/video/unknown 四类静态站点表（`routes.js:11-52`），以及基准的 `route|目标类别`（overseas/domestic）两档，不按域名记录。 |
| 7 | 动态切换线路 | 有“失败后切换”：探测失败（verdict != ok）直接跳过该候选；下载失败/超时/sha256 不匹配→清理后换同层下一条；同层耗尽换更高 tier；全层失败走 degraded/BITS（`router.js:324-470`）。没有下载中速度骤降/长时间低速的主动切换（只有总预算截止），也没有切换时的资源身份校验。 |
| 8 | 断点续传 | **部分且不安全**。node：`nodeFetch` 发现 `dest.part` 存在且 resume=true 时发 `Range: bytes=<size>-`，仅当响应 206 时以 append 模式写 `.part`（`transport.js:167-225`）；python：`pyfetch.py:84` 每次 `open(dest+'.part','wb')` 截断，无续传；curl/iwr/bits：直接写 dest，无续传；wget：`--continue -O dest`（387-398 行）；aria2：`-x 4 -s 4` + dest/控制文件（421-433 行，靠 aria2 自身续传）。但 `router.js` 在失败/换路前调用 `cleanupAttemptArtifacts(dest, {removeDest: !destExistedBefore})`（98-105, 355-359 行），会删除 `.part` 与本次新建的目标文件；没有 ETag/Last-Modified/If-Range、没有 Content-Range 起始/总数校验，服务器变化或返回错误区间时可能拼接出坏文件。没有跨进程任务级续传。 |
| 9 | 失败重试 | 候选级：每条路径每轮在一个 tier 中只尝试一次（还有 degraded 兜底可能再试一次同名路径）；shell 栈内部有自带重试：wget `--tries=3`、aria2 `--max-tries=3`；node/python/curl 无进程内重试。无退避、无错误类型分类、无“重试次数”配置（方案建议的 3 次不存在）。 |
| 10 | 文件完整性校验 | 用户可传 `sha256`。`fetchToFile` 对每个成功落盘的文件都调用 `sha256File` 计算 sha256（即使没要求，`transport.js:552-557`）；python 在流式写入时自己算（`pyfetch.py:82-92`）。`router.js` 只在 `opts.sha256 && r.sha256 && 不等` 时判失败（362, 418, 454 行）——`r.sha256` 缺失（哈希读取抛错被吞）时静默放行；失败后删除文件并换下一个候选（363-366 行）；yt-dlp 也只在成功后校验（250-258 行）。**没有大小校验**：仅 node 在 200 响应时检查 `content-length`（`transport.js:223`），curl/wget/aria2/iwr/bits 没有长度断言；没有 `size_only` 标记，没有可信来源校验值，没有校验失败重试策略（仅换路继续）；git 无校验。 |
| 11 | 速度预测 | 无。调度只使用本轮探针即时的 kbps 与本轮前测的基准；下载过程的 0.6/0.4 EWMA 只用于进度显示（`progress.js:124-165`），不参与任何决策。 |
| 12 | 耗时预测 | 无。结果无预计剩余时间字段，插件/面板也不显示 ETA。 |
| 13 | 并发下载 | 单任务内：探测并发（默认 4）；aria2 `-x 4 -s 4`（四连接）；配置 `shards/shardThresholdBytes` 未实现（grep 仅 config 声明）；无多任务并发上限/队列/同域并发限制；多个 tool 调用各自独立 spawn CLI，数量不受限。 |
| 14 | 不同下载来源 | 普通 HTTP/HTTPS 走多栈；GitHub/HF/npm 只做 URL 前缀镜像改写（`routes.js:141-162`），无 API/元数据/校验值解析；PyPI 明确不改写；Git 与 yt-dlp 只在显式 `special` 时走（源码注释说明故意不进自动候选）；无 GitHub Archive 与 Git clone 的意图区分、无 npm/PyPI 包解析、无 Google Drive。**已实测缺陷**：`special=ytdlp` 失败后落入通用 HTTP 候选，把页面 HTML 落盘并返回 ok:true（`router.js:241-277` 无 early return；本地 mock 服务器复现：attempts 先 yt-dlp 失败，随后 node-direct 下载 13 字节 HTML 成功）。git 失败同理会落入 HTTP 候选。 |
| 15 | CLI 与 Python API 重复逻辑 | 不存在独立 Python API；`pyfetch.py` 只是 python 传输栈的辅助脚本。JS 库入口 `lib/index.js` 与 CLI `bin/dl.js` 都调用同一个 `router.js download/probeUrl`，无重复调度逻辑；插件走 CLI 子进程，不 import 库。真正的重复逻辑在权限策略：插件 `buildRuntime` 与内核 `resolveConfig/writeRoots` 各实现一份（靠 12 条契约测试比对）。 |
| 16 | 下载进程生命周期 | 插件 spawn 内核 CLI（非 detached，`stdio ignore`，`windowsHide`），CLI 内部：`runToFiles` spawn 传输子进程（stdio 重定向到临时文件，`detect.js:38-100`）；special 的 yt-dlp/git 用 `stdio ignore` + `p.kill()`（`special.js:13-54`）。超时：插件总超时 taskkill /T /F 整树；内核内层超时仅杀直接子进程；`child.on('exit')` 才 resolve，若孙进程占资源可能延迟。无取消信号传递（Windows 上无法优雅中止 BITS 作业或 aria2 分片），BITS 失败会 `Remove-BitsTransfer`。代理启动是 detached + unref（设计上常驻）。 |
| 17 | 临时文件与资源清理 | 内核所有临时文件写 `os.tmpdir()/download-router/{run,py,h,wget,aria}`（`config.js:200-202`，`detect.js:39`，`transport.js:241-259, 290-294, 372-382, 404-416`）：**只读会话的 `--status`/`--probe` 也会写这里**（与 README“只读不落盘、连临时文件都不建”不符——download 被拒前不写，但 status/probe 会）。`runToFiles` 退出后删 out/err；`pyCall` 仅在 JSON 解析成功时删 req/res，解析失败遗留；路由在成功/失败/换路时清理 `.part/.aria2`（98-105, 373, 432, 459, 472 行）；BITS/aria2/iwr 直接写 dest，中途失败清理看 `removeDest`；special 的 yt-dlp/git 失败产物不清理；无定期清理/上限。 |

**重点回答**：当前测速结果**确实参与**下载线路选择，但只以三种方式：① `baselineDead` 跳过基准判死的路径（`router.js:52-55, 283`，跳过受 `!baselineRefreshed` 约束）；② `judgeProbe` 用 `kbps/base` 与 `failRatio=0.8` 判定 slow/ok，slow 不进入正常候选（75-88, 331 行）；③ 降级兜底用 `ratio >= floorRatio=0.5` 过滤（91-95, 395-400 行）。同层内排序的主键是本轮探测 kbps（基准 ratio 只决定“是否有 ratio”优先级，以及小文件/Small 规则）；无基准（只读或无写权限时不会生成基准）则 ratio 全为 null，此时仅按小文件与 kbps 排序，floor 兜底因 ratio 为 null 而不会触发。

---

## 5. 现状与方案文档差距矩阵

状态定义严格按任务书：已实现 / 部分实现 / 未实现 / 存在风险 / 不适用。以下每项给出：对应项目、功能、状态、当前实现、证据（文件路径 + 函数/行号）、当前问题、与目标差距、建议处理方式。

### 5.1 方案 4.1 统一智能下载入口（P0）

- **项目**：dsh-download-router（+内核路由）
- **状态**：部分实现
- **当前**：`download` 是唯一执行工具；来源选择靠调用方 `special`；参数为 `url/dest/sha256/timeoutMs/mode/special/refreshBaseline`。
- **证据**：`dsh-download-router/dsh/index.js:675-713`（工具定义）、`716-808`（execute）；`download-router/lib/router.js:161-496`。
- **问题**：无 `executionMode`；`mode` 已被传输模式（sandbox/full）占用；`timeoutMs` 单位毫秒与方案示例的秒不同；无来源自动识别（除 `special` 手动）；无自动适配器/引擎选择；无任务 ID 返回。
- **差距**：方案建议参数 `executionMode: auto|sync|background`、`checksum`、`timeout`、自动来源识别与执行策略选择。
- **建议**：新增独立 `executionMode` 与 `waitBudgetMs`（不重用 `mode`）；保留 `sha256`/`timeoutMs` 旧名并接受 `checksum` 作为别名；来源识别放内核 `sources.js`；插件统一入口内部路由到 TaskService。

### 5.2 方案 4.2 来源识别与适配器路由（P0/P1）

- **项目**：内核（+插件暴露）
- **状态**：部分实现
- **当前**：`classify` 仅 domestic/overseas/video/unknown（`routes.js:44-52`）；镜像改写 GitHub release/raw、HF、npm（141-162 行）；`special` 手动选 yt-dlp/git；`planRoutes` 明确不让 yt-dlp/git 自动进候选（110-115 行）。
- **证据**：`routes.js:11-52, 106-162`；`router.js:241-302`；`transport.js:509-517`。
- **问题**：非自动识别；无 GitHub API/Release 资产识别、无 Git 仓库意图判别、无包管理器解析（npm/PyPI）；special 失败还会降级成 HTTP 通用下载（正确性缺陷）；无统一 Adapter 接口。
- **差距**：方案要求 detect/inspect/estimate/execute/resume/cancel/verify 的适配器体系，按 URL 规则 + 响应探测并保留原始 URL 兜底。
- **建议**：引入 `adapters/` 接口与 `sources.js` 识别；先修 special 失败回落；HTTP/GitHub/Git/yt-dlp/HF/npm/PyPI 分适配器，各自声明能力；不支持的来源明确报错而非回退乱下。

### 5.3 方案 4.3 预测下载时间与同步/异步分流（P0）

- **项目**：双方
- **状态**：未实现
- **当前**：插件同步 `await runCli`（`dsh/index.js:775`）；无速度采样历史、无 EWMA、无 ETA、无置信度、无等待预算概念；内核无预测代码。
- **证据**：全仓库 grep 无 `executionMode/EWMA/predict/estimated`；`dsh/index.js:715, 765`；`router.js` 无相关函数。
- **问题**：只能等或到超时；工具超时固定 15min；无法自动后台化；协议/工具层假定的等待预算与用户 timeout 未解耦。
- **差距**：方案 4.3 全部（公式、15/45s 可配置阈值、置信度、动态重估、同 task_id 转后台）。
- **建议**：新增 `lib/prediction.js`（纯函数、可解释统计模型）；任务表记录速度样本；TaskService 决策 sync/background；见 IMPLEMENTATION-PLAN 第 7、8 节。

### 5.4 方案 4.4 后台任务管理与持久化（P0）

- **项目**：插件（+内核）
- **状态**：部分实现（仅历史记录 + 展示用内存表）/ 大部分未实现
- **当前**：内存任务表 30 条 + `tasks.json`；内核 `history.jsonl`；状态只有 running/done/failed 与 phase；重启把 running 改 failed。
- **证据**：`dsh/index.js:84-221, 224-260, 1014-1022, 954-1000`；`router.js:28-35`。
- **问题**：没有 queued/inspecting/verifying/canceled/interrupted/recovering 状态机；无队列、无并发控制、无执行器、无租约/锁、无恢复、无取消、无任务级持久化；面板/任务表不记录 attempt 历史与校验详情；任务表与内核无共享身份。
- **差距**：方案 4.4 全部（持久化任务调度、状态机、恢复流程、队列初始配置 3/100/3/2/30 天）。
- **建议**：独立 TaskService + 持久化存储 + worker 进程（IPC 兼容沙箱）；同 task_id 贯穿同步/后台/重启；见 IMPLEMENTATION-PLAN 第 5、6、9 节。

### 5.5 方案 4.5 线路调度算法升级（P0）

- **项目**：内核
- **状态**：部分实现
- **当前**：探针即时速度 + 基准阈值 + 同层排序 + 降级兜底；history.jsonl 写入未用。
- **证据**：`router.js:46-95, 161-496`；`baseline.js:71-146`；`routes.js:56-168`。
- **问题**：无综合评分公式；无成功率/稳定性/延迟统计；无域名级线路记忆；无熔断/半开；无下载中动态换线；无预测与实际对比记录；`classify` 静态表；无“选择结果记录”（attempts 只随返回或 history 写一次，且 history 无读取方）。
- **差距**：方案 4.5 的 `Score=0.35V+0.20R+0.20S+0.15L+0.10H`、归一化、熔断、半开放探测、切换校验。
- **建议**：新增 `lib/routeStats.js` + `lib/scheduler.js`，以 legacy/smart 双模式开关渐进上线（默认 legacy 保证兼容）；记录每次 probe/fetch 结果用于统计；见 IMPLEMENTATION-PLAN 第 10 节。

### 5.6 方案 4.6 下载引擎适配器体系（P1）

- **项目**：内核
- **状态**：部分实现
- **当前**：`transport.js` 的 `IMPL` 按 stack 分发 probe/fetch；`special.js` 独立 yt-dlp/git；`routes.js` 定义路径表。
- **证据**：`transport.js:509-571`；`special.js:23-54`；`routes.js:56-75`。
- **问题**：没有 detect/inspect/estimate/execute/resume/cancel/verify 统一接口；没有能力声明；特殊来源与通用下载错误地耦合（失败回落）；`shards` 配置无实现。
- **差距**：方案 4.6 的 adapters/http|github|git|ytdlp|huggingface|package-registry 与 engines 分层；能力不支持须显式声明。
- **建议**：定义 Adapter 接口与注册表（`adapters/*.js`）；引擎层保留 transport 栈作为 HTTP 下载执行器；先做接口与能力声明，不机械搬迁文件。

### 5.7 方案 4.7 断点续传与完整性校验（P0）

- **项目**：内核
- **状态**：部分实现 / 存在风险
- **当前**：node 在 206 时向 `.part` 追加；python 无续传；wget `--continue`；aria2 自身支持；`fetchToFile` 总在成功后算 sha256；router 按 `r.sha256` 存在才比较；跨路清理 `.part`。
- **证据**：`transport.js:167-230, 387-433, 552-557`；`pyfetch.py:79-94`；`router.js:97-105, 355-366, 395-437, 450-473`；`transport.js:223`。
- **问题**：无 ETag/Last-Modified/If-Range、无 Content-Range 校验；跨路/重启不续传；失败删除半成品；目标已存在时可能覆盖/拼接旧文件；sha 校验在哈希失败时被跳过；无大小校验（仅 node 200）、无 `size_only` 状态；git/yt-dlp 校验不完整；校验失败只是换路无策略。
- **差距**：方案 4.7 全部（资源标识一致性、唯一任务临时文件、原子重命名、安全降级、size_only、失败绝不 completed）。
- **建议**：任务级唯一临时文件 `tmp/<task_id>/download.part`；记录 ETag/Last-Modified/Content-Length 并用 If-Range + Content-Range 校验；取消/换路保留或按策略清理；校验独立为 verify 状态；sha256 缺失视为校验失败（或明确 unverified）；旧 `dest` 默认不覆盖（需显式 overwrite 或自动改名）。

### 5.8 方案 4.8 MCP 工具接口与 Token 优化（P0）

- **项目**：插件（当前非 MCP）
- **状态**：部分实现
- **当前**：已有 download/download_status/download_probe/download_baseline 四工具；返回多行文本；无 download_cancel；status 无 task_id/分页。
- **证据**：`dsh/index.js:675-952`；`formatProbeText` 812-834；`summaryText` 649-668；输出 schema 706-713 等。
- **问题**：不是 MCP；无取消/任务查询/结果获取；返回冗长且不含结构化 task_id/status/error_code；错误信息直接混入文本；工具输出 schema 无法携带新字段。
- **差距**：方案 4.8 的工具集（含 download_cancel）、status(task_id, 分页)、精简 JSON 示例、日志留本地。
- **建议**：保持四个旧工具；增加 `download_cancel`（及任务状态/结果获取能力，可扩展 status 参数或新工具需确认）；输出 schema 增加 `status, task_id, execution_mode, estimated_seconds, error_code, retryable, path, size, verified` 等字段；文本层只渲染摘要；若要做跨 Agent MCP，新增独立 MCP server 适配层而非改现有插件协议。

### 5.9 方案 4.9 下载面板升级（P1）

- **项目**：插件 client
- **状态**：部分实现
- **当前**：头部按钮 + 浮层面板；800ms 轮询；自动弹出；展示地址/路径/进度/字节/速度/阶段/路线/平均速度/失败原因/降级；拖动/复位。
- **证据**：`client/client.js:22, 173-225, 262-359, 479-530`。
- **问题**：无等待队列/已完成/失败分区；无 ETA、续传状态、校验结果；无暂停/恢复/取消/重试/优先级；无诊断；关闭面板不影响下载（已有）；依赖插件内存表（重启即失去运行中状态）；全局任务列表无会话隔离。
- **差距**：方案 4.9 全部。
- **建议**：改为消费 TaskService 的持久化任务视图；按钮按能力显示；新增字段由 API 提供；轮询改退避/事件（宿主支持时）。

### 5.10 方案 4.10 安全机制升级（P0）

- **项目**：双方
- **状态**：部分实现 / 存在风险（详 6.6）
- **当前**：权限天花板 + 白名单 + 路径 realpath + 重定向逐跳语法校验 + 部分 IPv4/IPv6 私网字面量拦截；扩展名不受信任（无扩展名判断，这点符合方案）。
- **证据**：`dsh/index.js:399-508`；`permission.js`；`guard.js:61-154`；`transport.js:85-129, 484-505, 563-571`。
- **问题**：无 DNS 解析/绑定（已实测绕过）；IPv6 `fe80::/10` 正则不全；NAT64/6to4/组播/保留段缺失；BITS 仍可能自行跟随重定向；路径 TOCTOU/覆盖/符号链接竞争；无下载大小/磁盘/并发/进程资源限制；凭据/URL 未脱敏；`pickWritableDir` 回退 tmpdir 越界；只读 probe/status 仍写系统临时目录；子进程树杀不彻底（内层超时）。
- **差距**：方案 4.10 全部（DNS Rebinding 绑定、逐跳 IP 校验、IPv4/IPv6 全段、路径安全、资源限制、凭据保护、进程树、归档安全）。
- **建议**：统一 `security/` 门面；见 IMPLEMENTATION-PLAN 第 11 节。

### 5.11 方案 4.11 诊断与日志（P1）

- **项目**：双方
- **状态**：部分实现
- **当前**：`download_status`（环境/权限/后端/基准/路径表）、`download_probe`（候选测速）、`history.jsonl`、`tasks.json`、进度文件。
- **证据**：`dsh/index.js:878-917, 836-876`；`router.js:28-35, 498-529`；`progress.js`。
- **问题**：无 `download_doctor`；无分级日志（ERROR/WARN/INFO/DEBUG）与 `task_id` 关联；无脱敏；`history.jsonl` 写入未读取；无诊断面板。
- **差距**：方案 4.11 全部。
- **建议**：在 TaskService 内建按 task_id 的结构化事件日志（JSONL，字段脱敏）；`download_doctor` 先做内部函数暴露在 status 诊断段，不新增 MCP 工具。

### 5.12 方案 4.12 测试、CI/CD 与兼容性（P0）

- **项目**：双方
- **状态**：部分实现 / 存在风险
- **当前**：见第 7 节测试盘点；全部现有测试本地通过；无 CI 配置文件；无覆盖率配置；契约测试缺内核时静默 skip exit 0。
- **证据**：`dsh-download-router/test-contract.mjs:24-28`；`download-router/test.mjs:42-58`；`test-e2e.mjs:92-112`；两仓库均无 `.github`/`.gitlab-ci.yml` 等（`find` 结果）。
- **问题**：与方案“CI 缺少内核必须失败”冲突；没有真实内核契约回归 CI；没有故障注入/本地可重复服务器矩阵；没有覆盖率门槛；4 个 CLI 冒烟在受沙箱下被跳过而非失败。
- **差距**：方案 4.12 全部。
- **建议**：新增 CI（或按现有发布流程增加脚本）在真实内核存在下跑契约；缺内核即 exit 1；增加本地 HTTP 测试矩阵与故障注入；保留现有 skip 语义但单独标记；补测试映射（见 FILE-CHANGE-MAP）。

### 5.13 方案 2.1/2.2 版本化接口契约与兼容（P0）

- **项目**：双方
- **状态**：未实现 / 部分实现
- **当前**：插件 `engines.dsh: ^0.3.0-rc.1`，内核 `engines.node >=18`；插件不读内核版本；CLI 结果 JSON 无版本字段；status 仅展示 `download-router <version>`（`dsh/index.js:898`，`bin/dl.js:139-140`）。
- **证据**：`package.json` 两处；`dsh/index.js:557-637, 893-895`；无 version/contract 字段。
- **问题**：无版本兼容矩阵；无启动检查；不兼容内核不会被发现，可能运行期报错；无契约 schema。
- **差距**：方案 2.1/2.2 全部。
- **建议**：CLI 增加 `--capabilities`/`capabilities` 与 `contractVersion`；插件启动与每次调用前校验范围；发布记录兼容矩阵；CI 契约失败即红。

### 5.14 方案第 5 节推荐任务生命周期

- **状态**：部分实现（安全校验→classify→plan→probe→阈值选择→download→可选 sha→返回）；缺 inspect/source 识别、estimate、policy、队列、verify 阶段、完成通知/退避查询。
- **证据**：`router.js:161-496`；`dsh/index.js:716-808`。

### 5.15 方案第 8 节暂缓功能

- 不适用/未实现（均尚未开工）：AI 选线路（当前实际由内核选；只有 `special` 由 AI 选）、AI 读测速日志（`download_probe` 把整表给模型）、复杂 UI、自动解压、P2P/BT、云端代理、复杂 ML、每来源一个工具。当前均保持“未开工”，与方案一致，无需动作。

### 5.16 方案第 9 节 ADR 摘要逐条核对

| ADR | 状态 | 证据/说明 |
| --- | --- | --- |
| 1 AI 判断是否下载、系统决定如何下载 | 部分实现 | 系统决定线路，但来源/特殊路径需 AI 传 `special` |
| 2 Agent 默认只用 download 入口 | 已实现 | 4 工具中只有 download 执行；状态/探测为可选工具 |
| 3 插件接入/来源协调/权限/任务；内核执行调度 | 部分实现 | 插件无任务管理/来源协调；内核有执行调度；权限两边各算一份 |
| 4 同步异步共享 task ID/执行器/临时文件 | 未实现 | 只有同步；内部 id 不返回 |
| 5 分流依据预测耗时/置信度/等待预算 | 未实现 | 无预测 |
| 6 后台任务脱离 MCP 请求生命周期并持久化 | 未实现 | 工具调用内同步等待；`tasks.json` 仅历史 |
| 7 任务查询跨调用/跨会话（授权范围内） | 未实现 | 只有全局面板 GET 接口，无工具查询/会话隔离 |
| 8 详细日志本地、默认返回精简 | 部分实现 | 尝试/路线/警告随返回文本；无结构化摘要 |
| 9 所有适配器共用统一安全策略 | 部分实现 | 单一 guard 被所有传输栈调用，但 DNS/绑定/BITS 缺陷且特殊路径绕过部分流程 |
| 10 插件与内核独立发布、版本化契约与 CI | 未实现 | 无版本检查/兼容矩阵/CI；契约测试缺内核静默 skip |

---

## 6. 重点架构问题深入分析

### 6.1 同步与异步任务机制（当前不存在）

- **现状**：`download` 工具 execute 内 `await runCli(...)`（`dsh/index.js:775`），CLI 是短生命周期进程；内核 `fetchToFile` 用 `await` 串行走候选；没有任何地方可让任务“脱离调用继续存活”。唯一保留下来的是内核 CLI 是独立进程（Windows 上父进程退出不会自动杀它），但这属于进程语义而非设计能力：插件退出后无人读进度、无人更新任务表、无人收结果（结果写进临时结果文件，正常路径在 `runCli finish` 读取后会删掉——若父进程被杀则 `tmp/cfg-*.json/res-*.json` 遗留且无人读取）。
- **逐项验证（任务书 5.1）**：
  1. 同步转后台是否保留原 task_id？—— **无转后台机制**；任务 id 甚至未返回给模型。
  2. 保留已有进度？—— 进度只在插件内存表 + 临时进度文件（下载结束即删）；无持久进度。
  3. 保留临时文件？—— 内核用 `dest.part`，但插件/内核退出或失败清理会删除；无任务专属临时路径。
  4. 是否会重新发起下载？—— 目前无机制；若未来在插件层“重发工具调用”，必然重新发起（因为内核无任务 id 可续）。
  5. 是否会重复创建下载进程？—— 目前一次调用一个 CLI；若为了转后台再 spawn 一个 CLI，会变成两个执行器同时写同一 `dest.part`（无锁），必然冲突。
  6. 两个执行器同时操作同一任务？—— 无锁/无租约，完全可能（并发工具调用或重启恢复）。
  7. 转换过程丢失任务状态？—— 状态仅在内存与每完成写一次的 `tasks.json`；无原子状态机。
- **结论**：现有实现**无法安全完成**同步转后台与恢复。需要按 IMPLEMENTATION-PLAN 第 5–7 节重构为：持久化 Task + 单一执行器（worker，任务锁/租约）+ 同步只是调用方等待 Task 完成事件（带预算）；预算到期工具返回同一 task_id，worker 继续，不重启进程、不改临时文件路径。

### 6.2 下载耗时预测（方案 4.3）

- **现状**：无任何预测/ETA/置信度代码；进度速度仅是 0.6/0.4 EWMA 用于显示（`progress.js:139-141`）。
- **数据可得性**：探针给出每条候选 `kbps/ms/total`；`runBaseline` 给每模式每类别的 kbps；任务完成有 `ms/kbps/bytes/route`（history.jsonl 有写入）；可采集这些数据作为冷启动与后续 EWMA 样本。
- **建议方案要点**（详见 IMPLEMENTATION-PLAN 第 8 节）：
  - 预测维度分组键至少 `domain + route(stack+proxy) + mode + adapter`；当前只有 `route|类别` 基准，需扩展。
  - `T_download = S_remaining / V_effective`，`T_total = T_init + T_download + T_verify + T_retry_expected`。
  - `S_remaining = total - bytes_downloaded`（total 未知时用已观察吞吐与探测 total；仍未知则低置信度）。
  - `V_effective`：当前任务滑动窗口速度 EWMA 与历史 EWMA 的加权融合；初始用本次探测 kbps；按域名/线路/代理分组；`V_t = α·v_t + (1−α)·V_(t−1)`，α 取 0.2–0.3 需离线校准。
  - `T_init`：本次探测耗时里可提取的连接延迟 + 历史启动开销；`T_verify`：仅当需要校验时按 sha256 吞吐历史估算（读盘 + 哈希），当前 `fetchToFile` 总是算 sha256，重构后应把校验独立为可预测步骤；`T_retry_expected`：按分组历史失败率 × 单次尝试平均耗时估算。
  - 置信度：样本数、速度变异系数（标准差/均值）、total 是否已知、是否刚发生换线；给出 0–1 数值或 low/medium/high。
  - 初始阈值：预计 ≤15s 且置信度足够→sync；15–45s 弹性（结合等待预算与置信度）；>45s→background；无法可靠预测→短探测后仍不确定则 background。阈值、置信度下限、等待预算全部配置化。
  - 动态重预测：worker 每 N 秒（或每收到新进度样本）重算，更新任务记录 `prediction.remaining_seconds/confidence`；当 ETA 偏离初始预测超过配置比例时写事件，不改 task_id。
  - 同步等待决策只影响“等多久”，不改变任务执行方式；工具等待预算必须小于宿主工具超时上限（需要把 `download` 工具 timeoutMs 与 waitBudgetMs 配置上限对齐，且参数不可超过它）。
  - 验收：用历史/回放数据统计 P50/P90 误差、误超时率、不必要后台化率（方案目标 ≤20% 误差中位数 / ≥90% 分流准确率需真实数据校准，当前无法给数值）。

### 6.3 后台任务持久化与恢复（方案 4.4）

- **现状**：见 6.1；`tasks.json` 最多 30 条，仅插件层历史；内核无任务状态；`history.jsonl` 只写不读。
- **是否需要 SQLite**：分析如下（决策项，需你确认）：
  - 需要的能力：多字段任务状态、原子状态转换、并发 worker/恢复锁、查询列表/按 id、保留期清理、attempt/事件轨迹、路由统计聚合。
  - 选项 A（零依赖，兼容 Node >=18）：每任务一个状态 JSON 文件（`<dataDir>/tasks/<task_id>.json`，写临时+fsync+rename 原子替换）+ 每任务锁目录/独占锁文件（`task.lock` 带 pid/hostname/心跳租约）+ 追加式事件 JSONL。单机单写者场景足够；查询靠文件扫描（任务量小，30 天/几百到几千条可接受）；实现与迁移成本低，不改变依赖声明。
  - 选项 B（SQLite）：单文件事务、索引查询、并发读好；但引入依赖或要求运行时支持 `node:sqlite`（Node 22.5+ 内置，Node 18 不支持；插件当前要求 node>=18，而 DSH 自带运行时版本需确认）。若走 SQLite：建议 `better-sqlite3` 作为可选依赖或提升 engines.node 到带 node:sqlite 的版本（破坏旧 Node 18 兼容）。
  - **推荐**：Phase 1 用选项 A（保持零依赖与 Node>=18 兼容），把存储抽象成 `TaskStore` 接口；当出现多 worker 并发写、复杂查询或任务量上万时再切 SQLite（接口不变，迁移脚本读取旧 JSON）。若你希望从一开始就用 SQLite，需要同意升级 Node 基线/引入依赖，这属于兼容性决策。
- **恢复流程设计**：见 IMPLEMENTATION-PLAN 第 9 节（扫描未终结任务 → 检查 lease/心跳/进程是否存活 → 获取任务锁 → 校验临时文件、长度、目标安全 → 重新探测远端 ETag/Last-Modified/Content-Range → 安全续传或标记为需重新开始 → 失败给明确错误状态）。**严禁只把 running 改成 failed 就宣称恢复**。

### 6.4 线路调度升级（方案 4.5）

- **现状**：见 4.4 节表格；无域名级历史、无评分、无熔断。
- **建议**：`lib/routeStats.js` 以 `(domain, routeId, proxyState, adapter, mode)` 为键维护内存 + 持久化统计：探针 kbps 样本、下载实际 kbps 样本、成功/失败计数、失败类型、连接/首字节延迟、中止率；EWMA 更新，时间衰减（例如 7 天半衰）。评分 `Score_i = wV·V_norm + wR·R + wS·S + wL·L + wH·H`，默认权重 0.35/0.20/0.20/0.15/0.10 可配置；所有分量归一化 0–1。熔断：连续 N 次失败（或窗口失败率阈值）→ 冷却 T 秒 → 半开单次试探成功恢复、失败延长冷却；熔断只针对该域名×线路键，不影响其他域名或同代理其他线路。切换：保留现有 tier 作为安全底线与首选分组（legacy 兼容），smart 模式在同 tier 内按评分排序并可跨 tier 提前选高分（需开关）；下载中若持续低速（如 15s 窗口有效速度 < 预测的 X%）才考虑换线，且必须按资源身份（ETag/Last-Modified/长度/Range）验证可续接，否则先停旧线、清理、再重新下载，绝不拼接不同内容。写入：每次 probe、每次 attempt、最终选择与预测/实际对比写入 task 事件与 routeStats 持久化。**默认保持 legacy 行为**，通过配置 `scheduler.mode: legacy|smart` 灰度，避免破坏现有用户。

### 6.5 不同下载来源适配（方案 4.2/4.6）

| 来源 | 现状（源码证据） | 建议 |
| --- | --- | --- |
| 普通 HTTP/HTTPS | 已有：多栈 probe/fetch、镜像、逐跳重定向（`transport.js`/`router.js`） | 保持为 HttpAdapter，补齐 Range/ETag/If-Range/长度校验、唯一临时文件 |
| GitHub Release | 仅镜像改写 `github.com/.../releases/download/` → ghfast/gh-proxy/ghproxy（`routes.js:135-151`）；无 API 识别/校验值 | 专用 GitHubAdapter：识别 release 资产，优先原始 URL，镜像仅作候选；解析 release API 的 size/digest（需网络/认证边界），保留原 URL 兜底 |
| GitHub 仓库 | 仅显式 `special=git` 才 clone；失败落入 HTTP；无 archive 选项 | 来源识别判断“仓库意图”：clone → GitAdapter（目录、commit、可 fetch 更新工作树），archive → HttpAdapter；两者不互相替代；修特殊路径失败回落 |
| 视频页面 | 仅显式 `special=ytdlp`；失败落入 HTTP 把页面 HTML 当成功 | YtdlpAdapter：自动识别已知站点（需谨慎：页面可能是普通 HTML 文件），明确失败即失败；格式/恢复/清理能力声明；cookie 安全 |
| Hugging Face | 镜像改写 `huggingface.co` → hf-mirror（`routes.js:153-154`）；无 LFS/元数据校验 | HfAdapter：resolve 路径、元数据/ETag/大小/SHA（LFS oid）、大文件分片策略（可选）；镜像候选 |
| npm / PyPI | npm registry.host 改写 npmmirror（155-156）；PyPI 明确不改写 | PackageRegistryAdapter：解析包名/版本到 tarball/wheel URL（不抓网页），校验 integrity/shasum；保持包管理器语义 |
| Google Drive | 无任何实现 | 后期专用适配器；处理确认页/授权边界，不绕过登录；当前标记未实现 |

### 6.6 安全审计（方案 4.10）

| 项 | 现状与证据 | 风险 | 建议 |
| --- | --- | --- | --- |
| SSRF 主机名/DNS | `validateTarget` 仅语法检查（`guard.js:61-102`）；本地实测 `localtest.me`（解析 127.0.0.1）返回 ok | 高：域名为内网/环回即绕过 | 解析所有 A/AAAA；默认禁止解析到私网/环回/链路本地/保留/组播；连接时绑定已校验 IP（Node 自定义 lookup / curl --resolve 等），防 rebinding |
| DNS Rebinding | 无任何 IP 绑定（同上；`follow` 每次请求重新解析） | 高 | 校验时解析并固定 IP 用于连接，或建连后校验 `socket.remoteAddress`；对不支持绑定的栈做降级/禁用 |
| IPv4 私网/保留 | 覆盖 127/8、0/8、10/8、169.254/16、172.16/12、192.168/16、100.64/10（`guard.js:34-43`） | 中：缺 198.18.0.0/15、192.0.0.0/24、198.51.100/24、203.0.113/24、224/4、240/4、255.255.255.255 | 用 CIDR 表/库完整覆盖；测试逐段 |
| IPv6 | `::1`、`fe80:` 前缀、fc/fd、::、IPv4-mapped（十六进制/点分）已覆盖（`guard.js:84-99`） | 高：`fe80::/10` 不止 fe80:（fe90:: 等漏）；无 NAT64 64:ff9b::/96、6to4 2002::/16、Teredo 2001::/32、未指定/组播等 | 用 ipaddr 解析并按 CIDR 列表完整匹配 |
| 重定向 | node/curl/python/wget/aria2/iwr 均有语法级逐跳/预解析（`transport.js:85-129, 300-366, 261-278, 563-571`） | 高：仅语法；BITS `Start-BitsTransfer` 无法禁用自动重定向（`transport.js:484-505`）→ 预处理后仍可能被重定向 | 每跳都做 DNS/IP 校验与绑定；BITS 在能验证连接目标前不纳入自动兜底或禁用其重定向路径；限制重定向次数/协议/方法 |
| 下载目录白名单 | 插件 `buildRuntime` + 内核 `permission/writability/validateDest`，真实路径解析（`paths.js:16-31`；`guard.js:121-137`） | 中：内核 `pickWritableDir` 可落系统 tmp（`config.js:186-198`）；数据目录/临时文件不在白名单时仍写系统 tmp（`config.js:200-202` 等）；只读 probe/status 也写 tmp | 临时文件/数据目录也必须在最终允许根内（或明确受控的会话私有 tmp 且计入权限）；read-only 真正零写（status/probe 的临时文件改内存/允许根）；统一一份权限计算 |
| 路径穿越/符号链接 | `realResolve` 逐级 realpath + `isUnder`（`paths.js:16-43`） | 中：校验到写入之间存在 TOCTOU；无 `O_NOFOLLOW`/独占打开；可被替换为符号链接 | 在允许根目录内以独占/安全打开创建最终文件，写前复核祖先真实路径；禁止跟随符号链接写；对已存在目标做策略检查 |
| 文件覆盖 | node rename 覆盖已存在 dest（`transport.js:224`）；wget `--continue -O dest` 直接写（387-398）；无 overwrite 参数（除 CLI 隐式行为） | 中：静默覆盖用户文件；wget 可能把旧内容拼接 | 默认 no-clobber（存在则自动改名或报错）；显式 overwrite=true 才替换；用任务专属临时文件 + 原子替换；不接受外部预置 `.part` 除非任务元数据匹配 |
| 子进程安全 | 参数数组传递（无 shell 拼接）；PS 命令单引号转义（`transport.js:443-450, 464-471, 489-499`）；工具路径由配置/探测决定 | 中：代理 URL/凭据进 argv；`special` 的 `cmd` 来自配置（预期）；内层超时仅杀直接子进程（`detect.js:72-75`，`special.js:17`）；.cmd/.bat 以 shell:false spawn 在 Node 18+ 可能 EINVAL | 凭据不落 argv（环境变量/受限权限临时配置）；超时/取消用进程树终止；校验工具路径；支持 .cmd shim 显式 shell 或解析 |
| 资源限制 | 仅总时间预算（`router.js:201-205`）与探测并发；无最大文件大小/磁盘剩余/并发任务数/同域并发；插件工具超时 15min 固定但参数无上限（`dsh/index.js:715, 765`） | 高：磁盘写满/大量并发/超长任务 | 加 maxBytes、minFreeBytes、全局任务并发、同域并发、单任务取消/超时、重定向上限、probe 上限；参数上限收紧 |
| 凭据/敏感信息脱敏 | `tasks.json`、`history.jsonl`、面板、返回文本保存/展示完整 URL 与 dest；代理 URL 进 curl/wget/aria2/git 参数（`dsh/index.js:726-730`，`router.js:33`，`transport.js:310, 346, 376, 391, 411, 427`，`special.js:27, 41, 48`） | 高：token/cookie/代理凭据进入磁盘历史、日志、UI、进程命令行；跨域重定向未处理 Authorization（当前 header 只传 Range/UA，风险较低但需保持） | URL query/userinfo 脱敏入库与展示；日志脱敏；代理凭据不放 argv；cookie 文件权限校验；跨域重定向拒绝携带凭据 header；明确禁止把敏感参数写入结果文本 |
| 临时文件清理 | 见 4.17；`pyCall` 解析失败不清 req/res（`transport.js:252-258`）；special 失败产物不清理；`runToFiles` out/err 超时/异常路径可能残留（finish 有清理但 child 不退出时 hardTimer 后 finish 清理 out/err；子进程仍可能写已删除文件句柄） | 中 | 统一 Task temp 目录按 task_id 管理，结束/取消/启动时清理孤儿；定期清理；权限限制目录 |
| 归档安全 | 当前无自动解压 | 低（未实现） | 若未来加解压，须防 Zip Slip/压缩炸弹/符号链接 |
| 权限天花板不可被参数提高 | 实测/单测覆盖：配置文件 permission 被删、参数 mode 只收不放、read-only 拒绝（`config.js:153-165`，`permission.js`，`test.mjs` 多例） | 已较扎实；需保持 | 重构时把 `security/`、`permission` 作为唯一入口，所有适配器强制经过；契约测试扩展 |

---

## 7. 测试盘点（实际执行结果）

| 测试套件 | 命令 | 结果 | 覆盖内容 | 未覆盖/问题 |
| --- | --- | --- | --- | --- |
| 内核单测 | `node download-router/test.mjs` | 60 passed, 0 failed, 4 skipped | classify/planRoutes/routeUsable/镜像、judgeProbe/rank/floor/cleanup、config、权限/白名单、guard 字面量 URL/重定向/路径、baseline 只读与写盘、progress 的节流/合并、BITS 路由判定、parseArgs | 4 个 CLI 子进程测试因沙箱管道 EPERM 被 skip（非通过）；无真实传输（python/curl/wget/aria2/iwr/bits）、无 DNS、无续传、无并发；runBaseline 网络分支未测 |
| 内核 e2e | `node download-router/test-e2e.mjs` | 6 passed, 0 failed | 本地 127.0.0.1 HTTP 服务器 + 注入 fake env（**仅 node-direct**）：正常下载、sha256 正确/错误、两跳重定向、截断清理、超时预算清理 | 未覆盖多路降级、special yt-dlp/git、python/curl/wget/aria2/iwr/bits、真实重定向到私网、续传/恢复、并发同目标 |
| 插件单测 | `node dsh-download-router/test.mjs` | 35 passed, 0 failed | 权限策略/白名单/destDir/dataDir、任务注册表、hydrate、history 读写、apply 注册四工具、probe 文本格式 | 未执行任何工具 `execute`（download/status/probe/baseline 的真实流程）、无 CLI 子进程、无权限服务注入、无 `tasks.json` 与内核联调 |
| 插件 client | `node dsh-download-router/test-client.mjs` | 5 passed, 0 failed | vm 桩：模块注册、slots、轮询 fetch 调用、组件渲染不抛错 | 桩不执行 React 副作用/定时器业务语义，未验证自动打开、布局、错误态、800ms 轮询细节 |
| 插件契约 | `node dsh-download-router/test-contract.mjs` | 12 passed, 0 failed | 同一 policy+config 下插件 buildRuntime 与内核 resolveConfig 的 mode/allowedDestRoots/dataDir/destDir 一致（12 场景） | **找不到内核时静默 skip 并 exit 0**（24-28 行），与方案要求相反；未覆盖实际 CLI 环境变量传递/运行时权限失败路径 |
| 覆盖率 | 仓库无 coverage 脚本/阈值；本次尝试 V8 采集无法得到可靠行覆盖率数字 | — | — | 结论性判断依据测试源码：传输栈除 node 外无任何执行路径测试；特殊路径、恢复、安全 DNS 全无测试 |

**结论**：现有测试全绿只证明“已写的那部分逻辑/单栈流程”正确；不能支撑“多路可用、续传可靠、安全完整”的结论。重构每个阶段必须补对应测试与真实内核契约，且缺内核/缺依赖时 CI 必须失败。

---

## 8. 已实现 / 部分实现 / 未实现汇总

**已实现（有完整实现+调用路径）**
- 4 个工具可用（DSH 原生注册，非 MCP）；统一 `download` 执行入口。
- 多路径候选探测与降级：13 条路径表、node/python/curl/wget/aria2/iwr/bits 传输栈、镜像候选、探针阈值（failRatio）、同层速度排序、floorRatio 降级、BITS 兜底。
- 权限天花板（宿主 > 参数/配置）与目录白名单、路径 realpath 防穿越、基础 SSRF 字面量拦截、重定向逐跳语法校验。
- 可选 sha256 校验（成功路径；不匹配换路/删除坏文件）；node 200 的 Content-Length 长度校验。
- 基准测速（按 full/sandbox 分档，24h/模式/代理变化过期）；历史 `history.jsonl`（写入）。
- 进度上报文件（节流）、插件任务表与面板（800ms 轮询、自动弹出、拖动/复位）、最近 30 条任务历史持久化与重启后“中断失败”标记。
- 基本单测/本地 e2e/契约测试（52 + 66 项，均通过，但覆盖有限）。

**部分实现（有相关代码，功能不完整/未闭环）**
- 来源适配：仅静态分类 + 显式 special + 少量镜像；特殊失败还会回落 HTTP。
- 线路调度：探针+基准阈值+速度排序；无综合评分/历史成功率/稳定性/域名记忆/熔断/下载中换线。
- 断点续传：仅 node 206 就地追加、wget --continue；无资源标识校验；跨路/跨进程会被清理。
- 重试：仅个别栈内部重试（wget/aria2 3 次）；无错误分类/退避/配置化。
- 完整性：sha256 可选且 r.sha256 缺失时静默跳过；无大小一致性（除 node 200）；git 无校验。
- 任务/历史：内存表 + tasks.json 30 条 + history.jsonl；仅历史非任务管理，无恢复。
- 适配器体系：有传输栈分发表，但无统一 Adapter 接口/能力声明。
- 面板、诊断、契约测试：已有基础，距离方案目标远。
- 版本兼容：engines.dsh 有；无内核版本检查/契约版本/兼容矩阵/CI。

**未实现（无实际实现）**
- MCP server / MCP 协议接入（当前只是 DSH 原生插件）。
- 后台任务执行器、任务队列、并发控制、任务锁/租约、取消、任务状态查询/结果获取工具、唯一持久 task_id 返回、同步转后台、重启恢复、恢复中断状态机、SQLite/任务存储。
- 速度预测、耗时预测、置信度、动态重估、同步/异步分流。
- 综合线路评分、成功率/稳定性统计、域名级线路记忆、熔断/半开、预测与实际对比记录。
- ETag/Last-Modified/If-Range/Content-Range 一致性校验；任务专属临时文件；原子重命名（仅 node/python 有 rename 到最终名但非任务唯一）；size_only 状态。
- 下载大小/磁盘剩余/全局并发/同域并发限制。
- DNS 解析与 IP 绑定防 SSRF/rebinding；完整 IPv6/IPv4 特殊段；凭据脱敏；BITS 重定向限制。
- 结构化日志/脱敏/download_doctor；通知/退避查询；MCP 结果精简 JSON；CI/覆盖率门槛/兼容矩阵。

**不适用/当前不需做**
- 方案第 8 节暂缓项（复杂 ML、P2P/BT、云端代理、自动解压、每来源一个 MCP 工具等）：均未开工，维持暂缓。

---

## 9. 兼容性问题清单

1. **包名 vs 仓库名**：npm 包 `dsh-multiroute-dl`，仓库目录 `dsh-download-router`，内核包 `multiroute-dl` 但仓库目录 `download-router`；`cordis.patch.yml` 的 `name` 必须写 `dsh-multiroute-dl`（文档与 1.0.3 修复均强调），任何重命名/移动会破坏解析。
2. **并列目录隐式依赖**：插件 `package.json` 声明 `multiroute-dl ^1.0.5`，但本机没有安装到 `node_modules`，实际靠 `../download-router` 找到；独立发布/安装时若缺依赖，`resolveCli` 返回 null，工具注册仍在但所有调用返回“找不到 CLI”；无启动期版本校验。
3. **权限策略双实现**：插件 `buildRuntime`（含过期白名单特例）与内核 `resolveConfig/writeRoots`（无该特例）重复计算；靠 12 条契约测试人工约束，契约测试缺内核静默 skip；重构不得破坏 `DSH_PERMISSION_MODE/DSH_WORKSPACE_ROOT/DL_HOST_MODE/DL_HOST_ROOTS/DL_ALLOWED_DEST_ROOTS` 环境变量兼容。
4. **参数名/单位陷阱**：`mode` 在现有实现表示资源访问模式 `auto|sandbox|full`，不是同步/异步；`timeoutMs` 是毫秒，方案示例的 `timeout: 120` 是秒；`checksum` 与现有 `sha256` 名称不同；`download` 的 `special` 值 `ytdlp|git`。必须新增字段并兼容旧字段，不得复用/改义。
5. **工具返回 schema**：现有 `download` 输出 schema 为 `{text, ok, path}`（`additionalProperties:false`），新增 `task_id/status/error_code` 等需要扩展 schema；文本结果当前被外层模型依赖，应保留摘要文本并新增结构化字段，避免破坏现有调用方。
6. **数据目录与历史路径**：插件 hydrate 候选列表、内核 `resolveConfig` 的 dataDir 搬迁规则、`pickWritableDir` 退到 `tmpdir()` 三处不一致（`dsh/index.js:251-260` vs `config.js:168-179, 186-198`）；重构存储时需统一并迁移旧 `tasks.json`/`baseline.*.json`/`history.jsonl`（读取兼容，不删除）。
7. **配置键**：插件 `cordis.patch.yml` 默认配置、内核 `defaultConfig`、环境变量 `DL_*` 三层覆盖；新增配置需有默认值、不覆盖用户配置、不改旧键语义；`shards/shardThresholdBytes` 是无效旧键，保留不生效，标注 deprecated。
8. **工具数量/名称**：现有四工具名称与语义被插件测试断言（`test.mjs:382-394`）；新增取消/查询工具或扩展 `download_status` 参数必须保持旧调用兼容（无参 status 仍返回系统状态）。
9. **client 半边**：`client/client.js` 通过 `window.__ModuleLoader__` 与 slots 名称/order 注册；按 README 升级后需重启 DSH 宿主才加载新 client（client-modules 负面缓存）；修改面板 API 字段需保持旧字段或同源接口向后兼容；面板的 `/api/download-router/tasks` 响应字段（ok/tasks/active/now）应保留。
10. **版本兼容**：插件 `engines.dsh ^0.3.0-rc.1`、`engines.node >=18`、内核 node>=18；若引入 SQLite 内置模块需提升 Node 基线或引入原生依赖 → 与“兼容现有用户配置/环境”冲突，需决策；DSH 版本升级时 `engines.dsh` 预先写死会在正式版拒绝加载（操作手册第七条已记录同类问题），需在实施阶段评估。
11. **README 与实现不一致（不能当实现）**：插件 README 写“多线程分片下载默认关着”（实际 aria2 固定 `-x 4 -s 4`，另有未实现的 shards 配置）；内核 README 写“只读会话一个字节都不落盘（连探一下能不能写的临时文件都不建）”（实际 `--status/--probe` 的 `runToFiles/detectAll/pyCall/probe` 会写系统临时目录）；插件 README 说任务历史“上次未完成标记为已中断”（属实，但不是恢复）；内核 README 说“所有传输栈都做重定向逐跳校验...BITS 也会先校验最终地址”（BITS 仍可能自行跟随重定向）。实施时以源码为准并同步修正文档。

---

## 10. 总体审计结论

两个项目在“单任务、同步、单机、DSH 会话内”的可用路径上已经能工作：权限天花板、多路径探测与降级、可选 sha256、进度面板与基础测试都是真实实现，且当前 52+66 项测试全部通过。但**方案文档描述的核心目标仍基本处于未实现状态**：没有 MCP 服务、没有后台任务、没有持久化任务生命周期与恢复、没有耗时预测与同步/异步分流、没有任务取消/查询/结果获取、没有综合线路调度与域名记忆、续传与完整性校验只有局部且不安全的雏形、安全层缺 DNS/IP 绑定与凭据保护。另外发现两处高优先级正确性缺陷（special 失败回落 HTTP 被当成功、resume 无资源身份校验/覆盖旧文件）与一处已实测的 SSRF 绕过（DNS 名称指向回环通过 URL 校验）。

**推荐实施顺序**（详见 IMPLEMENTATION-PLAN）：
1. 先写 4 份设计文档（ARCHITECTURE / TASK-LIFECYCLE / PREDICTION-ENGINE / API-CONTRACT）并冻结兼容边界（参数命名、CLI JSON 契约、状态机）。
2. 修正确性缺陷与安全门面（special 失败回落、DNS/IP 绑定、续传资源校验、临时文件/覆盖策略）——这些是任何新任务架构的地基，且应伴随回归测试。
3. Phase 1 核心架构：TaskService + 持久化任务存储 + 独立 worker + 唯一 task_id + 同步/后台共享同一任务 + 取消/状态/结果 + 恢复；同时引入可解释的耗时预测与分流（阈值可配置，默认先小步）。
4. Phase 2 下载性能：路由统计与 smart 调度（legacy 默认兼容）、熔断、域名记忆、下载中换线、可靠续传/重试/校验、来源适配器接口与 HTTP/GitHub/Git/yt-dlp/HF/npm/PyPI 适配。
5. Phase 3 Agent 产品化：精简结构化返回、任务查询/取消/结果、面板任务视图/操作/诊断、退避查询或宿主通知。
6. Phase 4 生态：更多来源、独立 MCP 接入层/CLI/SDK（当前不假设 MCP 推送能力）。

**需要你确认的决策点**：
- D1：是否接受“当前不是 MCP，新增独立 MCP 适配层作为以后/并行交付”的定位修正？
- D2：任务持久化先用零依赖文件方案（JSON+锁/租约，Node>=18 兼容），还是直接 SQLite（需提升 Node 基线或引入原生依赖）？
- D3：后台 worker 的生命周期：独立常驻/按需 detached 进程（跨 DSH 宿主重启仍运行）vs 绑定宿主进程（重启即中断、仅做恢复）；是否允许脱离宿主继续后台下载（涉及安全与用户预期）。
- D4：新参数命名与兼容别名（`executionMode` 新增；`waitBudgetMs` 单位；`checksum` 作为 `sha256` 别名；`timeoutMs` 保持毫秒）。
- D5：是否允许默认行为变化：目标文件已存在默认拒绝覆盖、默认校验策略（仅用户要求时校验 vs 总是校验）、调度是否默认切 smart 还是 legacy 开关灰度。
- D6：是否允许把内核 Node 引擎基线从 >=18 提升（仅当选择 node:sqlite 或新语法时）。
- D7：是否同意把 `lib/index.legacy.js` 等死代码/未实现配置键标记 deprecated 并在后续版本删除（本次不删）。

（完）
