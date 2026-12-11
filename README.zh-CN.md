# dsh-download-router

[English](README.md) · **简体中文**

把 [download-router](https://github.com/Elgwia-dsh/download-router) 接进 DeepSeek Harness 的一个小插件。

它自己不会下载，只是给 AI 多开三个工具，然后把活交给那个调度器——真正的挑路、测速、重试都在调度器里跑，不占用 AI 的推理，也不烧 token。

这个仓库是 **DSH 插件**；下载器本身在 `download-router` 那个仓库。

## 多出来的三个工具

| 工具 | 怎么用 | 干什么 |
| --- | --- | --- |
| `download` | 给个链接，可选存哪、校验值、超时、模式 | 挑一条最好的路把它下下来 |
| `download_status` | 不用参数 | 看看当前是什么模式、代理通不通、哪几条路能用、上次测速多少 |
| `download_baseline` | 可选指定模式 | 重新量一遍所有路的速度 |

`download` 还有个 `special` 参数，填 `ytdlp` 下视频、填 `git` 拉仓库。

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

**结果用文件传，不用管道。** 在受限的沙箱里，Windows 上开管道会报 `EPERM`。所以插件把请求写成临时文件，让命令行的输入输出全部丢掉，再从另一个文件读结果。顺带的好处：下载再久，也不会卡住插件的其他工作。

**配置是翻译，不是照搬。** 你在 profile 里配的下载目录、数据目录、代理，插件会写进一份一次性的 JSON 传给调度器——不会去改调度器自己的配置文件。

## 它怎么找到调度器

按这个顺序找，找到就停：

1. 环境变量 `DL_ROUTER_CLI`（直接指到 `bin/dl.js`）
2. `node_modules/download-router`（正常安装的情况）
3. 旁边的 `../download-router` 目录（两个仓库并排放）

第三条是给开发用的：两个文件夹放一起就能跑，不用先发包。

## 怎么装

**A. 从 npm 装（最简单）**

```bash
npm i -g dsh-multiroute-dl
```

下载器（npm 包 `multiroute-dl`）会作为依赖一起装上。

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
  name: 'dsh-download-router'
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

空值不会被传下去：比如 `destDir` 留空，传个空字符串过去反而会把下载器的默认值覆盖掉，所以插件直接丢掉。

### 安全闸怎么配

插件会把这几项一起传给调度器（`lib/guard.js` 执行校验）：

- `security.allowedDestRoots`：允许写入的根目录。**不配**也会自动放进 `destDir` 和宿主工作目录，别的路径一律拒。
- `security.allowPrivateHosts`：默认 `false`，即 `localhost`、内网段、`169.254/16` 这类地址一律拒绝（防 SSRF）。要下内网资源才需要打开。

```yaml
    security:
      allowPrivateHosts: false
      allowedDestRoots:
        - 'D:/downloads'
```

代理也默认沿用宿主环境里的 `HTTPS_PROXY`/`HTTP_PROXY`，没配才退回本机 7890；拉起的子进程会继承同一套环境变量与允许目录。

### 跟随 DSH 会话的权限模式

插件读宿主注入的 `DSH_PERMISSION_MODE`：

| 会话模式 | 允许写入 | 传给内核 |
| --- | --- | --- |
| `workspace-write`（默认） | 只允许工作区；`destDir` 落在工作区外会被忽略 | `mode=sandbox` |
| `danger-full-access` | 放宽到配置的白名单（仍不是任意路径） | `mode=full` |

也就是说：受限会话里它不会写到工作区以外，完整权限下也只按你配的白名单写。

## 需要什么

- Node 18 以上
- `download-router` 这个包（作为依赖装，或者放旁边）
- 至少一条能用的下载路——Node 自带的就够
- python、curl、wget、aria2c、yt-dlp、git 全都可以没有

## 它做不到的

- 沙箱里 curl、PowerShell、BITS 用不了（系统 TLS 拿不到凭证），这是权限限制。
- 多线程分片下载默认关着。
- 结果要经过临时文件，所以数据目录得能写；写不了时下载器会自动换到系统临时目录。

## License

MIT