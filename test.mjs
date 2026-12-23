/**
 * dsh-download-router — 自检
 *
 *   node test.mjs
 *
 * 只测纯逻辑（权限天花板的裁定），不起 CLI、不联网、不落盘。
 */
import assert from 'node:assert';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
    buildRuntime, permissionFromPolicy, permissionFromEnv, clampMode, describePermission, MODES,
    createTaskRegistry, fileNameFromUrl, apply, PROBE_TOOL,
    readTaskHistory, writeTaskHistory, taskHistoryCandidates, formatProbeText, redactUrlForDisplay,
  CANCEL_TOOL,
} from './dsh/index.js';

let pass = 0;
let fail = 0;
function t(name, fn) {
    try { fn(); pass++; console.log(`ok   ${name}`); }
    catch (e) { fail++; console.log(`FAIL ${name}\n     ${e?.message ?? e}`); }
}

/** 固定环境变量，避免宿主环境干扰。 */
function withEnv(env, fn) {
    const keys = ['DSH_PERMISSION_MODE', 'DSH_WORKSPACE_ROOT', 'DSH_HOME', 'HTTPS_PROXY', 'https_proxy', 'HTTP_PROXY', 'http_proxy'];
    const saved = Object.fromEntries(keys.map((k) => [k, process.env[k]]));
    for (const k of keys) delete process.env[k];
    Object.assign(process.env, env);
    try { return fn(); } finally {
        for (const k of keys) {
            if (saved[k] === undefined) delete process.env[k];
            else process.env[k] = saved[k];
        }
    }
}

const WS = 'D:\\dsh工作区';

t('模式取值与 DSH 一致', () => {
    assert.deepEqual([...MODES], ['read-only', 'workspace-write', 'danger-full-access']);
});

t('策略规范化：只读没有可写根', () => {
    const p = permissionFromPolicy({ mode: 'read-only', workspaceRoot: WS });
    assert.equal(p.mode, 'read-only');
    assert.deepEqual(p.writableRoots, []);
    assert.equal(p.source, 'sandboxPolicy');
});

t('策略规范化：工作区 + 额外授予目录都算可写', () => {
    const p = permissionFromPolicy({ mode: 'workspace-write', workspaceRoot: WS, additionalWritableRoots: ['E:\\dsh-home'] });
    assert.deepEqual(p.writableRoots, [WS, 'E:\\dsh-home']);
});

t('宿主没给策略时，环境变量兜底', () => {
    withEnv({ DSH_PERMISSION_MODE: 'workspace-write', DSH_WORKSPACE_ROOT: WS }, () => {
        const p = permissionFromEnv();
        assert.equal(p.mode, 'workspace-write');
        assert.deepEqual(p.writableRoots, [WS]);
    });
});

t('环境里也没有 → null', () => {
    withEnv({}, () => assert.equal(permissionFromEnv(), null));
});

t('只读会话：下载与测速都不许写', () => {
    withEnv({}, () => {
        const rt = buildRuntime({ mode: 'read-only', workspaceRoot: WS }, {});
        assert.equal(rt.canWrite, false);
        assert.deepEqual(rt.cfg.security.allowedDestRoots, []);
        assert.match(rt.refusal, /只读/);
    });
});

t('谁也没给权限 → 按只读处理（fail closed）', () => {
    withEnv({}, () => {
        const rt = buildRuntime(null, {});
        assert.equal(rt.canWrite, false);
        assert.equal(rt.permission.unknown, true);
        assert.match(rt.refusal, /只读/);
    });
});

t('只写工作区：允许根就是工作区', () => {
    withEnv({}, () => {
        const rt = buildRuntime({ mode: 'workspace-write', workspaceRoot: WS }, {});
        assert.equal(rt.canWrite, true);
        assert.deepEqual(rt.cfg.security.allowedDestRoots, [WS]);
        assert.equal(rt.cfg.mode, 'sandbox');
    });
});

t('配置里的白名单只能收窄：天花板外的根被丢掉', () => {
    withEnv({}, () => {
        const rt = buildRuntime({ mode: 'workspace-write', workspaceRoot: WS }, {
            security: { allowedDestRoots: [join(WS, '_downloads'), 'C:\\Windows\\Temp'] },
        });
        assert.deepEqual(rt.cfg.security.allowedDestRoots, [join(WS, '_downloads')]);
    });
});

