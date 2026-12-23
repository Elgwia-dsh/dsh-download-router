/**
 * dsh-multiroute-dl — 插件 × 内核 权限契约测试
 *
 * 插件 buildRuntime 算出的 cfg 会原样写成配置文件交给内核 CLI，同时通过环境变量
 * DL_HOST_MODE / DL_HOST_ROOTS 注入同一份宿主权限。这里把同一份 policy + config
 * 分别喂给插件 buildRuntime 与内核 resolveConfig，断言最终的允许根、落盘目录、
 * 数据目录一致——防止两端各写一遍权限收窄后再漂移。
 *
 * 内核不在本仓库里：本地开发默认放在旁边的 ../download-router；找不到时明确失败（exit 1），不得静默跳过。
 */
import assert from 'node:assert';
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { buildRuntime } from './dsh/index.js';

const here = dirname(fileURLToPath(import.meta.url));
const kernelCandidates = [
    process.env.DL_KERNEL_INDEX,
    join(here, '..', 'download-router', 'lib', 'index.js'),
    join(here, 'node_modules', 'multiroute-dl', 'lib', 'index.js'),
].filter(Boolean);
const kernelPath = kernelCandidates.find((p) => existsSync(p));
if (!kernelPath) {
    console.error('FAIL 契约测试：找不到内核（设 DL_KERNEL_INDEX，或把 download-router 放到旁边）');
    process.exit(1);
}
const kernel = await import(pathToFileURL(resolve(kernelPath)).href);
const { resolveConfig, permissionFromEnv } = kernel;

let pass = 0;
let fail = 0;
function t(name, fn) {
    try { fn(); pass++; console.log(`ok   ${name}`); }
    catch (e) { fail++; console.log(`FAIL ${name}\n     ${e?.stack ?? e}`); }
}

function norm(p) {
    if (p === undefined || p === null) return p;
    let s = String(p);
    try { s = realpathSync(s); } catch { /* 不存在就按字面比较 */ }
    return resolve(s).replace(/[\\/]+$/, '').toLowerCase();
}
function normList(list) {
    return (list ?? []).map(norm).sort();
}
function assertSame(label, pluginValue, kernelValue, list = false) {
    const a = list ? normList(pluginValue) : norm(pluginValue);
    const b = list ? normList(kernelValue) : norm(kernelValue);
    assert.deepEqual(b, a, `${label} 不一致：插件=${JSON.stringify(pluginValue)} 内核=${JSON.stringify(kernelValue)}`);
}

/** 模拟 CLI：插件把 cfg 写文件 + 用 DL_HOST_MODE / DL_HOST_ROOTS 注入宿主权限。 */
function runKernelSide(rt) {
    const envPermission = permissionFromEnv({
        DL_HOST_MODE: rt.cfg.permission?.mode ?? 'read-only',
        DL_HOST_ROOTS: (rt.cfg.permission?.writableRoots ?? []).join(';'),
    });
    const explicit = envPermission ? { permission: envPermission } : {};
    return resolveConfig(rt.cfg, explicit);
}

function checkContract(name, policy, config) {
    t(`契约: ${name}`, () => {
        const rt = buildRuntime(policy, config);
        const kcfg = runKernelSide(rt);
        assert.equal(kcfg.permission?.mode ?? 'read-only', rt.permission.mode, '权限模式不一致');
        assertSame('allowedDestRoots', rt.cfg.security.allowedDestRoots, kcfg.security.allowedDestRoots, true);
        assertSame('dataDir', rt.cfg.dataDir, kcfg.dataDir);
        // 只读会话插件不给 destDir（undefined），内核会保留默认 ~/Downloads——它不是落盘白名单，不比较
        if (rt.canWrite) assertSame('destDir', rt.cfg.destDir, kcfg.destDir);
        else assert.deepEqual(rt.cfg.security.allowedDestRoots, []);
    });
}

const base = mkdtempSync(join(tmpdir(), 'dr-contract-'));
const WS = join(base, 'ws');
const EXTRA = join(base, 'extra');
const CACHE = join(base, 'cache');
mkdirSync(WS, { recursive: true });
mkdirSync(EXTRA, { recursive: true });
mkdirSync(CACHE, { recursive: true });

try {
    checkContract('workspace-write 无白名单',
        { mode: 'workspace-write', workspaceRoot: WS },
        { destDir: join(WS, '_downloads'), dataDir: join(WS, 'data') });

    checkContract('workspace-write 默认 destDir 落到 <工作区>/downloads',
        { mode: 'workspace-write', workspaceRoot: WS },
        { dataDir: join(WS, 'data') });

    checkContract('workspace-write 天花板外 destDir 退回允许根',
        { mode: 'workspace-write', workspaceRoot: WS },
        { destDir: join(CACHE, 'downloads'), dataDir: join(WS, 'data') });

    checkContract('workspace-write 白名单收窄到子目录（dataDir 不在其中）',
        { mode: 'workspace-write', workspaceRoot: WS },
        { destDir: join(WS, '_downloads'), dataDir: join(CACHE, 'data'), security: { allowedDestRoots: [join(WS, '_downloads')] } });

    checkContract('workspace-write 数据目录本来就在白名单子目录内',
        { mode: 'workspace-write', workspaceRoot: WS },
        { destDir: join(WS, '_downloads'), dataDir: join(WS, '_downloads', '.dsh-download-router'), security: { allowedDestRoots: [join(WS, '_downloads')] } });

    checkContract('workspace-write 过期白名单（全部在宿主可写根外）保留工作区',
        { mode: 'workspace-write', workspaceRoot: WS },
        { destDir: join(WS, '_downloads'), dataDir: join(WS, 'data'), security: { allowedDestRoots: [join(CACHE, 'old')] } });

    checkContract('workspace-write 过期白名单 + 一条额外可写根命中',
        { mode: 'workspace-write', workspaceRoot: WS, additionalWritableRoots: [EXTRA] },
        { destDir: join(EXTRA, 'downloads'), dataDir: join(EXTRA, 'data'), security: { allowedDestRoots: [EXTRA, join(CACHE, 'old')] } });

    checkContract('danger-full-access 无白名单（写根 + destDir）',
        { mode: 'danger-full-access', workspaceRoot: WS, additionalWritableRoots: [EXTRA] },
        { destDir: join(WS, '_downloads'), dataDir: join(WS, 'data') });

    checkContract('danger-full-access 配置白名单原样生效',
        { mode: 'danger-full-access', workspaceRoot: WS },
        { destDir: join(WS, '_downloads'), dataDir: join(WS, 'data'), security: { allowedDestRoots: [join(WS, '_downloads')] } });

    checkContract('danger-full-access 白名单收窄且 dataDir 不在其中',
        { mode: 'danger-full-access', workspaceRoot: WS },
        { destDir: join(WS, '_downloads'), dataDir: join(CACHE, 'data'), security: { allowedDestRoots: [join(WS, '_downloads')] } });

    checkContract('read-only：两边都不许写',
        { mode: 'read-only', workspaceRoot: WS },
        { destDir: join(WS, '_downloads'), dataDir: join(WS, 'data') });

    checkContract('无权限信息：两边都按只读',
        null,
        { destDir: join(WS, '_downloads'), dataDir: join(WS, 'data') });
} finally {
    rmSync(base, { recursive: true, force: true });
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exitCode = fail ? 1 : 0;
