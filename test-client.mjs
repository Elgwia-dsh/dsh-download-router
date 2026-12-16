/**
 * dsh-download-router — 客户端自检（离线，不联网）
 *
 *   node test-client.mjs
 *
 * 用最小的 React / window 桩验证：
 *   · client.js 能被 __ModuleLoader__ 注册成 dsh-multiroute-dl
 *   · slots 注册在 conversation.session.header.actions（order 110 > ComfyUI 的 100）
 *     与 shell.overlay
 *   · 轮询到新任务时自动打开面板
 *   · 两个组件在初始/有任务状态下渲染不抛错
 */
import assert from 'node:assert';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const here = dirname(fileURLToPath(import.meta.url));
const source = readFileSync(join(here, 'client', 'client.js'), 'utf8');

let pass = 0;
let fail = 0;
async function t(name, fn) {
    try { await fn(); pass++; console.log(`ok   ${name}`); }
    catch (e) { fail++; console.log(`FAIL ${name}\n     ${e?.stack ?? e}`); }
}

let registration = null;
const fetchCalls = [];
let payload = { ok: true, tasks: [], active: 0 };
const fakeReact = {
    createElement(...args) { return { type: args[0], props: args[1] ?? {}, children: args.slice(2) }; },
    useState(initial) { return [typeof initial === 'function' ? initial() : initial, () => {}]; },
    useEffect() { /* 测试里不跑副作用 */ },
    useRef(value) { return { current: value }; },
};
const timers = new Set();
const fakeWindow = {
    __ModuleLoader__: { load(reg) { registration = reg; } },
    localStorage: { getItem() { return null; }, setItem() { /* noop */ } },
    innerWidth: 1400,
    innerHeight: 900,
    setInterval(fn, ms) { const id = setInterval(fn, ms); timers.add(id); return id; },
    clearInterval(id) { timers.delete(id); clearInterval(id); },
};
const fakeDocument = {
    head: { appendChild() { /* noop */ } },
    createElement() { return { setAttribute() { /* noop */ }, remove() { /* noop */ }, textContent: '' }; },
};
const fakeFetch = async (url) => {
    fetchCalls.push(url);
    return { ok: true, status: 200, async json() { return payload; } };
};

vm.runInNewContext(source, {
    window: fakeWindow,
    document: fakeDocument,
    fetch: fakeFetch,
    localStorage: fakeWindow.localStorage,
    setInterval: fakeWindow.setInterval,
    clearInterval: fakeWindow.clearInterval,
    URL, Date, Math, Number, String, Array, Object, JSON, Set, Map, Promise,
    console, setTimeout, clearTimeout,
});

await t('client.js 以包名注册模块工厂', () => {
    assert.ok(registration, '没有调用 __ModuleLoader__.load');
    assert.equal(registration.id, 'dsh-multiroute-dl');
    assert.equal(typeof registration.factory, 'function');
});

const mod = registration.factory((name) => {
    if (name === 'react') return fakeReact;
    throw new Error(`unsupported require ${name}`);
});

await t('模块导出 inject 与 apply', () => {
    assert.deepEqual(mod.inject, ['slots', 'locale']);
    assert.equal(typeof mod.apply, 'function');
});

const regs = [];
const effectCleanups = [];
const fakeCtx = {
    locale: {
        register(ns, dicts) {
            assert.equal(ns, 'downloadRouter');
            assert.ok(dicts.zh && dicts.en);
            return () => {};
        },
        bind() { return (key) => key; },
    },
    slots: {
        register(meta, component) { return { ...meta, component }; },
        inject(_slot, cb) { regs.push(cb()); return () => {}; },
    },
    effect(fn) { const dispose = fn(); if (typeof dispose === 'function') effectCleanups.push(dispose); },
};

await t('注册会话头部触发按钮与 shell.overlay 面板', () => {
    mod.apply(fakeCtx);
    const header = regs.find((r) => r.name === 'conversation.session.header.actions');
    assert.ok(header, '缺少 conversation.session.header.actions 注册');
    assert.equal(header.id, 'download-router');
    assert.equal(header.order, 110);
    assert.ok(header.order > 100, '应排在 ComfyUI 面板按钮（order 100）右边');
    assert.equal(typeof header.component, 'function');
    const overlay = regs.find((r) => r.name === 'shell.overlay');
    assert.ok(overlay, '缺少 shell.overlay 注册');
    assert.equal(overlay.id, 'download-router.panel');
    assert.equal(typeof overlay.component, 'function');
});

await t('轮询拉取任务，新任务自动打开面板', async () => {
    payload = {
        ok: true,
        active: 1,
        tasks: [{
            id: 'dl-1', url: 'https://example.com/a.bin', dest: 'D:/dsh工作区/downloads/a.bin',
            state: 'running', phase: 'downloading', bytes: 512, total: 1024, kbps: 64,
            route: 'node-proxy', via: 'origin', startedAt: Date.now() - 1000, updatedAt: Date.now(),
        }],
    };
    await new Promise((r) => setTimeout(r, 20));
    assert.ok(fetchCalls.includes('/api/download-router/tasks'), '应轮询同源任务接口');
});

await t('Trigger 与 Panel 渲染不抛错', () => {
    const header = regs.find((r) => r.name === 'conversation.session.header.actions');
    const overlay = regs.find((r) => r.name === 'shell.overlay');
    const triggerTree = header.component({});
    assert.ok(triggerTree, 'Trigger 应返回元素');
    const panelTree = overlay.component({});
    assert.ok(panelTree, 'Panel 应返回元素（新任务已自动打开）');
    const text = JSON.stringify(panelTree);
    assert.ok(text.includes('https://example.com/a.bin'), '面板应展示下载地址');
    assert.ok(text.includes('a.bin'), '面板应展示落盘路径/文件名');
});

for (const dispose of effectCleanups) {
    try { dispose(); } catch { /* noop */ }
}
for (const id of [...timers]) clearInterval(id);

console.log(`\n${pass} passed, ${fail} failed`);
process.exitCode = fail ? 1 : 0;