t('旧工作区遗留的白名单锁不死当前工作区（全部在天花板外）', () => {
    withEnv({}, () => {
        const rt = buildRuntime({ mode: 'workspace-write', workspaceRoot: WS }, {
            security: { allowedDestRoots: ['C:\\Users\\old\\Downloads', 'C:\\Users\\old\\default-workspace'] },
        });
        assert.equal(rt.canWrite, true);
        assert.deepEqual(rt.cfg.security.allowedDestRoots, [WS]);
        assert.equal(rt.whitelist.stale, true);
        assert.match(rt.warnings.join('\n'), /allowedDestRoots/);
        assert.equal(rt.cfg.destDir, join(WS, 'downloads'));
    });
});

t('旧工作区白名单里有一条还在宿主可写根内：工作区根保留，另一条仍收窄', () => {
    withEnv({}, () => {
        const extra = 'E:\\extra';
        const rt = buildRuntime({
            mode: 'workspace-write', workspaceRoot: WS, additionalWritableRoots: [extra],
        }, {
            security: { allowedDestRoots: [extra, 'C:\\Users\\old\\default-workspace'] },
        });
        assert.deepEqual(rt.cfg.security.allowedDestRoots, [WS, extra]);
        assert.equal(rt.whitelist.stale, true);
        assert.match(rt.warnings.join('\n'), /未覆盖当前工作区/);
    });
});

t('白名单命中工作区内的子目录时仍按它收窄，不额外放开工作区根', () => {
    withEnv({}, () => {
        const rt = buildRuntime({ mode: 'workspace-write', workspaceRoot: WS }, {
            security: { allowedDestRoots: [join(WS, '_downloads')] },
        });
        assert.deepEqual(rt.cfg.security.allowedDestRoots, [join(WS, '_downloads')]);
        assert.equal(rt.whitelist.stale, false);
        assert.equal(rt.cfg.destDir, join(WS, '_downloads'));
    });
});

t('destDir 不在白名单收窄后的允许根内 → 退回允许根', () => {
    withEnv({}, () => {
        const rt = buildRuntime({ mode: 'workspace-write', workspaceRoot: WS }, {
            destDir: join(WS, 'other'),
            security: { allowedDestRoots: [join(WS, '_downloads')] },
        });
        assert.equal(rt.cfg.destDir, join(WS, '_downloads'));
        assert.match(rt.warnings.join('\n'), /destDir/);
    });
});

t('数据目录越界时退回工作区内', () => {
    withEnv({}, () => {
        const rt = buildRuntime({ mode: 'workspace-write', workspaceRoot: WS }, {
            dataDir: 'E:\\dsh-home\\data\\dsh-download-router',
        });
        assert.equal(rt.cfg.dataDir, join(WS, '.dsh-download-router'));
    });
});

t('数据目录本来就在工作区内则保留', () => {
    withEnv({}, () => {
        const dir = join(WS, '.router-data');
        const rt = buildRuntime({ mode: 'workspace-write', workspaceRoot: WS }, { dataDir: dir });
        assert.equal(rt.cfg.dataDir, dir);
    });
});

t('白名单收窄到子目录时，数据目录也跟着搬进允许根', () => {
    withEnv({}, () => {
        const narrow = join(WS, '_downloads');
        const rt = buildRuntime({ mode: 'workspace-write', workspaceRoot: WS }, {
            dataDir: 'E:\\dsh-home\\data\\dsh-download-router',
            security: { allowedDestRoots: [narrow] },
        });
        assert.deepEqual(rt.cfg.security.allowedDestRoots, [narrow]);
        assert.equal(rt.cfg.dataDir, join(narrow, '.dsh-download-router'));
    });
});

t('完整权限但白名单收窄时，数据目录也落在允许根内', () => {
    withEnv({}, () => {
        const narrow = 'D:\\下载';
        const rt = buildRuntime({ mode: 'danger-full-access', workspaceRoot: WS }, {
            destDir: narrow,
            dataDir: 'E:\\elsewhere\\data',
            security: { allowedDestRoots: [narrow] },
        });
        assert.equal(rt.cfg.dataDir, join(narrow, '.dsh-download-router'));
    });
});

t('完整权限：配置白名单原样生效（不再叠加工作区）', () => {
    withEnv({}, () => {
        const rt = buildRuntime({ mode: 'danger-full-access', workspaceRoot: WS }, {
            destDir: 'D:\\下载',
            security: { allowedDestRoots: ['D:\\下载'] },
        });
        assert.equal(rt.canWrite, true);
        assert.equal(rt.cfg.mode, 'full');
        assert.deepEqual(rt.cfg.security.allowedDestRoots, ['D:\\下载']);
    });
});

