# dsh-download-router

**English** · [简体中文](README.zh-CN.md)

DeepSeek Harness adapter for [download-router](https://github.com/Elgwia-dsh/download-router). It registers three tools and hands every decision to the standalone CLI, so routing never costs model tokens.

This repository is the **DSH plugin**. The scheduler itself lives in the `download-router` package.

## What it adds

| Tool | Parameters | What it does |
| --- | --- | --- |
| `download` | `url`, `dest?`, `sha256?`, `timeoutMs?`, `mode?`, `special?`, `refreshBaseline?` | Downloads one URL through the best available route |
| `download_status` | — | Current mode, proxy, backend availability, baselines, route table |
| `download_baseline` | `mode?` | Re-measures all routes for the current environment |

`special` accepts `ytdlp` (video sites) or `git` (repositories). `mode` accepts `auto` (default), `sandbox`, or `full`.

## How it works

```
agent tool call
      │
      ▼
┌───────────────────────────────┐
│ dsh/index.js                  │
│  · normalise config           │
│  · write temp config JSON     │
│  · spawn CLi                  │
│  · read result file           │
└───────────────┬───────────────┘
                ▼
┌───────────────────────────────┐
│ download-router/bin/dl.js     │
│  detect → baseline → probe    │
│  → pick → download → degrade  │
└───────────────┬───────────────┘
                ▼
        { ok, path, route, kbps, attempts, … }
```

Three deliberate choices:

**The adapter stays thin.** It does not import the scheduler's internals. It resolves the CLI, passes arguments, and reads back a JSON result. Upgrading the core never means touching plugin code.

**Results travel through files, not pipes.** Under a low-privilege sandbox, `spawn(stdio: 'pipe')` fails with `EPERM` on Windows. The adapter writes the request config to a temp file, spawns the CLI with all stdio set to `ignore`, and reads the result JSON from another file. Same mechanism keeps the plugin's event loop free during long downloads.

**Config is translated, not copied.** The profile patch supplies `destDir`, `dataDir`, `proxy.*`. The adapter writes exactly those values into a per-call JSON and passes it with `--config`, so the core package's own config file is never modified.

## CLI resolution

The scheduler is looked up in this order, first hit wins:

1. `DL_ROUTER_CLI` environment variable (absolute path to `bin/dl.js`)
2. `node_modules/download-router` (normal package install)
3. sibling directory `../download-router` (side-by-side clone)

That last one is why a development setup with two adjacent checkouts works without publishing.

## Install

**From the plugin market**

Add this index in DSH → Settings → Plugin market → Add index:

```
https://raw.githubusercontent.com/Elgwia-dsh/dsh-download-router/main/market/index.json
```

Then install `dsh-download-router` from the Discover tab. The package manager pulls `download-router` from GitHub as a dependency.

**Side-by-side clone**

```
plugins/
  download-router/        # core
  dsh-download-router/    # this package
```

Then add the package to your profile and run `pnpm install`:

```json
"dependencies": { "dsh-download-router": "link:/path/to/dsh-download-router" },
"dsh": { "profile": { "bundles": ["...", "dsh-download-router"] } }
```

The first load needs a host restart, or disable → enable the entry in the plugin panel.

## Configuration

The bundled `cordis.patch.yml` contains generic defaults only. Machine-specific paths belong in the **profile patch**:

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

Empty values are dropped rather than forwarded: a blank `destDir` would otherwise override the core's default with an empty string.

## Requirements

- Node >= 18
- The `download-router` package (dependency, or a sibling checkout)
- At least one working backend — the built-in `node` https stack is enough
- `python` / `curl` / `wget` / `aria2c` / `yt-dlp` / `git` are all optional

## Known limits

- Under a reduced-privilege sandbox, curl / IWR / BITS stay unavailable (the system TLS stack cannot acquire credentials).
- Multi-connection sharding is off by default.
- The tool result path goes through temporary files, so the data directory must be writable — the core falls back to the system temp directory when it is not.

## License

MIT