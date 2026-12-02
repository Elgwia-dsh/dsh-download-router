# dsh-download-router

[English](README.md) · **简体中文**

[download-router](https://github.com/Elgwia-dsh/download-router) 的 DeepSeek Harness 适配层。它只做三件事：注册工具、翻译参数、把结果读回来——调度决策全部交给独立的 CLI，所以路由过程不消耗模型 token。

这个仓库是 **DSH 插件**；调度器本身在 `download-router` 包里。

## 它提供什么

| 工具 | 参数 | 作用 |
| --- | --- | --- |
| `download` | `url`、`dest?`、`sha256?`、`timeoutMs?`、`mode?`、`special?`、`refreshBaseline?` | 通过当前最优路径下载一个 URL |
| `download_status` | — | 当前模式、代理、后端可用性、基准、路径表 |
| `download_baseline` | `mode?` | 重测当前环境下所有路径的基准 |

`special` 取 `ytdlp`（视频站）或 `git`（仓库）；`mode` 取 `auto`（默认）、`sandbox`、`full`。

## 工作原理

```
agent 调用工具
      │
      ▼
┌───────────────────────────────┐
│ dsh/index.js                  │
│  · 规整配置                    │
│  · 写临时配置 JSON             │
│  · spawn CLI                   │
│  · 读结果文件                  │
└───────────────┬───────────────┘
                ▼
┌───────────────────────────────┐
│ download-router/bin/dl.js     │
│  探测 → 基准 → 匹配            │
│  → 择优 → 下载 → 降级          │
└───────────────┬───────────────┘
                ▼
        { ok, path, route, kbps, attempts, … }
```

三个有意为之的选择：

**适配层保持轻薄。** 它不 import 调度器的内部实现，只负责定位 CLI、传参数、读回 JSON。升级内核不需要动插件代码。

**结果走文件，不走管道。** 在降权沙箱里，Windows 上 `spawn(stdio: 'pipe')` 会报 `EPERM`。适配层把请求配置写成临时文件，让 CLI 的全部 stdio 指向 `ignore`，再从另一个文件读结果。顺带的好处是：长时间下载不会占住插件的事件循环。

**配置是翻译，不是复制。** profile patch 提供 `destDir`、`dataDir`、`proxy.*`，适配层把这些值写成一份每次调用独立的 JSON，用 `--config` 传给 CLI——内核包自己的配置文件从头到尾不被改动。

## CLI 定位顺序

按下面顺序找调度器，命中即停：

1. `DL_ROUTER_CLI` 环境变量（指向 `bin/dl.js` 的绝对路径）
2. `node_modules/download-router`（正常包安装）
3. 并列目录 `../download-router`（两个仓库并肩 clone）

第三条是给开发用的：两个目录放一起就能跑，不必先发包。

## 安装

**从插件市场**

在 DSH → 设置 → 插件市场 → 添加索引：

```
https://raw.githubusercontent.com/Elgwia-dsh/dsh-download-router/main/market/index.json
```

然后在 Discover 里安装 `dsh-download-router`，包管理器会自动从 GitHub 拉取 `download-router` 依赖。

**并列 clone**

```
plugins/
  download-router/        # 内核
  dsh-download-router/    # 本包
```

把它加进 profile 并 `pnpm install`：

```json
"dependencies": { "dsh-download-router": "link:/path/to/dsh-download-router" },
"dsh": { "profile": { "bundles": ["...", "dsh-download-router"] } }
```

首次加载需要重启宿主，或在插件面板里 disable → enable。

## 配置

包内 `cordis.patch.yml` 只有通用默认值；本机特有的路径写在 **profile 的 patch** 里：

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

空值不会被转发：空的 `destDir` 会把内核默认值覆盖成空字符串，所以适配层直接丢掉它。

## 依赖

- Node >= 18
- `download-router` 包（依赖，或并列目录）
- 至少一条可用后端——内置的 `node` https 栈就够
- `python` / `curl` / `wget` / `aria2c` / `yt-dlp` / `git` 全部可选

## 已知限制

- 沙箱降权下 curl / IWR / BITS 恒不可用（系统 TLS 栈拿不到凭证）。
- 多连接分片默认关闭。
- 工具结果走临时文件，数据目录必须可写；不可写时内核会退到系统临时目录。

## License

MIT