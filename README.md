# dsh-download-router

**English** · [简体中文](README.zh-CN.md)

A small DeepSeek Harness plugin that plugs in [download-router](https://github.com/Elgwia-dsh/download-router).

It does not download anything itself. It gives the AI three extra tools and hands the work to that scheduler — the route picking, speed tests and retries all run there, so they cost no model reasoning and no tokens.

This repository is the **DSH plugin**. The downloader itself lives in the `download-router` repository.

## The three tools

| Tool | How to call it | What it does |
| --- | --- | --- |
| `download` | give a link; optionally a path, checksum, timeout, mode | picks the best route and downloads the file |
| `download_status` | no arguments | shows the current mode, whether the proxy is up, which routes exist, and the last measured speeds |
| `download_baseline` | optionally a mode | measures every route again |

`download` also takes `special`: `ytdlp` for video pages, `git` for repositories.

## How it works

```
AI calls a tool
   ↓
plugin (dsh/index.js)
   · tidies up the config
   · writes it to a temporary JSON
   · starts the scheduler CLI
   · reads the result back
   ↓
scheduler (download-router/bin/dl.js)
   detect → measure → pick → download → degrade → fall back
   ↓
returns: did it work, where it went, which route, how fast
```

Three things are on purpose:

**The plugin stays thin.** It never touches the scheduler's internals — it finds it, passes arguments, reads a result. Upgrading the downloader never means editing plugin code.

**Results travel in files, not pipes.** In a restricted sandbox, Windows refuses to create pipes (`EPERM`). So the plugin writes the request to a temp file, throws away all command-line output, and reads the answer from another file. Bonus: a long download never blocks the rest of the plugin.

**Config is translated, not copied.** Whatever you set in the profile — download folder, data folder, proxy — is written into a one-off JSON and passed to the scheduler. The downloader's own config file is never modified.

## How it finds the downloader

In this order, first hit wins:

1. the `DL_ROUTER_CLI` environment variable (pointing at `bin/dl.js`)
2. `node_modules/download-router` (a normal install)
3. a sibling `../download-router` folder (two repos side by side)

The third one is for development: put both folders next to each other and it runs, no publishing needed.

## Install

**A. From npm (simplest)**

```bash
npm i -g dsh-multiroute-dl
```

The downloader (npm package `multiroute-dl`) comes with it.

**B. From the plugin market**

In DSH: Settings → Plugin market → Add index, and enter:

```
https://raw.githubusercontent.com/Elgwia-dsh/dsh-download-router/main/market/index.json
```

Then install `dsh-download-router` from Discover. The downloader comes with it as a dependency.

**Side-by-side clone**

```
plugins/
  download-router/        # the downloader
  dsh-download-router/    # this plugin
```

Add it to your profile and run `pnpm install`:

```json
"dependencies": { "dsh-download-router": "link:/path/to/dsh-download-router" },
"dsh": { "profile": { "bundles": ["...", "dsh-download-router"] } }
```

The first install needs one host restart, or turn the entry off and on in the plugin panel.

## Configuration

The plugin ships with generic defaults only. Anything specific to this machine goes in the **profile patch**:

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

Empty values are dropped, not forwarded: an empty `destDir` would overwrite the downloader's own default with nothing.

### Safety gate

The adapter forwards these to the scheduler (`lib/guard.js` enforces them):

- `security.allowedDestRoots` — folders that may receive files. Even when unset, `destDir` and the host working directory are added automatically; anything else is refused.
- `security.allowPrivateHosts` — defaults to `false`, which refuses `localhost`, private ranges and `169.254/16` (SSRF protection). Turn it on only if you really need to download from a private host.

```yaml
    security:
      allowPrivateHosts: false
      allowedDestRoots:
        - 'D:/downloads'
```

The proxy also defaults to the host's `HTTPS_PROXY`/`HTTP_PROXY`, falling back to the local 7890 only when neither is set; spawned processes inherit the same environment and allowed folders.

### Follows the DSH session's permission mode

The adapter reads `DSH_PERMISSION_MODE` from the host:

| Session mode | Allowed to write | Passed to the core |
| --- | --- | --- |
| `workspace-write` (default) | workspace only; a `destDir` outside it is ignored | `mode=sandbox` |
| `danger-full-access` | configured allow-list (still not arbitrary paths) | `mode=full` |

In short: a restricted session never writes outside the workspace, and a full-access session still writes only where you allowed. 

## Requirements

- Node 18 or newer
- the `download-router` package (installed as a dependency, or sitting next to this one)
- at least one working route — the built-in node one is enough
- python, curl, wget, aria2c, yt-dlp and git are all optional

## What it cannot do

- In a sandbox, curl, PowerShell and BITS do not work (the system TLS stack cannot get credentials). That is a permission limit.
- Multi-threaded sharding is off by default.
- The result passes through temporary files, so the data folder must be writable; when it is not, the downloader falls back to the system temp folder.

## License

MIT