t('完整权限但没配白名单：退到可写根 + destDir', () => {
    withEnv({}, () => {
        const rt = buildRuntime({ mode: 'danger-full-access', workspaceRoot: WS }, { destDir: 'D:\\下载' });
        assert.ok(rt.cfg.security.allowedDestRoots.includes(WS));
        assert.ok(rt.cfg.security.allowedDestRoots.includes('D:\\下载'));
    });
});

t('参数请求 full 不能超过天花板', () => {
    withEnv({}, () => {
        const rt = buildRuntime({ mode: 'workspace-write', workspaceRoot: WS }, {});
        assert.equal(clampMode('full', rt.permission), 'sandbox');
        assert.equal(clampMode('auto', rt.permission), undefined);
        const full = buildRuntime({ mode: 'danger-full-access', workspaceRoot: WS }, {});
        assert.equal(clampMode('full', full.permission), 'full');
    });
});

t('环境比策略更严时不放宽（策略说完整、环境说只读）', () => {
    withEnv({ DSH_PERMISSION_MODE: 'read-only' }, () => {
        // 策略来自宿主服务时以它为准；这里验证的是「没有策略」时才用环境，
        // 而环境是只读 → 不许写。
        const rt = buildRuntime(null, {});
        assert.equal(rt.canWrite, false);
    });
});

t('环境里只有模式、没有工作区根 → 不拿宿主 cwd 顶替，按只读', () => {
    withEnv({ DSH_PERMISSION_MODE: 'workspace-write' }, () => {
        const p = permissionFromEnv();
        assert.equal(p.mode, 'workspace-write');
        assert.deepEqual(p.writableRoots, []);
        const rt = buildRuntime(null, {});
        assert.equal(rt.canWrite, false);
        assert.match(rt.refusal, /工作区根/);
    });
});

t('默认落盘目录：受限会话落到 <工作区>/downloads', () => {
    withEnv({}, () => {
        const rt = buildRuntime({ mode: 'workspace-write', workspaceRoot: WS }, {});
        assert.equal(rt.cfg.destDir, join(WS, 'downloads'));
    });
});

t('配了一个天花板外的 destDir → 退回 <工作区>/downloads', () => {
    withEnv({}, () => {
        const rt = buildRuntime({ mode: 'workspace-write', workspaceRoot: WS }, { destDir: 'C:\\Users\\x\\Downloads' });
        assert.equal(rt.cfg.destDir, join(WS, 'downloads'));
    });
});

t('配了工作区内的 destDir 就照用', () => {
    withEnv({}, () => {
        const dir = join(WS, '_downloads');
        const rt = buildRuntime({ mode: 'workspace-write', workspaceRoot: WS }, { destDir: dir });
        assert.equal(rt.cfg.destDir, dir);
    });
});

t('完整权限下 destDir 未配置时不写死路径', () => {
    withEnv({}, () => {
        const rt = buildRuntime({ mode: 'danger-full-access', workspaceRoot: WS }, {});
        assert.equal(rt.cfg.destDir, undefined);
    });
});

t('权限描述可读', () => {
    const text = describePermission(permissionFromPolicy({ mode: 'workspace-write', workspaceRoot: WS }));
    assert.match(text, /workspace-write/);
    assert.match(text, /只写工作区/);
    assert.match(text, /D:\\dsh工作区/);
});

t('fileNameFromUrl 从 URL 取文件名', () => {
    assert.equal(fileNameFromUrl('https://example.com/a/b.zip?x=1'), 'b.zip');
    assert.equal(fileNameFromUrl('https://example.com/'), 'download.bin');
    assert.equal(fileNameFromUrl('not a url'), 'download.bin');
});

