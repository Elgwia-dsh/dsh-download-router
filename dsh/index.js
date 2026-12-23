/**
 * dsh-download-router — DSH 适配层
 *
 * 内核在 download-router 包里（zero-dependency CLI）；本包只负责：
 *   1. 注册 download / download_status / download_baseline 三个工具
 *   2. 定权限天花板：从宿主 sandboxPolicy 服务取当前会话的策略，进程内取值，
 *      模型参数与插件配置都改不到它
 *   3. 把参数翻译成 CLI 参数、spawn CLI、把结果读回来
 *
 * 权限口径（与 DSH 一致）：
 *   read-only           → 下载与测速一律拒绝（不落盘，连临时文件都不建）
 *   workspace-write     → 只写工作区（含宿主额外授予的目录），配置只能收窄
 *   danger-full-access  → 放开到配置白名单，仍不是任意路径
 *   ★ 参数不能提权：工具参数 dest / mode、CLI 的 --mode、配置文件里的 permission
 *     都只能更严；宿主没给策略时按只读处理（fail closed）。
 *
 * CLI 的定位顺序（任一命中即可）：
 *   DL_ROUTER_CLI 环境变量 → node_modules/multiroute-dl → 并列目录 ../download-router
 */
import { spawn } from 'node:child_process';
import { existsSync, readFileSync, unlinkSync, mkdirSync, writeFileSync, renameSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const HERE = dirname(fileURLToPath(import.meta.url));
const PLUGIN_ROOT = join(HERE, '..');
const require = createRequire(import.meta.url);

export const name = 'dsh-download-router';

// sandboxPolicy 是宿主内的服务：模型碰不到。用 ctx.get 取（不强制注入，
// 组合里没有它时插件照常加载），拿不到再退到环境变量，再拿不到按只读。
export const inject = ['tools'];

export const DOWNLOAD_TOOL = 'download';
export const STATUS_TOOL = 'download_status';
export const BASELINE_TOOL = 'download_baseline';
export const PROBE_TOOL = 'download_probe';

export const MODES = Object.freeze(['read-only', 'workspace-write', 'danger-full-access']);

const MODE_LABEL = {
    'read-only': '只读',
    'workspace-write': '只写工作区',
    'danger-full-access': '完整权限',
};

/** 找 download-router 的 CLI 入口。 */
function resolveCli() {
    const tries = [];
    if (process.env.DL_ROUTER_CLI) tries.push(process.env.DL_ROUTER_CLI);
    for (const dep of ['multiroute-dl', 'download-router']) {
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

/* ───────────────────────── 下载任务 ───────────────────────── */

export function fileNameFromUrl(url) {
    try {
        const u = new URL(url);
        const name = decodeURIComponent(basename(u.pathname));
        if (name && name !== '/' && name !== '.') return name;
    } catch { /* noop */ }
    return 'download.bin';
}

/**
 * 内存里的下载任务表：记录正在下载/刚完成的任务，供面板轮询。
 * 纯逻辑、可单测；`now` 可注入。
 */
export function createTaskRegistry({ now = () => Date.now(), maxTasks = 30 } = {}) {
    const map = new Map();
    let seq = 0;
    const snap = (t) => ({ ...t });

    const prune = () => {
        while (map.size > maxTasks) {
            const victim = [...map.values()].find((t) => t.state !== 'running');
            if (!victim) break;
            map.delete(victim.id);
        }
    };

    const patch = (id, update = {}) => {
        const t = map.get(id);
        if (!t) return null;
        if (typeof update.phase === 'string' && update.phase) t.phase = update.phase;
        if (typeof update.detail === 'string') t.detail = update.detail;
        if (typeof update.dest === 'string' && update.dest) t.dest = update.dest;
        if (typeof update.route === 'string' && update.route) t.route = update.route;
        if (typeof update.via === 'string') t.via = update.via;
        if (typeof update.error === 'string') t.error = update.error;
        if (typeof update.state === 'string' && update.state) t.state = update.state;
        if (typeof update.degraded === 'boolean') t.degraded = update.degraded;
        for (const key of ['bytes', 'total', 'kbps']) {
            if (update[key] === undefined) continue;
            const n = Number(update[key]);
            if (Number.isFinite(n)) t[key] = Math.max(0, n);
        }
        t.updatedAt = now();
        return snap(t);
    };

    const finish = (id, update = {}) => {
        const t = map.get(id);
        if (!t) return null;
        const at = now();
        const ok = update.ok !== false;
        patch(id, update);
        t.state = ok ? 'done' : 'failed';
        t.ok = ok;
        t.phase = ok ? 'done' : 'failed';
        t.finishedAt = at;
        t.updatedAt = at;
        if (Number.isFinite(Number(update.bytes))) {
            t.bytes = Math.max(0, Number(update.bytes));
        }
        if (ok) t.total = Number.isFinite(Number(t.bytes)) ? t.bytes : t.total;
        if (Number.isFinite(Number(update.kbps))) t.kbps = Math.max(0, Number(update.kbps));
        if (Number.isFinite(Number(update.ms))) t.ms = Math.max(0, Number(update.ms));
        if (typeof update.path === 'string' && update.path) t.dest = update.path;
        if (typeof update.error === 'string') t.error = update.error;
        prune();
        return snap(t);
    };

    const finiteNonNeg = (v) => {
        const n = Number(v);
        return Number.isFinite(n) && n > 0 ? n : 0;
    };

    /** 从持久化文件里恢复历史任务；上次遗留下来的 running 一律记为中断失败。 */
    const hydrate = (saved) => {
        if (!Array.isArray(saved)) return 0;
        const at = now();
        const known = new Set(map.keys());
        let added = 0;
        for (const raw of saved) {
            if (!raw || typeof raw !== 'object' || typeof raw.id !== 'string' || !raw.id || known.has(raw.id)) continue;
            const wasRunning = raw.state === 'running';
            const done = raw.state === 'done';
            const task = {
                id: raw.id,
                url: String(raw.url ?? ''),
                dest: String(raw.dest ?? ''),
                state: wasRunning ? 'failed' : (done ? 'done' : 'failed'),
                ok: wasRunning ? false : Boolean(raw.ok ?? done),
                phase: wasRunning ? 'failed' : (typeof raw.phase === 'string' && raw.phase ? raw.phase : (done ? 'done' : 'failed')),
                detail: '',
                route: typeof raw.route === 'string' ? raw.route : '',
                via: typeof raw.via === 'string' ? raw.via : '',
                bytes: finiteNonNeg(raw.bytes),
                total: finiteNonNeg(raw.total),
                kbps: finiteNonNeg(raw.kbps),
                startedAt: Number.isFinite(Number(raw.startedAt)) ? Number(raw.startedAt) : at,
                updatedAt: at,
                finishedAt: wasRunning ? at : (Number.isFinite(Number(raw.finishedAt)) ? Number(raw.finishedAt) : at),
                error: wasRunning ? '宿主重启或插件重载，任务已中断' : (typeof raw.error === 'string' ? raw.error : ''),
                sessionId: raw.sessionId ?? null,
                degraded: Boolean(raw.degraded),
                ms: Number.isFinite(Number(raw.ms)) ? Number(raw.ms) : null,
            };
            map.set(task.id, task);
            known.add(task.id);
            added++;
        }
        prune();
        return added;
    };

    return {
        create(input = {}) {
            const at = now();
            const id = input.id || `dl-${at.toString(36)}-${(++seq).toString(36)}`;
            const task = {
                id,
                url: String(input.url ?? ''),
                dest: String(input.dest ?? ''),
                state: 'running',
                ok: null,
                phase: 'preparing',
                detail: '',
                route: '',
                via: '',
                bytes: 0,
                total: 0,
                kbps: 0,
                startedAt: at,
                updatedAt: at,
                finishedAt: null,
                error: '',
                sessionId: input.sessionId ?? null,
                degraded: false,
                ms: null,
            };
            map.set(id, task);
            prune();
            return snap(task);
        },
        patch,
        finish,
        hydrate,
        get(id) { const t = map.get(id); return t ? snap(t) : null; },
        list() { return [...map.values()].map(snap); },
        activeCount() { return [...map.values()].filter((t) => t.state === 'running').length; },
        clearFinished() { for (const [id, t] of map) if (t.state !== 'running') map.delete(id); },
    };
}

/** 读任务历史文件；不存在或损坏都返回空数组。 */
export function readTaskHistory(file) {
    try {
        const data = JSON.parse(readFileSync(file, 'utf8'));
        if (Array.isArray(data)) return data;
        if (data && Array.isArray(data.tasks)) return data.tasks;
    } catch { /* noop */ }
    return [];
}

/** 原子写任务历史文件（临时文件 + 重命名）；失败只返回 false，不影响下载。 */
export function writeTaskHistory(file, tasks) {
    if (!file) return false;
    try {
        mkdirSync(dirname(file), { recursive: true });
        const text = JSON.stringify({ version: 1, savedAt: Date.now(), tasks }, null, 2);
        const tmp = `${file}.${process.pid}.tmp`;
        writeFileSync(tmp, text, 'utf8');
        try {
            renameSync(tmp, file);
        } catch {
            try { unlinkSync(tmp); } catch { /* noop */ }
            writeFileSync(file, text, 'utf8');
        }
        return true;
    } catch { return false; }
}

/** 启动时按优先级找可读的任务历史文件（配置数据目录 → DSH_HOME → 工作区 → cwd）。 */
export function taskHistoryCandidates(config, env = process.env) {
    const out = [];
    const add = (dir) => { if (dir) out.push(join(String(dir), 'tasks.json')); };
    if (config?.dataDir) add(config.dataDir);
    add(join(env.DSH_HOME || process.cwd(), 'data', 'dsh-download-router'));
    if (env.DSH_WORKSPACE_ROOT) add(join(env.DSH_WORKSPACE_ROOT, '.dsh-download-router'));
    add(join(process.cwd(), '.dsh-download-router'));
    return [...new Set(out)];
}

function previewDest(args, cfg) {
    const url = String(args?.url ?? '');
    if (args?.dest) return String(args.dest);
    const base = cfg?.destDir || join(homedir(), 'Downloads');
    return join(base, fileNameFromUrl(url));
}

function sameOrigin(request) {
    const origin = request?.headers?.origin;
    const host = request?.headers?.host;
    if (origin === undefined) return true;
    if (host === undefined) return false;
    try { return new URL(origin).host === host; } catch { return false; }
}

function sendJson(response, status, body) {
    const payload = JSON.stringify(body);
    response.writeHead(status, {
        'content-type': 'application/json; charset=utf-8',
        'cache-control': 'no-store',
        'content-length': Buffer.byteLength(payload),
    });
    response.end(payload);
}

/* ───────────────────────── 权限天花板 ───────────────────────── */

function inside(child, root) {
    if (!child || !root) return false;
    const a = resolve(String(child));
    const b = resolve(String(root));
    if (process.platform === 'win32') {
        const la = a.toLowerCase();
        const lb = b.toLowerCase();
        return la === lb || la.startsWith(lb.endsWith('\\') ? lb : lb + '\\');
    }
    return a === b || a.startsWith(b.endsWith('/') ? b : b + '/');
}

function unique(list) {
    const out = [];
    const seen = new Set();
    for (const item of list) {
        if (!item) continue;
        const key = process.platform === 'win32' ? String(item).toLowerCase() : String(item);
        if (seen.has(key)) continue;
        seen.add(key);
        out.push(String(item));
    }
    return out;
}

/** 把宿主给的策略规范成内部形状。 */
export function permissionFromPolicy(policy, source = 'sandboxPolicy') {
    if (!policy || typeof policy !== 'object') return null;
    const mode = MODES.includes(policy.mode) ? policy.mode : null;
    const roots = unique([
        ...(policy.workspaceRoot ? [policy.workspaceRoot] : []),
        ...(Array.isArray(policy.additionalWritableRoots) ? policy.additionalWritableRoots : []),
        ...(Array.isArray(policy.writableRoots) ? policy.writableRoots : []),
    ].filter((r) => typeof r === 'string' && r.trim()));
    if (!mode && roots.length === 0) return null;
    return {
        mode: mode ?? 'read-only',
        // 只读就是哪儿都不许写，根目录留着会骗人。
        writableRoots: (mode ?? 'read-only') === 'read-only' ? [] : roots,
        source,
        ...(policy.sessionId ? { sessionId: String(policy.sessionId) } : {}),
    };
}

/** 退化路径：宿主启动时的环境变量。没有工作区根就不给根（不拿宿主 cwd 顶替）。 */
export function permissionFromEnv(env = process.env) {
    const mode = String(env.DSH_PERMISSION_MODE || '').trim().toLowerCase();
    const root = String(env.DSH_WORKSPACE_ROOT || '').trim();
    if (!MODES.includes(mode) && !root) return null;
    return permissionFromPolicy({
        mode: MODES.includes(mode) ? mode : 'read-only',
        ...(root ? { workspaceRoot: root } : {}),
    }, 'env');
}

function unknownPermission(reason = '宿主没有暴露会话权限（sandboxPolicy 服务不可用，也没有 DSH_PERMISSION_MODE），按只读处理') {
    return { mode: 'read-only', writableRoots: [], source: 'unknown', unknown: true, reason };
}

/** 拒绝原因：说清楚是哪一条不满足，而不是一句「没权限」。 */
export function denialReason(permission) {
    if (!permission) return '没有宿主权限信息，按只读处理';
    if (permission.unknown) return permission.reason || '宿主权限未知，按只读处理';
    if (permission.mode === 'read-only') return permission.reason || '宿主权限是只读：下载与测速都不落盘';
    if (permission.mode === 'workspace-write' && permission.writableRoots.length === 0) {
        return '宿主是只写工作区，但没给出工作区根（缺 DSH_WORKSPACE_ROOT，也不拿宿主 cwd 顶替），按只读处理';
    }
    return '';
}

/** 按名字取服务（不依赖注入声明）。 */
function serviceOf(ctx, name) {
    if (!ctx) return undefined;
    try {
        const got = typeof ctx.get === 'function' ? ctx.get(name) : undefined;
        if (got) return got;
    } catch { /* 服务不存在 */ }
    try { return ctx[name]; } catch { return undefined; }
}

/** 会话对象：宿主工具上下文给的 agent → session。 */
function sessionOf(ctx, exec) {
    const direct = exec?.agent?.session;
    if (direct) return direct;
    const id = exec?.agent?.id;
    if (!id) return null;
    try { return serviceOf(ctx, 'sessions')?.get?.(id) ?? null; } catch { return null; }
}

/**
 * 当前会话的宿主策略。只信进程内的服务；拿不到会话就不猜（不退回部署默认值，
 * 否则一个只读会话会被当成默认的 workspace-write）。
 */
export function hostPolicy(ctx, exec) {
    const svc = serviceOf(ctx, 'sandboxPolicy');
    if (!svc || typeof svc.resolve !== 'function') return null;
    const session = sessionOf(ctx, exec);
    if (!session) return null;
    try { return svc.resolve({ session }); } catch { return null; }
}

/** 这次调用实际生效的权限。 */
export function permissionFor(ctx, exec) {
    return permissionFromPolicy(hostPolicy(ctx, exec)) ?? permissionFromEnv() ?? unknownPermission();
}

/**
 * 由「宿主策略 + 插件配置」算出这次调用能做什么。
 * 纯函数，方便单测；不读写磁盘。
 */
export function buildRuntime(policy, config) {
    const c = config ?? {};
    const permission = permissionFromPolicy(policy) ?? permissionFromEnv() ?? unknownPermission();

    const canWrite = permission.unknown !== true
        && permission.mode !== 'read-only'
        && (permission.mode === 'danger-full-access' || permission.writableRoots.length > 0);

    const workspaceRoot = (policy?.workspaceRoot && String(policy.workspaceRoot))
        || process.env.DSH_WORKSPACE_ROOT
        || process.cwd();

    // 配置里的白名单只能收窄：天花板外的根直接丢掉。
    const declared = (c.security?.allowedDestRoots ?? []).filter(Boolean).map(String);
    const narrowed = declared.filter((r) => permission.writableRoots.some((b) => inside(r, b)));
    const dropped = declared.filter((r) => !narrowed.includes(r));
    // 过期白名单：配置的根与当前工作区完全不重叠（常见于换机器/换工作区后沿用旧配置）。
    // 若照旧只认白名单，workspace-write 下会一个根都不剩、下载全被拒；宿主已经授权
    // 工作区可写，所以这里保留工作区根，白名单只在它命中的宿主可写根上生效。
    const staleWhitelist = permission.mode === 'workspace-write'
        && declared.length > 0
        && !declared.some((r) => inside(r, workspaceRoot) || inside(workspaceRoot, r));
    let allowed;
    if (!canWrite) allowed = [];
    else if (permission.mode === 'danger-full-access') {
        allowed = declared.length
            ? unique([...declared, ...(c.destDir ? [String(c.destDir)] : [])])
            : unique([...permission.writableRoots, ...(c.destDir ? [String(c.destDir)] : [])]);
    } else {
        // workspace-write：宿主可写根是天花板；白名单可收窄，但过期白名单锁不死工作区。
        allowed = !declared.length
            ? permission.writableRoots
            : !narrowed.length
                ? permission.writableRoots
                : staleWhitelist
                    ? unique([workspaceRoot, ...narrowed])
                    : narrowed;
    }

    // 数据目录（基准/历史/临时交接）必须住在「最终允许根」内，与内核 writeRoots 的判定保持一致；
    // 否则退到工作区（工作区不在允许根内时用第一个允许根）下的 .dsh-download-router。
    let dataDir = c.dataDir || join(process.env.DSH_HOME || process.cwd(), 'data', 'dsh-download-router');
    if (canWrite && !allowed.some((r) => inside(dataDir, r))) {
        const base = allowed.some((r) => inside(workspaceRoot, r)) ? workspaceRoot : (allowed[0] ?? workspaceRoot);
        dataDir = join(base, '.dsh-download-router');
    }

    const warnings = [];
    if (canWrite && permission.mode === 'workspace-write') {
        if (declared.length && !narrowed.length) {
            warnings.push(`配置的 security.allowedDestRoots 全部在宿主可写根之外（已忽略：${declared.join('；')}），按宿主可写根处理。`);
        } else if (staleWhitelist) {
            warnings.push(`配置的 security.allowedDestRoots 未覆盖当前工作区（${workspaceRoot}），视为旧工作区遗留；工作区根已保留，其余仍按白名单收窄${dropped.length ? `（天花板外已忽略：${dropped.join('；')}）` : ''}。建议清理 profile 里这份过时白名单。`);
        } else if (dropped.length) {
            warnings.push(`配置的 security.allowedDestRoots 有根在宿主可写根之外，已忽略：${dropped.join('；')}`);
        }
    }

    // 传输模式同样跟着天花板：只有宿主本来就是完整权限才允许 full。
    const transportFull = permission.mode === 'danger-full-access';

    // 默认落盘目录：受限会话里落到允许根内（工作区可写时是 <工作区>/downloads）。
    // 不这么做的话，配一个天花板外（或已被白名单收窄掉）的 destDir 第一次下载就被拒。
    const configuredDest = c.destDir ? String(c.destDir) : '';
    const destAllowed = Boolean(configuredDest) && allowed.some((r) => inside(configuredDest, r));
    const fallbackDest = allowed.some((r) => inside(workspaceRoot, r))
        ? join(workspaceRoot, 'downloads')
        : (allowed[0] ?? join(workspaceRoot, 'downloads'));
    if (canWrite && !transportFull && configuredDest && !destAllowed) {
        warnings.push(`配置的 destDir（${configuredDest}）不在允许的落盘根内，已改落到 ${fallbackDest}。`);
    }
    const destDir = !canWrite || transportFull
        ? (configuredDest || undefined)
        : (configuredDest && destAllowed ? configuredDest : fallbackDest);

    const cfg = {
        destDir,
        dataDir,
        mode: transportFull ? 'full' : 'sandbox',
        mirrors: c.mirrors !== false,
        timeoutMs: Number(c.timeoutMs ?? 600000),
        security: {
            allowPrivateHosts: c.security?.allowPrivateHosts === true,
            allowedDestRoots: allowed,
        },
        proxy: {
            url: c.proxy?.url || process.env.HTTPS_PROXY || process.env.https_proxy
                || process.env.HTTP_PROXY || process.env.http_proxy || 'http://127.0.0.1:7890',
            autoStart: c.proxy?.autoStart !== false,
            exe: c.proxy?.exe || '',
            configDir: c.proxy?.configDir || '',
            profile: c.proxy?.profile || '',
        },
        // 判定参数原样透传（内核有同名默认值）
        ...(c.probeConcurrency ? { probeConcurrency: Number(c.probeConcurrency) } : {}),
        ...(c.probeBytes ? { probeBytes: Number(c.probeBytes) } : {}),
        ...(c.failRatio ? { failRatio: Number(c.failRatio) } : {}),
        ...(c.floorRatio ? { floorRatio: Number(c.floorRatio) } : {}),
        ...(c.baselineTtlHours ? { baselineTtlHours: Number(c.baselineTtlHours) } : {}),
        ...(c.cookies ? { cookies: String(c.cookies) } : {}),
        permission,
    };

    return {
        permission, canWrite, cfg,
        refusal: canWrite ? '' : refusalText(permission),
        whitelist: { declared, applied: allowed, dropped, stale: staleWhitelist },
        warnings,
    };
}

export function describePermission(permission) {
    if (!permission) return '未知（按只读处理）';
    const label = MODE_LABEL[permission.mode] ?? permission.mode;
    const roots = permission.writableRoots?.length ? permission.writableRoots.join('；') : '无';
    return `${permission.mode}（${label}，来源 ${permission.source}）｜可写根：${roots}`;
}

function refusalText(permission) {
    const reason = denialReason(permission);
    return [
        `宿主权限不允许落盘：${describePermission(permission)}`,
        reason ? `原因：${reason}` : '',
        '下载与测速都会写文件，所以这次什么都没做。要落盘请让舰长把会话权限切到 workspace-write 或 danger-full-access。',
    ].filter(Boolean).join('\n');
}

/** 工具参数里的 mode 只能更严。 */
export function clampMode(requested, permission) {
    if (!requested || requested === 'auto') return undefined;
    if (requested === 'full' && permission?.mode !== 'danger-full-access') return 'sandbox';
    return requested;
}

/* ───────────────────────── CLI 调用 ───────────────────────── */

/**
 * 超时后连同子进程一起结束：
 * Windows 上 child.kill() 只结束 CLI 自己，正在跑的 curl / wget / python 会变成孤儿进程；
 * 用 taskkill /T 杀整棵进程树，失败再退回 child.kill()。
 */
function killProcessTree(child) {
    if (!child) return;
    if (process.platform === 'win32' && child.pid) {
        try {
            const killer = spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
            killer.on('error', () => { try { child.kill(); } catch { /* noop */ } });
            return;
        } catch { /* 退回 child.kill */ }
    }
    try { child.kill('SIGKILL'); } catch { /* noop */ }
}

/**
 * @param {'file'|'stdout'} capture
 *   file   —— 配置与结果都走临时文件（下载/测速本来就要落盘）。
 *   stdout —— 配置走 DL_CONFIG_JSON、结果走 stdout，一个临时文件都不建（只读也能查状态）。
 */
function runCli(args, cfg, timeoutMs, { capture = 'file', extraEnv } = {}) {
    return new Promise((resolvePromise) => {
        if (!CLI) {
            return resolvePromise({
                ok: false,
                error: '找不到 download-router 的 CLI（装依赖，或设 DL_ROUTER_CLI 指向 bin/dl.js）',
            });
        }

        const argv = [...args];
        const env = {
            ...process.env,
            DL_ALLOWED_DEST_ROOTS: (cfg.security?.allowedDestRoots ?? []).join(';'),
            // 权限随进程带下去：内核只认这几条环境变量 + 自己的判定，配置里的
            // permission 一律忽略（配置文件谁都能改，不能当权限来源）。
            DL_HOST_MODE: cfg.permission?.mode ?? 'read-only',
            DL_HOST_ROOTS: (cfg.permission?.writableRoots ?? []).join(';'),
            ...(extraEnv && typeof extraEnv === 'object' ? extraEnv : {}),
        };
        let resultFile = null;
        let cleanup = () => {};

        if (capture === 'stdout') {
            env.DL_CONFIG_JSON = JSON.stringify(cfg);
        } else {
            const dir = join(cfg.dataDir, 'tmp');
            try { mkdirSync(dir, { recursive: true }); } catch { /* 交给 CLI 报错 */ }
            const stamp = `${process.pid}-${Date.now()}`;
            const cfgFile = join(dir, `cfg-${stamp}.json`);
            resultFile = join(dir, `res-${stamp}.json`);
            writeFileSync(cfgFile, JSON.stringify(cfg), 'utf8');
            argv.push('--config', cfgFile, '--result', resultFile);
            cleanup = () => {
                try { unlinkSync(resultFile); } catch { /* noop */ }
                try { unlinkSync(cfgFile); } catch { /* noop */ }
            };
        }

        let p;
        try {
            p = spawn(process.execPath, [CLI, ...argv], {
                stdio: ['ignore', capture === 'stdout' ? 'pipe' : 'ignore', 'ignore'],
                windowsHide: true,
                cwd: dirname(CLI),
                env,
            });
        } catch (e) {
            cleanup();
            return resolvePromise({ ok: false, error: String(e?.message || e) });
        }

        let out = '';
        if (capture === 'stdout' && p.stdout) {
            p.stdout.setEncoding('utf8');
            p.stdout.on('data', (d) => { if (out.length < 8 * 1024 * 1024) out += d; });
        }

        const finish = (data) => { cleanup(); resolvePromise(data); };
        const timer = setTimeout(() => {
            killProcessTree(p);
            finish({ ok: false, error: `CLI 超时（${timeoutMs} ms）`, timedOut: true });
        }, timeoutMs);

        p.on('exit', (code) => {
            clearTimeout(timer);
            if (capture === 'stdout') {
                let data = null;
                try { data = JSON.parse(out); } catch { /* 读不到 */ }
                if (!data) return finish({ ok: false, error: `CLI 退出码 ${code}，stdout 里没有 JSON：${out.slice(0, 200)}` });
                return finish(data);
            }
            let data = null;
            try { data = JSON.parse(readFileSync(resultFile, 'utf8')); } catch { /* 读不到 */ }
            finish(data ?? { ok: false, error: `CLI 退出码 ${code}，没有结果文件` });
        });
        p.on('error', (e) => {
            clearTimeout(timer);
            finish({ ok: false, error: String(e.message || e) });
        });
    });
}

/* ───────────────────────── 工具 ───────────────────────── */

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
        else if (r.lastResort && r.note) lines.push(`ℹ ${r.note}`);
        if (r.sha256) lines.push(`sha256 ${r.sha256}`);
        return lines.join('\n');
    }
    const lines = [`下载失败：${r.reason || r.error || '未知原因'}`];
    if (r.permission) lines.push(`宿主权限：${r.permission}`);
    if (r.url) lines.push(`URL：${r.url}`);
    if (r.suggestedDest) lines.push(`建议落盘：${r.suggestedDest}`);
    if (r.fastest) lines.push(`最快的一条：${r.fastest.route}（${r.fastest.kbps} KB/s）`);
    if (r.hint) lines.push(r.hint);
    return lines.join('\n');
}

function sessionIdOf(exec) {
    const id = exec?.agent?.session?.id ?? exec?.agent?.id;
    return typeof id === 'string' && id ? id : null;
}

function makeDownloadTool({ ctx, config, log, tasks }) {
    const persistTasks = (dataDir) => {
        if (!tasks || !dataDir) return;
        try { writeTaskHistory(join(dataDir, 'tasks.json'), tasks.list()); } catch { /* 持久化失败不影响下载 */ }
    };
    return {
        name: DOWNLOAD_TOOL,
        description:
            '下载一个 URL 到本地。多路径调度全部在脚本内完成，不消耗模型推理：'
            + 'OpenSSL 栈（node/python）、系统栈（curl/wget/aria2c/IWR/BITS）、特殊路径（yt-dlp/git），'
            + '外加镜像变体（GitHub 加速、HF 镜像、npm 镜像）。所有候选一起匹配（分批并发），只单路下载；'
            + '低于基准 80% 判假 pass 就降级，全级不达标用 ≥ 基准 50% 的最快一条（标记 degraded），'
            + '再不行返回 fallback 让人工下。'
            + '落盘位置以宿主权限为上限：只读会话会直接拒绝，参数不能提权。'
            + '★ 凡是要联网取文件的都先走它，不要自己拼 curl/wget，也不要在 ops_bash 里直接跑 pip install / npm install 联网装包：'
            + '先 download_status 看权限与落盘白名单，再用 download 把 wheel / 安装包 / 仓库下到工作区，'
            + '最后离线安装（pip 用 pip install --no-index --find-links <下载目录>）。',
        parameters: {
            type: 'object',
            additionalProperties: false,
            properties: {
                url: { type: 'string', description: '要下载的 URL（http/https 直链）。' },
                dest: { type: 'string', description: '可选：落盘路径（含文件名）。不填则用配置的 destDir/<URL 文件名>。' },
                sha256: { type: 'string', description: '可选：期望的 SHA256；给了就会校验。' },
                timeoutMs: { type: 'number', description: '可选：单次下载预算（毫秒），默认取配置。' },
                mode: { type: 'string', enum: ['auto', 'sandbox', 'full'], description: '可选：传输模式；只能比宿主权限更严，请求 full 在受限会话里会被降成 sandbox。' },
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
        async execute(args, exec) {
            const url = String(args?.url ?? '');
            if (!url) return { text: '缺少 url。' };

            const rt = buildRuntime(hostPolicy(ctx, exec), config);
            if (!rt.canWrite) {
                log?.('info', `download ${url} → 拒绝（${rt.permission.mode}）`);
                return { text: rt.refusal, ok: false, path: '' };
            }

            const task = tasks?.create?.({
                url,
                dest: previewDest(args, rt.cfg),
                sessionId: sessionIdOf(exec),
            });
            if (task) persistTasks(rt.cfg.dataDir);
            let progressFile = '';
            let pollTimer = null;
            if (task) {
                try {
                    progressFile = join(rt.cfg.dataDir, 'tmp', `progress-${task.id}.json`);
                    mkdirSync(dirname(progressFile), { recursive: true });
                } catch { progressFile = ''; }
            }
            const pollProgress = () => {
                if (!task || !progressFile) return;
                let p = null;
                try { p = JSON.parse(readFileSync(progressFile, 'utf8')); } catch { return; }
                if (!p || typeof p !== 'object') return;
                const update = {};
                if (typeof p.phase === 'string') update.phase = p.phase;
                if (typeof p.detail === 'string') update.detail = p.detail;
                if (typeof p.dest === 'string' && p.dest) update.dest = p.dest;
                if (typeof p.route === 'string' && p.route) update.route = p.route;
                if (typeof p.via === 'string') update.via = p.via;
                if (typeof p.error === 'string') update.error = p.error;
                if (typeof p.degraded === 'boolean') update.degraded = p.degraded;
                for (const key of ['bytes', 'total', 'kbps']) {
                    if (p[key] === undefined) continue;
                    const n = Number(p[key]);
                    if (Number.isFinite(n)) update[key] = n;
                }
                tasks.patch(task.id, update);
            };
            if (task && progressFile) {
                pollTimer = setInterval(pollProgress, 200);
                if (typeof pollTimer.unref === 'function') pollTimer.unref();
            }

            const budget = Number(args?.timeoutMs ?? rt.cfg.timeoutMs) + 90_000;
            const cliArgs = [url];
            if (args?.dest) cliArgs.push('--dest', String(args.dest));
            if (args?.sha256) cliArgs.push('--sha256', String(args.sha256));
            if (args?.timeoutMs) cliArgs.push('--timeout', String(args.timeoutMs));
            const mode = clampMode(args?.mode, rt.permission);
            if (mode) cliArgs.push('--mode', mode);
            if (args?.special) cliArgs.push('--special', String(args.special));
            if (args?.refreshBaseline) cliArgs.push('--refresh');

            const r = await runCli(cliArgs, rt.cfg, budget, {
                extraEnv: progressFile ? { DL_PROGRESS_FILE: progressFile } : undefined,
            });
            if (pollTimer) clearInterval(pollTimer);
            pollProgress();
            if (progressFile) { try { unlinkSync(progressFile); } catch { /* noop */ } }
            if (task) {
                if (r.ok) {
                    tasks.finish(task.id, {
                        ok: true,
                        path: r.path ?? task.dest,
                        bytes: r.bytes,
                        total: r.bytes,
                        kbps: r.kbps,
                        route: r.route,
                        via: r.via,
                        ms: r.ms,
                        degraded: r.degraded,
                    });
                } else {
                    tasks.finish(task.id, {
                        ok: false,
                        error: r.reason || r.error || (r.timedOut ? '下载超时' : '未知原因'),
                        path: r.suggestedDest,
                        kbps: 0,
                    });
                }
                persistTasks(rt.cfg.dataDir);
            }
            log?.('info', `download ${url} → ${r.ok ? r.route : 'fallback'} (${r.kbps ?? 0} KB/s)`);
            const text = [summaryText(r), ...(rt.warnings ?? []).map((w) => `⚠ ${w}`)].join('\n');
            return { text, ok: Boolean(r.ok), path: r.path ?? r.suggestedDest ?? '' };
        },
    };
}

/** 把内核 --probe 的 JSON 结果排版成给模型看的多行摘要（纯函数，可单测）。 */
export function formatProbeText(url, r, fallbackPermission = '') {
    const results = r.results.slice().sort(
        (a, b) => (Number(a.tier) || 0) - (Number(b.tier) || 0) || (Number(b.kbps) || 0) - (Number(a.kbps) || 0),
    );
    const okCount = results.filter((x) => x.ok).length;
    const lines = [
        `探测 ${url}`,
        `分类 ${r.cls?.kind ?? 'unknown'}｜模式 ${r.env?.mode ?? '?'}｜代理 ${r.env?.proxy?.alive ? '在' : '不在'}｜候选 ${results.length} 条（可用 ${okCount} 条）`,
        `权限：${r.permission ?? fallbackPermission}`,
    ];
    for (const x of results) {
        const verdict = x.verdict === 'slow' ? '偏慢' : (x.verdict === 'fail' ? '失败' : '通过');
        const base = x.baselineKbps ? ` 基准 ${Math.round(x.baselineKbps)} KB/s（${Math.round((x.ratio ?? 0) * 100)}%）` : '';
        const speed = x.ok ? `${Math.round(Number(x.kbps) || 0)} KB/s` : (x.error || '不可用');
        const flags = [verdict, x.small ? '小文件' : ''].filter(Boolean).join(' ');
        lines.push(`  ${String(x.tier).padStart(2)}级 ${x.route}${x.via && x.via !== 'origin' ? '@' + x.via : ''}  ${speed}${base}  ${flags}`);
    }
    const best = results.filter((x) => x.ok && x.verdict === 'ok').sort((a, b) => (Number(b.kbps) || 0) - (Number(a.kbps) || 0))[0];
    lines.push(best
        ? `最快可用：${best.route}${best.via && best.via !== 'origin' ? '@' + best.via : ''}（${Math.round(Number(best.kbps) || 0)} KB/s）`
        : '没有可用路径。');
    return { text: lines.join('\n'), okCount, total: results.length };
}

function makeProbeTool({ ctx, config, log }) {
    return {
        name: PROBE_TOOL,
        description:
            '只探测不下载：对每条可用路径 × 镜像候选各试取一小段测速，返回各候选的可用性、速度、与基准的比值。'
            + '排障、选镜像、验证某条网络通不通时用它；不落盘目标文件（只读会话也能用，不写基准）。',
        parameters: {
            type: 'object',
            additionalProperties: false,
            properties: {
                url: { type: 'string', description: '要探测的 URL（http/https 直链）。' },
                refresh: { type: 'boolean', description: '可选：先重测基准（需要可写会话；只读会话不写基准）。' },
            },
            required: ['url'],
        },
        output: {
            schema: { type: 'object', additionalProperties: false, properties: { text: { type: 'string' } }, required: ['text'] },
            render(_a, v) { return [{ type: 'text', text: String(v?.text ?? '') }]; },
        },
        timeoutMs: 180_000,
        async execute(args, exec) {
            const url = String(args?.url ?? '');
            if (!url) return { text: '缺少 url。' };
            const rt = buildRuntime(hostPolicy(ctx, exec), config);
            const cliArgs = ['--probe', url];
            if (args?.refresh) cliArgs.push('--refresh');
            const r = await runCli(cliArgs, rt.cfg, 180_000, { capture: 'stdout' });
            if (!r || r.ok === false || r.blocked) {
                const reason = r?.reason || r?.error || '未知错误';
                const extra = r?.permission ? `\n宿主权限：${r.permission}` : '';
                return { text: `探测失败：${reason}${extra}` };
            }
            if (!Array.isArray(r.results)) {
                return { text: `探测失败：${r.reason || r.error || '没有返回候选结果'}` };
            }
            const formatted = formatProbeText(url, r, describePermission(rt.permission));
            log?.('info', `probe ${url} → ${formatted.okCount}/${formatted.total} 可用`);
            return { text: formatted.text };
        },
    };
}

function makeStatusTool({ ctx, config }) {
    return {
        name: STATUS_TOOL,
        description:
            '查下载调度器状态：当前权限天花板、落盘目录与白名单、代理、各传输后端是否可用、基准速度、路径表。'
            + '只读会话也能用（不落盘）。开始任何联网下载或装包（pip/npm/模型/仓库）之前先看它；'
            + '排「为什么慢/为什么失败」时也先看它。',
        parameters: { type: 'object', additionalProperties: false, properties: {} },
        output: {
            schema: { type: 'object', additionalProperties: false, properties: { text: { type: 'string' } }, required: ['text'] },
            render(_a, v) { return [{ type: 'text', text: String(v?.text ?? '') }]; },
        },
        timeoutMs: 90_000,
        async execute(_args, exec) {
            const rt = buildRuntime(hostPolicy(ctx, exec), config);
            const r = await runCli(['--status'], rt.cfg, 90_000, { capture: 'stdout' });
            if (!r || r.ok === false) return { text: `状态读取失败：${r?.error ?? '未知'}` };
            const t = r.env?.tools ?? {};
            const tools = Object.entries(t).map(([k, v]) => `${k}=${v ? 'ok' : '—'}`).join('  ');
            const lines = [
                `版本：download-router ${r.version ?? '未知'}`,
                `权限：${r.permission?.text ?? describePermission(rt.permission)}${rt.canWrite ? '' : '（只读：下载与测速会被拒绝）'}`,
                `落盘目录：${rt.cfg.destDir ?? '（未配置，完整权限下用系统「下载」目录）'}`,
                `落盘白名单：${rt.whitelist?.applied?.length ? rt.whitelist.applied.join('；') : '无'}`,
                ...(rt.warnings ?? []).map((w) => `⚠ ${w}`),
                `数据目录：${rt.cfg.dataDir}${rt.canWrite ? '' : '（只读，不落盘）'}`,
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

function makeBaselineTool({ ctx, config }) {
    return {
        name: BASELINE_TOOL,
        description:
            '重测下载基准：对每条可用路径 × 每类目标各取样 1 MB，按当前传输模式存档。'
            + '部署后、换网络、开关代理之后跑一次；平时会自动按 24 小时过期重测。'
            + '测速要写基准文件，所以只读会话会被拒绝；存档位置同样以宿主权限为上限。',
        parameters: {
            type: 'object', additionalProperties: false,
            properties: { mode: { type: 'string', enum: ['auto', 'sandbox', 'full'] } },
        },
        output: {
            schema: { type: 'object', additionalProperties: false, properties: { text: { type: 'string' } }, required: ['text'] },
            render(_a, v) { return [{ type: 'text', text: String(v?.text ?? '') }]; },
        },
        timeoutMs: 8 * 60_000,
        async execute(args, exec) {
            const rt = buildRuntime(hostPolicy(ctx, exec), config);
            if (!rt.canWrite) return { text: rt.refusal };

            const cliArgs = ['--baseline'];
            const mode = clampMode(args?.mode, rt.permission);
            if (mode) cliArgs.push('--mode', mode);

            const r = await runCli(cliArgs, rt.cfg, 8 * 60_000);
            if (!r || r.ok === false) {
                return { text: [`基准测量失败：${r?.reason || r?.error || '未知'}`, r?.permission ? `宿主权限：${r.permission}` : ''].filter(Boolean).join('\n') };
            }
            const rows = Object.entries(r.speeds ?? {}).map(([k, v]) => `  ${k}: ${v.ok ? `${v.kbps} KB/s` : `失败（${v.error ?? '?'}）`}`);
            const where = r.persisted ? `已存档 ${r.path}` : `未存档：${r.persistReason ?? '宿主权限不允许写基准文件'}`;
            return { text: [`基准已更新：${r.mode} 模式 / 代理 ${r.proxy ? '开' : '关'} / ${r.generatedAt}｜${where}`, ...rows].join('\n') };
        },
    };
}

function mountTaskRoutes(ctx, tasks, log) {
    try {
        ctx.inject(['webServer'], (webCtx) => {
            const webServer = webCtx.get?.('webServer') ?? webCtx.webServer;
            if (!webServer || typeof webServer.register !== 'function') {
                log?.('warn', '这个 profile 没有 webServer：下载面板不可用（工具不受影响）');
                return;
            }
            const rejected = (request, response) => {
                const connection = webCtx.get?.('connection') ?? webCtx.connection;
                const rejection = connection?.requestRejection?.(request);
                if (rejection === undefined) return false;
                response.statusCode = rejection;
                response.end();
                return true;
            };
            const dispose = webServer.register({
                kind: 'exact',
                path: '/api/download-router/tasks',
                handler: (request, response) => {
                    if (rejected(request, response)) return;
                    const method = String(request.method ?? 'GET').toUpperCase();
                    if (method !== 'GET' && method !== 'HEAD') {
                        sendJson(response, 405, { ok: false, error: 'GET only' });
                        return;
                    }
                    if (!sameOrigin(request)) {
                        sendJson(response, 403, { ok: false, error: '仅接受同源请求' });
                        return;
                    }
                    sendJson(response, 200, {
                        ok: true,
                        tasks: tasks.list(),
                        active: tasks.activeCount(),
                        now: Date.now(),
                    });
                },
            });
            if (typeof webCtx.effect === 'function' && typeof dispose === 'function') {
                webCtx.effect(() => dispose, 'dsh-download-router: tasks route');
            }
            log?.('info', '下载任务端点已注册（/api/download-router/tasks）');
        });
    } catch (e) {
        log?.('warn', `tasks route registration failed — ${e?.message ?? e}`);
    }
}

export function apply(ctx, config) {
    const log = (level, message) => {
        try { ctx.logger?.(level, `[download-router] ${message}`); } catch { /* noop */ }
    };

    if (!CLI) {
        log('warn', '找不到 download-router CLI：装依赖，或设 DL_ROUTER_CLI 指向 bin/dl.js');
    } else {
        log('info', `CLI = ${CLI}`);
    }
    log('info', `权限口径：${describePermission(permissionFor(ctx))}`);

    const tasks = createTaskRegistry();
    for (const candidate of taskHistoryCandidates(config)) {
        if (!existsSync(candidate)) continue;
        const saved = readTaskHistory(candidate);
        if (!saved.length) continue;
        const loaded = tasks.hydrate(saved);
        if (loaded) log('info', `已载入 ${loaded} 条历史下载任务（${candidate}）`);
        break;
    }

    for (const [tool, label] of [
        [makeDownloadTool({ ctx, config, log, tasks }), DOWNLOAD_TOOL],
        [makeStatusTool({ ctx, config }), STATUS_TOOL],
        [makeBaselineTool({ ctx, config }), BASELINE_TOOL],
        [makeProbeTool({ ctx, config, log }), PROBE_TOOL],
    ]) {
        try {
            const dispose = ctx.tools.register(tool);
            if (typeof dispose === 'function') ctx.effect(() => dispose, `dsh-download-router: ${label}`);
            log('info', `${label} registered`);
        } catch (e) {
            log('warn', `${label} registration failed — ${e?.message ?? e}`);
        }
    }

    mountTaskRoutes(ctx, tasks, log);
}
