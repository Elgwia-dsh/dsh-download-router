# dsh-download-router

DeepSeek Harness 适配层：把 [download-router](https://github.com/Elgwia-dsh/download-router) 的多路径下载调度暴露成三个工具。

内核不在这里——本包只做三件事：注册工具、翻译参数、spawn CLI 并把结果读回来。所以它很薄，换 DSH 版本也不用重写调度逻辑。

## 工具

| 工具 | 作用 |
| --- | --- |
| `download` | 下载入口：`{ url, dest?, sha256?, timeoutMs?, mode?, special?, refreshBaseline? }` |
| `download_status` | 当前模式、代理、各后端可用性、基准、路径表 |
| `download_baseline` | 重测基准（换网/开关代理后跑一次） |

## 从插件市场安装

在 DSH → 设置 → 插件市场 → 添加索引：

```
https://raw.githubusercontent.com/Elgwia-dsh/dsh-download-router/main/market/index.json
```

然后在 Discover 里安装 `dsh-download-router`。包管理器会自动从 GitHub 拉取它依赖的 `download-router`。

## 安装

本包依赖 `download-router`，二选一：

**A. npm 安装（发布到 npm 后）**

```bash
npm i -g dsh-download-router   # 或本地 link
```

**B. 并列 clone**

```
plugins/
  download-router/        # 通用版
  dsh-download-router/    # 本包
```

CLI 定位顺序：`DL_ROUTER_CLI` 环境变量 → `node_modules/download-router` → 并列目录 `../download-router`。

然后把这个包加进 profile：

```json
// profile package.json
"dependencies": { "dsh-download-router": "link:/path/to/dsh-download-router" },
"dsh": { "profile": { "bundles": ["...", "dsh-download-router"] } }
```

```bash
pnpm install
```

首次加载需要重启宿主（或在插件面板里 disable → enable）。

## 配置

bundle 自带 `cordis.patch.yml` 只有通用默认值；本机特有的路径（下载目录、代理内核、订阅文件）写在 **profile 的 patch** 里覆盖：

```yaml
- id: download-router
  name: 'dsh-download-router'
  config:
    destDir: '~/Downloads'
    dataDir: '~/.download-router'
    proxy:
      url: 'http://127.0.0.1:7890'
      exe: '/path/to/mihomo'
      configDir: '~/.config/clash'
```

这些值会写进临时 JSON 传给 CLI，不会污染通用版的配置文件。

## 依赖

- Node >= 18
- 至少一个可用的下载后端（node 内置即可，其他按需装）
- `python` / `curl` / `wget` / `aria2c` / `yt-dlp` / `git` 都是可选的，没有就不会出现对应路径

## 已知限制

- 沙箱降权下 curl / IWR / BITS 恒不可用（系统 TLS 栈拿不到凭证）。
- 分片多线程默认关闭。
- 工具结果走临时文件交接，`--result` 的目录必须可写（数据目录已做可写性回退）。

## License

MIT