t('任务注册表：创建、进度更新、完成', () => {
    let now = 1000;
    const tasks = createTaskRegistry({ now: () => now });
    const task = tasks.create({ url: 'https://example.com/a.bin', dest: 'D:/x/a.bin' });
    assert.equal(task.state, 'running');
    assert.equal(task.phase, 'preparing');
    now = 2000;
    const patched = tasks.patch(task.id, { phase: 'downloading', bytes: 512, total: 1024, kbps: 64, route: 'node-proxy' });
    assert.equal(patched.phase, 'downloading');
    assert.equal(patched.bytes, 512);
    assert.equal(patched.kbps, 64);
    assert.equal(tasks.activeCount(), 1);
    now = 3000;
    const done = tasks.finish(task.id, { ok: true, path: 'D:/x/a.bin', bytes: 1024, kbps: 50, ms: 2000, route: 'node-proxy' });
    assert.equal(done.state, 'done');
    assert.equal(done.ok, true);
    assert.equal(done.total, 1024);
    assert.equal(done.finishedAt, 3000);
    assert.equal(tasks.activeCount(), 0);
    assert.equal(tasks.list().length, 1);
});

t('任务注册表：失败与修剪旧任务', () => {
    let now = 1000;
    const tasks = createTaskRegistry({ now: () => now, maxTasks: 2 });
    const a = tasks.create({ url: 'https://example.com/a.bin' });
    now = 2000;
    tasks.finish(a.id, { ok: false, error: 'boom' });
    assert.equal(tasks.get(a.id).state, 'failed');
    assert.equal(tasks.get(a.id).error, 'boom');
    now = 3000;
    tasks.create({ url: 'https://example.com/b.bin' });
    now = 4000;
    tasks.create({ url: 'https://example.com/c.bin' });
    assert.equal(tasks.list().length, 2);
    assert.equal(tasks.get(a.id), null);
});

t('任务历史：hydrate 把上次的 running 记为中断失败，完成项保留', () => {
    let now = 5000;
    const tasks = createTaskRegistry({ now: () => now, maxTasks: 10 });
    const loaded = tasks.hydrate([
        { id: 'old-running', url: 'https://example.com/a.bin', dest: 'D:/x/a.bin', state: 'running', phase: 'downloading', bytes: 10, total: 100, startedAt: 1000, updatedAt: 2000 },
        { id: 'old-done', url: 'https://example.com/b.bin', dest: 'D:/x/b.bin', state: 'done', ok: true, phase: 'done', bytes: 200, total: 200, kbps: 50, route: 'node-proxy', startedAt: 1500, finishedAt: 2500 },
        { id: 'old-failed', url: 'https://example.com/c.bin', state: 'failed', ok: false, error: 'HTTP 404', startedAt: 1600, finishedAt: 2600 },
        { id: 'old-done', url: 'duplicate', state: 'done' },
        { nope: true },
    ]);
    assert.equal(loaded, 3);
    const interrupted = tasks.get('old-running');
    assert.equal(interrupted.state, 'failed');
    assert.equal(interrupted.ok, false);
    assert.equal(interrupted.phase, 'failed');
    assert.match(interrupted.error, /中断/);
    assert.equal(interrupted.finishedAt, 5000);
    const done = tasks.get('old-done');
    assert.equal(done.state, 'done');
    assert.equal(done.ok, true);
    assert.equal(done.bytes, 200);
    assert.equal(done.route, 'node-proxy');
    const failed = tasks.get('old-failed');
    assert.equal(failed.state, 'failed');
    assert.equal(failed.error, 'HTTP 404');
    assert.equal(tasks.activeCount(), 0);
});

t('任务历史：文件读写 + 损坏文件返回空', () => {
    const dir = mkdtempSync(join(tmpdir(), 'dsh-dl-history-'));
    const file = join(dir, 'tasks.json');
    const tasks = createTaskRegistry({ now: () => 1000 });
    const task = tasks.create({ url: 'https://example.com/a.bin', dest: 'D:/x/a.bin' });
    tasks.finish(task.id, { ok: true, bytes: 10, kbps: 5, route: 'node-direct' });
    assert.equal(writeTaskHistory(file, tasks.list()), true);
    const saved = JSON.parse(readFileSync(file, 'utf8'));
    assert.equal(saved.version, 1);
    assert.equal(saved.tasks.length, 1);
    assert.equal(readTaskHistory(file)[0].id, task.id);
    const broken = join(dir, 'broken.json');
    writeFileSync(broken, '{not json');
    assert.deepEqual(readTaskHistory(broken), []);
    assert.deepEqual(readTaskHistory(join(dir, 'missing.json')), []);
    rmSync(dir, { recursive: true, force: true });
});

