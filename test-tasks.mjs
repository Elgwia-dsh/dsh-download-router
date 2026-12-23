/**
 * dsh-multiroute-dl × Phase 1 TaskService 工具契约测试（真实内核 + 独立 Worker + 本地 HTTP）。
 * 覆盖 download 的 background/sync/checksum/verify/幂等复用/取消、download_status 查询与会话隔离、输出 schema 字段。
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { apply, DOWNLOAD_TOOL, STATUS_TOOL, CANCEL_TOOL } from './dsh/index.js';

const payload = Buffer.from(Array.from({ length: 1024 }, (_, i) => (i * 53 + 7) % 251));
const SHA = createHash('sha256').update(payload).digest('hex');
const MD5 = createHash('md5').update(payload).digest('hex');
const server = createServer((req, res) => {
    if (req.url === '/slow') {
        setTimeout(() => { try { res.writeHead(200, { 'content-type': 'application/octet-stream', 'content-length': 8 }); res.end('SLOWDATA'); } catch { /* noop */ } }, 2500);
        return;
    }
    res.writeHead(200, { 'content-type': 'application/octet-stream', 'content-length': payload.length });
    res.end(payload);
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const port = server.address().port;
const base = `http://127.0.0.1:${port}`;
const root = mkdtempSync(join(tmpdir(), 'dr-plugin-tasks-'));
const ws = join(root, 'ws');
const registered = new Map();
const logs = [];
const ctx = {
    logger(level, message) { logs.push(`${level}: ${message}`); },
    tools: { register(tool) { registered.set(tool.name, tool); return () => {}; } },
    effect() {},
    sandboxPolicy: { resolve() { return { mode: 'workspace-write', workspaceRoot: ws }; } },
};
apply(ctx, {
    dataDir: join(ws, '.tasks-data'),
    destDir: join(ws, 'downloads'),
    timeoutMs: 30000,
    security: { allowedDestRoots: [ws], allowPrivateHosts: true },
    proxy: { url: 'http://127.0.0.1:9', autoStart: false },
});
const execFor = (id) => ({ agent: { id: 'agent-' + id, session: { id } } });
const exec = execFor('session-a');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
function assertOutputShape(tool, out) {
    const props = tool.output.schema.properties;
    for (const key of Object.keys(out)) assert.ok(Object.prototype.hasOwnProperty.call(props, key), `${tool.name} output has undeclared field ${key}`);
    for (const key of tool.output.schema.required ?? []) assert.ok(out[key] !== undefined, `${tool.name} missing required output ${key}`);
}
async function waitDone(taskId, session = exec) {
    let last;
    for (let i = 0; i < 100; i++) {
        last = await registered.get(STATUS_TOOL).execute({ task_id: taskId }, session);
        if (/｜completed｜|｜failed｜|｜canceled｜/.test(last.text)) return last;
        await sleep(100);
    }
    throw new Error('task did not finish: ' + last?.text);
}
let pass = 0; let fail = 0;
async function t(name, fn) { try { await fn(); pass++; console.log('ok   ' + name); } catch (e) { fail++; console.log('FAIL ' + name + '\n     ' + (e?.stack || e)); } }
try {
    assert.deepEqual([...registered.keys()], ['download', 'download_cancel', 'download_status', 'download_baseline', 'download_probe']);

    await t('T01 background：立即 accepted/task_id，status 查询完成并落盘（旧 text/ok/path 保留）', async () => {
        const dest = join(ws, 'downloads', 'bg.bin');
        const dl = registered.get(DOWNLOAD_TOOL);
        const out = await dl.execute({ url: base + '/file', dest, sha256: SHA, executionMode: 'background', waitBudgetMs: 0 }, exec);
        assertOutputShape(dl, out);
        assert.equal(out.ok, true); assert.equal(out.accepted, true); assert.ok(out.task_id); assert.equal(out.status, 'queued');
        assert.match(out.text, /download_status/);
        assert.equal(existsSync(dest), false);
        const done = await waitDone(out.task_id);
        assert.match(done.text, /completed/); assert.match(done.text, /SHA256 已验证/);
        assert.equal(readFileSync(dest).equals(payload), true);
    });

    await t('T02 sync：一次返回 completed/path/bytes/sha256/verified，等待预算不是任务超时', async () => {
        const dest = join(ws, 'downloads', 'sync.bin');
        const dl = registered.get(DOWNLOAD_TOOL);
        const out = await dl.execute({ url: base + '/file', dest, checksum: { algo: 'sha256', value: SHA }, verify: 'always', executionMode: 'sync', waitBudgetMs: 8000 }, exec);
        assertOutputShape(dl, out);
        assert.equal(out.ok, true); assert.equal(out.status, 'completed'); assert.equal(out.path.toLowerCase(), dest.toLowerCase());
        assert.equal(out.bytes, payload.length); assert.equal(out.sha256, SHA); assert.equal(out.verified, true);
        assert.equal(out.wait_decision, 'wait');
    });

    await t('T03 checksum md5 对象 + 不匹配：任务 failed/CHECKSUM_MISMATCH，不保留坏文件', async () => {
        const dl = registered.get(DOWNLOAD_TOOL);
        const goodDest = join(ws, 'downloads', 'md5.bin');
        const good = await dl.execute({ url: base + '/file', dest: goodDest, checksum: { algo: 'md5', value: MD5 }, executionMode: 'sync', waitBudgetMs: 8000 }, exec);
        assertOutputShape(dl, good);
        assert.equal(good.ok, true); assert.equal(good.status, 'completed');
        assert.equal(good.error_code, undefined);
        const badDest = join(ws, 'downloads', 'bad.bin');
        const bad = await dl.execute({ url: base + '/bad', dest: badDest, sha256: '0'.repeat(64), executionMode: 'sync', waitBudgetMs: 8000 }, exec);
        assertOutputShape(dl, bad);
        assert.equal(bad.ok, false); assert.equal(bad.error_code, 'CHECKSUM_MISMATCH'); assert.equal(bad.status, 'failed');
        assert.equal(existsSync(badDest), false);
    });

    await t('T04 同会话同请求复用 completed 同一 task_id；force 创建新任务且默认不覆盖会失败', async () => {
        const dl = registered.get(DOWNLOAD_TOOL);
        const dest = join(ws, 'downloads', 'reuse.bin');
        const args = { url: base + '/file', dest, sha256: SHA, executionMode: 'sync', waitBudgetMs: 8000 };
        const a = await dl.execute(args, exec); assert.equal(a.ok, true);
        const b = await dl.execute(args, exec);
        assert.equal(b.ok, true); assert.equal(b.task_id, a.task_id); assert.equal(b.reused, true); assert.equal(b.status, 'completed');
        const c = await dl.execute({ ...args, force: true }, exec);
        assertOutputShape(dl, c);
        assert.equal(c.ok, false); assert.notEqual(c.task_id, a.task_id); assert.equal(c.error_code, 'DESTINATION_EXISTS');
        assert.equal(readFileSync(dest).equals(payload), true);
    });

    await t('T05 取消后台任务：canceled，无最终文件；重复取消保持终态', async () => {
        const dl = registered.get(DOWNLOAD_TOOL);
        const cancel = registered.get(CANCEL_TOOL);
        const dest = join(ws, 'downloads', 'slow.bin');
        const out = await dl.execute({ url: base + '/slow', dest, executionMode: 'background', waitBudgetMs: 0 }, exec);
        assert.equal(out.ok, true); assert.equal(out.accepted, true);
        await sleep(200);
        const c = await cancel.execute({ task_id: out.task_id }, exec);
        assertOutputShape(cancel, c);
        assert.equal(c.ok, true, JSON.stringify(c)); assert.equal(c.status, 'canceled');
        await sleep(200);
        const done = await waitDone(out.task_id);
        assert.match(done.text, /canceled/);
        assert.equal(existsSync(dest), false);
        const again = await cancel.execute({ task_id: out.task_id }, exec);
        assert.equal(again.ok, true); assert.equal(again.status, 'canceled');
    });

    await t('T06 会话隔离：另一会话不能查询或取消该任务', async () => {
        const dl = registered.get(DOWNLOAD_TOOL);
        const status = registered.get(STATUS_TOOL);
        const cancel = registered.get(CANCEL_TOOL);
        const dest = join(ws, 'downloads', 'private.bin');
        const out = await dl.execute({ url: base + '/file', dest, executionMode: 'sync', waitBudgetMs: 8000 }, exec);
        assert.equal(out.status, 'completed');
        const other = execFor('session-b');
        const s = await status.execute({ task_id: out.task_id }, other);
        assert.match(s.text, /不存在或不属于本会话/);
        const c = await cancel.execute({ task_id: out.task_id }, other);
        assert.equal(c.ok, false); assert.equal(c.error_code, 'TASK_NOT_FOUND');
    });

    await t('T07 旧 sha256 参数兼容：未指定 executionMode 时 auto 无可靠估计保守回后台并完成', async () => {
        const dl = registered.get(DOWNLOAD_TOOL);
        const dest = join(ws, 'downloads', 'legacy.bin');
        const out = await dl.execute({ url: base + '/file', dest, sha256: SHA }, exec);
        assertOutputShape(dl, out);
        assert.equal(out.ok, true); assert.equal(out.execution_mode, 'auto');
        assert.equal(out.status, 'queued'); assert.equal(out.accepted, true);
        const done = await waitDone(out.task_id);
        assert.match(done.text, /completed/);
        assert.equal(readFileSync(dest).equals(payload), true);
    });
    await t('T08 reverify 工具：篡改后 CHECKSUM_MISMATCH 不改文件；恢复原内容后同一 task_id reverified/verified', async () => {
        const dl = registered.get(DOWNLOAD_TOOL);
        const dest = join(ws, 'downloads', 'reverify.bin');
        const first = await dl.execute({ url: base + '/file', dest, sha256: SHA, executionMode: 'sync', waitBudgetMs: 8000 }, exec);
        assert.equal(first.ok, true, JSON.stringify(first));
        const tampered = Buffer.from(payload).reverse();
        writeFileSync(dest, tampered);
        const bad = await dl.execute({ url: base + '/file', dest, sha256: SHA, reverify: true, executionMode: 'sync', waitBudgetMs: 1000 }, exec);
        assertOutputShape(dl, bad);
        assert.equal(bad.ok, false); assert.equal(bad.error_code, 'CHECKSUM_MISMATCH'); assert.equal(bad.status, 'completed'); assert.equal(bad.task_id, first.task_id);
        assert.equal(bad.reverified, false); assert.equal(readFileSync(dest).equals(tampered), true);
        writeFileSync(dest, payload);
        const good = await dl.execute({ url: base + '/file', dest, reverify: true, executionMode: 'sync', waitBudgetMs: 1000 }, exec);
        assertOutputShape(dl, good);
        assert.equal(good.ok, true, JSON.stringify(good)); assert.equal(good.status, 'completed'); assert.equal(good.task_id, first.task_id);
        assert.equal(good.reverified, true); assert.equal(good.reused, true); assert.equal(good.verified, true);
    });

    await t('T09 download_status 列表分页：limit/offset/cursor 与近期任务摘要', async () => {
        const status = registered.get(STATUS_TOOL);
        const one = await status.execute({ limit: 1, offset: 0 }, exec);
        assert.match(one.text, /近期任务：/); assert.match(one.text, /下一批 offset=1/);
        assert.equal(one.text.includes(SHA), false, '列表不泄露完整摘要或 URL 凭据');
    });

} finally {
    await new Promise((resolve) => server.close(resolve));
    try { rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); } catch { /* Windows 文件句柄短暂占用 */ }
}
console.log('\n' + pass + ' passed, ' + fail + ' failed');
process.exitCode = fail ? 1 : 0;
