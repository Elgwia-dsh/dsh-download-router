# dsh-download-router

**English** · [简体中文](README.zh-CN.md)

A small DeepSeek Harness plugin that plugs in [download-router](https://github.com/Elgwia-dsh/download-router).

It does not download anything itself. It gives the AI four extra tools and hands the work to that scheduler — the route picking, speed tests and retries all run there, so they cost no model reasoning and no tokens.

This repository is the **DSH plugin**. The downloader itself lives in the `download-router` repository.

## DSH Plugin listing

本项目授权 [DSH Plugin](https://dsh-plugin.org/) 收录本仓库，并在该站展示插件信息。

This project authorizes [DSH Plugin](https://dsh-plugin.org/) to list this repository and display its plugin information on that site.

> **Package name**: on npm it is `dsh-multiroute-dl` (`dsh-download-router` was taken); the repository
> is still called `dsh-download-router`. The bundled `cordis.patch.yml` must name the **package**, not
> the repository — otherwise the profile fails with `ERR_MODULE_NOT_FOUND` / `bundle application: failed`.
> That is fixed in **1.0.3**; 1.0.2 and earlier install broken. Upgrade, or edit `name:` in
> `node_modules/dsh-multiroute-dl/cordis.patch.yml` by hand (a reinstall overwrites it).

## Tools

| Tool | How to call it | What it does |
| --- | --- | --- |
| `download` | give a link; optionally a path, checksum, timeout, mode, `executionMode`, `waitBudgetMs`, `verify`, `force`, `reverify` | creates a durable task and runs it in an independent Worker; `background` returns `task_id` immediately, `sync` waits up to `waitBudgetMs`, `auto` conservatively falls back to background when no reliable estimate exists |
| `download_cancel` | `task_id` | cancels a session-scoped task (stops the Worker process tree and cleans attempt artifacts; terminal tasks are unchanged) |
| `download_status` | no arguments, or optional `task_id`, `limit`, `offset`, `cursor` | shows the current mode/proxy/routes/baseline, plus session-scoped task details or a recent-task list |
| `download_baseline` | optionally a mode | measures every route again |
| `download_probe` | a URL, optionally `refresh` | probe without downloading: one small ranged read per available route/mirror, with speed and ratio to baseline; also works in read-only sessions |

`download` also takes `special`: `ytdlp` for video pages, `git` for repositories. A background task is not canceled when the tool call returns: poll `download_status(task_id=...)` and call `download_cancel` explicitly to stop it. The same session + URL + destination request reuses an active task or an eligible completed task and returns the same `task_id`. `reverify:true` re-hashes the existing final file without downloading or changing it. Credentials in URL userinfo or sensitive query parameters are redacted in history, panel and tool text.

`download` refuses to overwrite an existing destination by default (the kernel returns `DESTINATION_EXISTS` without probing or writing). Move/remove the old target or choose another destination. The kernel CLI/library supports explicit `--overwrite`/`overwrite: true` for single files; the plugin tool does not expose that flag in this update.

## Download panel

In the session header, right of the "ComfyUI 面板" button, there is a "下载面板" button.
Opening it shows a floating panel with current and recent download tasks, each listing:

- the download URL and destination path
- current speed, downloaded / total bytes and percentage (indeterminate bar when total is unknown)
- phase (probing / measuring baseline / downloading / verifying) and route (with mirror tag)
- final size, average speed, failure reason or degraded-download warning

When a new download starts the panel opens automatically. The host records tasks (the latest 30 are
persisted to `tasks.json` in the data directory, so they survive a host reload; tasks left running are marked interrupted) and the
client polls the same-origin endpoint `GET /api/download-router/tasks`. Drag the panel header to
move it; the `⟲` button resets the position. By default the panel anchors right below the
“下载面板” button in the session header (both fullscreen and windowed).

Progress is optional kernel reporting: the plugin sets `DL_PROGRESS_FILE`, and the scheduler writes
phase, bytes, total and instantaneous speed into a temporary JSON snapshot that is removed when the
download ends. Without that environment variable the kernel behaves exactly as before. Because the
client half is new, DSH caches the "not a client package" verdict at startup — **restart the DSH host
once after upgrading** to see the button.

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

**Results mostly travel in files, not pipes.** In a restricted sandbox, Windows refuses to create pipes (`EPERM`). So downloads and speed tests write the request to a temp file, discard all command-line output, and read the answer from another file. Bonus: a long download never blocks the rest of the plugin. The one exception is `download_status`: its answer is small, so it goes over stdout (config in `DL_CONFIG_JSON`) and a read-only session can still ask for it without creating any file.

**Config is translated, not copied.** Whatever you set in the profile — download folder, data folder, proxy — is written into a one-off JSON and passed to the scheduler. The downloader's own config file is never modified.

## How it finds the downloader

In this order, first hit wins:

1. the `DL_ROUTER_CLI` environment variable (pointing at `bin/dl.js`)
2. `node_modules/download-router` (a normal install)
3. a sibling `../download-router` folder (two repos side by side)

The third one is for development: put both folders next to each other and it runs, no publishing needed.

## Install

**A. Install into a DSH profile (recommended)**

```bash
dsh plugin --profile web add dsh-multiroute-dl
```

Use the profile DSH actually runs with (`web` in the command above; for the Desktop app, pass
`--profile desktop`). The downloader (npm package `multiroute-dl@1.0.5`) comes with it as an npm
dependency. If the panel button does not appear immediately, restart the DSH host once.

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
  name: 'dsh-multiroute-dl'      # the package name, not the repository name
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

Leave `destDir` empty, or point it inside the workspace. In a confined session an empty value lands in
`<workspace>/downloads`; a path outside the ceiling (for example `~/Downloads` when the host's cwd is the
profile directory) is refused on the first download.

### Safety gate

The adapter forwards these to the scheduler (`lib/guard.js` enforces them):

- `security.allowedDestRoots` — folders that may receive files. It can only **narrow** what the host
  allows: roots outside the ceiling are dropped, and leaving it unset means "use the host's writable
  roots". In `workspace-write`, a list that does not overlap the current workspace at all (typically a
  stale profile left over from the old workspace or another machine) is treated as stale: the workspace
  root is kept, the remaining matching host-granted roots are still narrowed, and `download_status`
  prints a ⚠ warning. A list pointing inside the workspace still narrows as usual. A `destDir` outside
  the final allowed roots falls back to an allowed root instead of waiting for the first download to fail.
- `security.allowPrivateHosts` — defaults to `false`, which refuses `localhost`, private ranges and `169.254/16` (SSRF protection). Turn it on only if you really need to download from a private host.

```yaml
    security:
      allowPrivateHosts: false
      allowedDestRoots:
        - 'D:/downloads'
```

The proxy also defaults to the host's `HTTPS_PROXY`/`HTTP_PROXY`, falling back to the local 7890 only when neither is set; spawned processes inherit the same environment and allowed folders.

### The host's permission is the ceiling

The adapter asks the host's `sandboxPolicy` service for the **current session's** policy on every call
(`resolve({ session })`), falls back to the launch-time `DSH_PERMISSION_MODE`, and treats an unknown
answer as read-only. The model cannot reach that path: tool arguments, plugin config and CLI flags can
only narrow it.

| Session mode | Download | Speed test (writes a baseline) |
| --- | --- | --- |
| `read-only` | refused: nothing is written, not even a temp file | refused: a baseline is a file |
| `workspace-write` (default) | workspace only (plus directories the host granted); the data dir moves into the workspace | allowed; the baseline lands inside the workspace too |
| `danger-full-access` | the configured allow-list (still not arbitrary paths) | allowed; lands in the data dir |

Three rules:

- **Arguments never escalate.** `dest`, `mode` (asking for `full` in a restricted session is demoted to
  `sandbox`) and `security.allowedDestRoots` can only be stricter.
- **Config is not a permission source.** A `permission` block in `config.json` is ignored; permission
  comes from the host service or the host-injected environment only.
- **Downloading and measuring share one decision.** Where it may not write, no baseline is stored. 

## Requirements

- DeepSeek Harness 0.4.0-alpha.1 or newer in the 0.4.x line (`engines.dsh: ^0.4.0-alpha.1`)
- Node 18 or newer
- the `download-router` package (installed as a dependency, or sitting next to this one)
- at least one working route — the built-in node one is enough
- python, curl, wget, aria2c, yt-dlp and git are all optional

## What it cannot do

- In a sandbox, curl, PowerShell and BITS do not work (the system TLS stack cannot get credentials). That is a permission limit.
- Multi-threaded sharding is off by default.
- The result passes through temporary files, so the data folder must be writable; a confined session moves
  that folder into the workspace, and a read-only session is refused instead of quietly using the system
  temp folder.

## License

MIT