t('任务历史候选路径：配置数据目录优先且去重', () => {
    const env = { DSH_HOME: 'E:\\\\dsh-home', DSH_WORKSPACE_ROOT: 'D:\\\\dsh工作区' };
    const list = taskHistoryCandidates({ dataDir: 'X:\\\\data' }, env);
    assert.equal(list[0], join('X:\\\\data', 'tasks.json'));
    assert.ok(list.includes(join('E:\\\\dsh-home', 'data', 'dsh-download-router', 'tasks.json')));
    assert.ok(list.includes(join('D:\\\\dsh工作区', '.dsh-download-router', 'tasks.json')));
    assert.equal(new Set(list).size, list.length);
    const dedup = taskHistoryCandidates({ dataDir: join('E:\\\\dsh-home', 'data', 'dsh-download-router') }, env);
    assert.equal(dedup.filter((p) => p.toLowerCase() === join('E:\\\\dsh-home', 'data', 'dsh-download-router', 'tasks.json').toLowerCase()).length, 1);
});

t('apply 注册四个工具（含 download_probe）', () => {
    withEnv({}, () => {
        const names = [];
        const ctx = {
            logger() { /* noop */ },
            tools: { register(tool) { names.push(tool.name); return () => {}; } },
            effect() { /* noop */ },
        };
        apply(ctx, {});
        assert.deepEqual(names, ['download', 'download_cancel', 'download_status', 'download_baseline', PROBE_TOOL]);
        assert.equal(PROBE_TOOL, 'download_probe');
        assert.equal(CANCEL_TOOL, 'download_cancel');
    });
});

t('formatProbeText: 按层/速度排序并标出偏慢 / 失败 / 最快可用', () => {
    const out = formatProbeText('https://example.com/a.bin', {
        permission: 'danger-full-access（完整权限）',
        cls: { kind: 'overseas', host: 'example.com' },
        env: { mode: 'full', proxy: { alive: true } },
        results: [
            { tier: 1, route: 'node-direct', via: 'ghfast.top', ok: true, verdict: 'ok', kbps: 900, ratio: 1.1, baselineKbps: 800 },
            { tier: 1, route: 'node-proxy', via: 'origin', ok: true, verdict: 'slow', kbps: 100, ratio: 0.12, baselineKbps: 800 },
            { tier: 2, route: 'python-direct', via: 'origin', ok: false, verdict: 'fail', kbps: 0, error: 'HTTP 403' },
            { tier: 1, route: 'node-direct', via: 'origin', ok: true, verdict: 'ok', kbps: 1200, ratio: null, small: true },
        ],
    }, 'fallback-perm');
    assert.equal(out.okCount, 3);
    assert.equal(out.total, 4);
    assert.match(out.text, /候选 4 条（可用 3 条）/);
    assert.match(out.text, /node-direct@ghfast\.top\s+900 KB\/s 基准 800 KB\/s（110%）\s+通过/);
    assert.match(out.text, /node-proxy\s+100 KB\/s.*偏慢/);
    assert.match(out.text, /python-direct\s+HTTP 403\s+失败/);
    assert.match(out.text, /最快可用：node-direct（1200 KB\/s）/);
    const none = formatProbeText('https://example.com/x', {
        permission: 'read-only',
        cls: { kind: 'unknown' },
        env: { mode: 'sandbox', proxy: { alive: false } },
        results: [{ tier: 1, route: 'node-direct', via: 'origin', ok: false, verdict: 'fail', error: 'timeout' }],
    });
    assert.match(none.text, /没有可用路径/);
    assert.match(none.text, /代理 不在/);
});

t('凭据脱敏：面板/探测展示隐藏 URL userinfo 与敏感查询值，普通 URL 保持原样', () => {
    const raw = 'https://user:pass@example.com/a.bin?x=1&token=SECRET&sig=ABC';
    const red = redactUrlForDisplay(raw);
    assert.equal(red.includes('user'), false); assert.equal(red.includes('pass'), false); assert.equal(red.includes('SECRET'), false); assert.equal(red.includes('ABC'), false);
    assert.match(red, /x=1/);
    assert.equal(redactUrlForDisplay('https://example.com/a.bin?x=1'), 'https://example.com/a.bin?x=1');
    const out = formatProbeText(raw, { permission: 'read-only', cls: {}, env: {}, results: [] });
    assert.equal(out.text.includes('SECRET'), false); assert.equal(out.text.includes('user:pass'), false);
});

console.log(`${pass} passed, ${fail} failed`);
process.exitCode = fail ? 1 : 0;
