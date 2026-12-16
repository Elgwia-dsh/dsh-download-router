/**
 * dsh-download-router — 自检
 *
 *   node test.mjs
 *
 * 只测纯逻辑（权限天花板的裁定），不起 CLI、不联网、不落盘。
 */
import assert from 'node:assert';
import { join } from 'node:path';
import {
    buildRuntime, permissionFromPolicy, permissionFromEnv, clampMode, describePermission, MODES,
    createTaskRegistry, fileNameFromUrl,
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

console.log(`${pass} passed, ${fail} failed`);
process.exitCode = fail ? 1 : 0;
