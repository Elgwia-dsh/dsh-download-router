/**
 * dsh-download-router — DSH 适配层
 *
 * 内核在 download-router 包里（zero-dependency CLI）；本包只负责：
 *   1. 注册 download / download_status / download_baseline 三个工具
 *   2. 把参数翻译成 CLI 参数
 *   3. 生成临时配置、spawn CLI、把结果文件读回来
 *
 * CLI 的定位顺序（任一命中即可）：
 *   DL_ROUTER_CLI 环境变量 → node_modules/download-router → 并列目录 ../download-router
 */
import { spawn } from 'node:child_process';
import { existsSync, readFileSync, unlinkSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { homedir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const HERE = dirname(fileURLToPath(import.meta.url));
const PLUGIN_ROOT = join(HERE, '..');
const require = createRequire(import.meta.url);

export const name = 'dsh-download-router';
export const inject = ['tools'];

export const DOWNLOAD_TOOL = 'download';
export const STATUS_TOOL = 'download_status';
export const BASELINE_TOOL = 'download_baseline';

/** 找 download-router 的 CLI 入口。 */
function resolveCli() {
    const tries = [];
    if (process.env.DL_ROUTER_CLI) tries.push(process.env.DL_ROUTER_CLI);
    for (const dep of ['multiroute-dl', 'dl-router', 'download-router']) {
        try {
            const pkg = require.resolve(`${dep}/package.json`);
            tries.push(join(dirname(pkg), 'bin', 'dl.js'));
            break;
        } catch { /* 这个依赖名没装 */ }
    }
    tries.push(join(PLUGIN_ROOT, '..', 'download-router', 'bin', 'dl.js'));
    tries.push(join(PLUGIN_ROOT, 'node_modules', 'download-router', 'bin', 'dl.js'));
    for (const p of tries) if (p && existsSync(p)) return p;
    return null;
}

const CLI = resolveCli();

/** 极简配置解析：本包不引 download-router 的 config，避免版本耦合。 */
function inside(child, root) {
    const a = resolve(child);
    const b = resolve(root);
    if (process.platform === 'win32') {
        const la = a.toLowerCase();
        const lb = b.toLowerCase();
        return la === lb || la.startsWith(lb.endsWith('\\') ? lb : lb + '\\');
    }
    return a === b || a.startsWith(b.endsWith('/') ? b : b + '/');
}

export function normalizeConfig(raw) {
    const c = raw ?? {};
    const dataDir = c.dataDir || join(process.env.DSH_HOME || process.cwd(), 'data', 'dsh-download-router');

    // 沿用宿主：代理优先取宿主环境里的 HTTPS_PROXY/HTTP_PROXY，其次才是显式配置。
    const envProxy = process.env.HTTPS_PROXY || process.env.https_proxy
        || process.env.HTTP_PROXY || process.env.http_proxy;

    // 跟随 DSH 会话的权限模式：受限会话只允许写工作区；完整权限才放开到配置的白名单。
    const dshMode = String(process.env.DSH_PERMISSION_MODE || 'workspace-write').toLowerCase();
    const restricted = dshMode !== 'danger-full-access';
    const workspace = process.env.DSH_WORKSPACE_ROOT || process.cwd();

    const roots = new Set();
    if (restricted) {
        roots.add(workspace);
        // 受限会话里 destDir 也必须落在工作区内，否则不认（不让它写到外面去）。
        if (c.destDir && inside(c.destDir, workspace)) roots.add(String(c.destDir));
    } else {
        for (const r of (c.security?.allowedDestRoots ?? [])) if (r) roots.add(String(r));
        if (c.destDir) roots.add(String(c.destDir));
        roots.add(workspace);
        roots.add(join(homedir(), 'Downloads'));
    }

    // 空字符串不能传给 CLI：merge 时会把默认值覆盖成空串。
    return {
        destDir: c.destDir || undefined,
        dataDir,
        mode: restricted ? 'sandbox' : 'full',
        mirrors: c.mirrors !== false,
        timeoutMs: Number(c.timeoutMs ?? 600000),
        security: {
            allowPrivateHosts: c.security?.allowPrivateHosts === true,
            allowedDestRoots: [...roots],
        },
        proxy: {
            url: c.proxy?.url || envProxy || 'http://127.0.0.1:7890',
            autoStart: c.proxy?.autoStart !== false,
            exe: c.proxy?.exe || '',
            configDir: c.proxy?.configDir || '',
            profile: c.proxy?.profile || '',
        },
    };
}

function runCli(args, cfg, timeoutMs) {
    return new Promise((resolve) => {
        if (!CLI) {
            return resolve({
                ok: false,
                error: '找不到 download-router 的 CLI（装依赖，或设 DL_ROUTER_CLI 指向 bin/dl.js）',
            });
        }
        const dir = join(cfg.dataDir, 'tmp');
        mkdirSync(dir, { recursive: true });
        const stamp = `${process.pid}-${Date.now()}`;
        const cfgFile = join(dir, `cfg-${stamp}.json`);
        const resultFile = join(dir, `res-${stamp}.json`);
        writeFileSync(cfgFile, JSON.stringify(cfg), 'utf8');

        const p = spawn(process.execPath, [CLI, ...args, '--config', cfgFile, '--result', resultFile], {
            stdio: ['ignore', 'ignore', 'ignore'],
            windowsHide: true,
            cwd: dirname(CLI),
            // 沿用宿主环境：代理变量与允许写入的根都随进程带下去。
            env: {
                ...process.env,
                DL_ALLOWED_DEST_ROOTS: (cfg.security?.allowedDestRoots ?? []).join(';'),
            },
        });
        const cleanup = () => {
            try { unlinkSync(resultFile); } catch { /* noop */ }
            try { unlinkSync(cfgFile); } catch { /* noop */ }
        };
        const timer = setTimeout(() => {
            try { p.kill(); } catch { /* noop */ }
            cleanup();
            resolve({ ok: false, error: `CLI 超时（${timeoutMs} ms）`, timedOut: true });
        }, timeoutMs);
        p.on('exit', (code) => {
            clearTimeout(timer);
            let data = null;
            try { data = JSON.parse(readFileSync(resultFile, 'utf8')); } catch { /* 读不到 */ }
            cleanup();
            if (!data) return resolve({ ok: false, error: `CLI 退出码 ${code}，没有结果文件` });
            resolve(data);
        });
        p.on('error', (e) => {
            clearTimeout(timer);
            cleanup();
            resolve({ ok: false, error: String(e.message || e) });
        });
    });
}

function fmtBytes(n) {
    if (!n && n !== 0) return '?';
    if (n < 1024) return `${n} B`;
    if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
    if (n < 1024 * 1024 * 1024) return `${(n / 1024 / 1024).toFixed(1)} MB`;
    return `${(n / 1024 / 1024 / 1024).toFixed(2)} GB`;
}

function summaryText(r) {
    if (!r) return '没有结果。';
    if (r.ok) {
        const lines = [
            `下载完成：${r.path}`,
            `大小 ${fmtBytes(r.bytes)}｜平均 ${r.kbps} KB/s｜路径 ${r.route}${r.via && r.via !== 'origin' ? '（镜像 ' + r.via + '）' : ''}｜第 ${r.tier} 级｜用时 ${(r.ms / 1000).toFixed(1)}s`,
        ];
        if (r.degraded) lines.push(`⚠ 降级：${r.note || '所有路径都低于基准，按兜底线硬下'}`);
        if (r.sha256) lines.push(`sha256 ${r.sha256}`);
        return lines.join('\n');
    }
    const lines = [`下载失败：${r.reason || r.error || '未知原因'}`];
    if (r.url) lines.push(`URL：${r.url}`);
    if (r.suggestedDest) lines.push(`建议落盘：${r.suggestedDest}`);
    if (r.fastest) lines.push(`最快的一条：${r.fastest.route}（${r.fastest.kbps} KB/s）`);
    if (r.hint) lines.push(r.hint);
    return lines.join('\n');
}

function makeDownloadTool({ cfg, log }) {
    return {
        name: DOWNLOAD_TOOL,
        description:
            '下载一个 URL 到本地。多路径调度全部在脚本内完成，不消耗模型推理：'
            + 'OpenSSL 栈（node/python）、系统栈（curl/wget/aria2c/IWR/BITS）、特殊路径（yt-dlp/git），'
            + '外加镜像变体（GitHub 加速、HF 镜像、npm 镜像）。所有候选一起匹配（分批并发），只单路下载；'
            + '低于基准 80% 判假 pass 就降级，全级不达标用 ≥ 基准 50% 的最快一条（标记 degraded），'
            + '再不行返回 fallback 让人工下。沙箱与全权限两套基准分开存。'
            + '★ 任何要落盘的下载都先走它，不要自己拼 curl/wget。',
        parameters: {
            type: 'object',
            additionalProperties: false,
            properties: {
                url: { type: 'string', description: '要下载的 URL（http/https 直链）。' },
                dest: { type: 'string', description: '可选：落盘路径（含文件名）。不填则用配置的 destDir/<URL 文件名>。' },
                sha256: { type: 'string', description: '可选：期望的 SHA256；给了就会校验。' },
                timeoutMs: { type: 'number', description: '可选：单次下载预算（毫秒），默认取配置。' },
                mode: { type: 'string', enum: ['auto', 'sandbox', 'full'], description: '可选：强制权限模式；默认 auto。' },
                special: { type: 'string', enum: ['ytdlp', 'git'], description: '可选：视频站走 ytdlp、仓库走 git。' },
                refreshBaseline: { type: 'boolean', description: '可选：强制重测基准。' },
            },
            required: ['url'],
        },
        output: {
            schema: {
                type: 'object',
                additionalProperties: false,
                properties: { text: { type: 'string' }, ok: { type: 'boolean' }, path: { type: 'string' } },
                required: ['text'],
            },
            render(_a, v) { return [{ type: 'text', text: String(v?.text ?? '') }]; },
        },
        timeoutMs: 15 * 60_000,
        async execute(args) {
            const url = String(args?.url ?? '');
            if (!url) return { text: '缺少 url。' };
            const budget = Number(args?.timeoutMs ?? cfg.timeoutMs) + 90_000;
            const cliArgs = [url];
            if (args?.dest) cliArgs.push('--dest', String(args.dest));
            if (args?.sha256) cliArgs.push('--sha256', String(args.sha256));
            if (args?.timeoutMs) cliArgs.push('--timeout', String(args.timeoutMs));
            if (args?.mode && args.mode !== 'auto') cliArgs.push('--mode', String(args.mode));
            if (args?.special) cliArgs.push('--special', String(args.special));
            if (args?.refreshBaseline) cliArgs.push('--refresh');
            const r = await runCli(cliArgs, cfg, budget);
            log?.('info', `download ${url} → ${r.ok ? r.route : 'fallback'} (${r.kbps ?? 0} KB/s)`);
            return { text: summaryText(r), ok: Boolean(r.ok), path: r.path ?? r.suggestedDest ?? '' };
        },
    };
}

function makeStatusTool({ cfg }) {
    return {
        name: STATUS_TOOL,
        description:
            '查下载调度器状态：当前权限模式、代理、各传输后端是否可用、基准速度、路径表。'
            + '排「为什么慢/为什么失败」时先看它。',
        parameters: { type: 'object', additionalProperties: false, properties: {} },
        output: {
            schema: { type: 'object', additionalProperties: false, properties: { text: { type: 'string' } }, required: ['text'] },
            render(_a, v) { return [{ type: 'text', text: String(v?.text ?? '') }]; },
        },
        timeoutMs: 90_000,
        async execute() {
            const r = await runCli(['--status'], cfg, 90_000);
            if (!r || r.ok === false) return { text: `状态读取失败：${r?.error ?? '未知'}` };
            const t = r.env?.tools ?? {};
            const tools = Object.entries(t).map(([k, v]) => `${k}=${v ? 'ok' : '—'}`).join('  ');
            const lines = [
                `环境：${r.env?.mode} 模式｜代理 ${r.env?.proxy?.alive ? '在' : '不在'}｜平台 ${r.env?.os?.platform}`,
                `后端：${tools}`,
                r.baseline ? `基准：${r.baseline.mode} / ${r.baseline.generatedAt} / ${r.baseline.entries} 条` : '基准：未生成（首次下载自动测）',
                '',
                '路径表：',
                ...(r.routes ?? []).map((x) => `  ${x.tier}级 ${x.id}（${x.label}）`),
                '',
                '特殊：',
                ...(r.special ?? []).map((x) => `  ${x.tier}级 ${x.id}（${x.label}）`),
            ];
            return { text: lines.join('\n') };
        },
    };
}

function makeBaselineTool({ cfg }) {
    return {
        name: BASELINE_TOOL,
        description:
            '重测下载基准：对每条可用路径 × 每类目标各取样 1 MB，按当前权限模式存档。'
            + '部署后、换网络、开关代理之后跑一次；平时会自动按 24 小时过期重测。',
        parameters: {
            type: 'object', additionalProperties: false,
            properties: { mode: { type: 'string', enum: ['auto', 'sandbox', 'full'] } },
        },
        output: {
            schema: { type: 'object', additionalProperties: false, properties: { text: { type: 'string' } }, required: ['text'] },
            render(_a, v) { return [{ type: 'text', text: String(v?.text ?? '') }]; },
        },
        timeoutMs: 8 * 60_000,
        async execute(args) {
            const cliArgs = ['--baseline'];
            if (args?.mode && args.mode !== 'auto') cliArgs.push('--mode', String(args.mode));
            const r = await runCli(cliArgs, cfg, 8 * 60_000);
            if (!r || r.ok === false) return { text: `基准测量失败：${r?.error ?? '未知'}` };
            const rows = Object.entries(r.speeds ?? {}).map(([k, v]) => `  ${k}: ${v.ok ? `${v.kbps} KB/s` : `失败（${v.error ?? '?'}）`}`);
            return { text: [`基准已更新：${r.mode} 模式 / 代理 ${r.proxy ? '开' : '关'} / ${r.generatedAt}`, ...rows].join('\n') };
        },
    };
}

export function apply(ctx, config) {
    const cfg = normalizeConfig(config);
    const log = (level, message) => {
        try { ctx.logger?.(level, `[download-router] ${message}`); } catch { /* noop */ }
    };

    if (!CLI) {
        log('warn', '找不到 download-router CLI：装依赖，或设 DL_ROUTER_CLI 指向 bin/dl.js');
    } else {
        log('info', `CLI = ${CLI}`);
    }

    for (const [tool, label] of [
        [makeDownloadTool({ cfg, log }), DOWNLOAD_TOOL],
        [makeStatusTool({ cfg }), STATUS_TOOL],
        [makeBaselineTool({ cfg }), BASELINE_TOOL],
    ]) {
        try {
            const dispose = ctx.tools.register(tool);
            if (typeof dispose === 'function') ctx.effect(() => dispose, `dsh-download-router: ${label}`);
            log('info', `${label} registered`);
        } catch (e) {
            log('warn', `${label} registration failed — ${e?.message ?? e}`);
        }
    }
}