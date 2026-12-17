/**
 * dsh-multiroute-dl — 客户端：下载任务面板
 *
 * 位置：
 *   · 触发按钮：conversation.session.header.actions（id download-router，order 110），
 *     排在 ComfyUI 面板按钮（order 100）右边。
 *   · 浮动面板：shell.overlay（id download-router.panel）。
 *
 * 数据来自宿主同源接口 GET /api/download-router/tasks（任务来自插件自身的
 * download 工具调用记录）。新任务出现时自动打开面板。
 */
window.__ModuleLoader__.load({
  id: 'dsh-multiroute-dl',
  factory(require) {
    const React = require('react');
    const h = React.createElement;
    const { useState, useEffect, useRef } = React;

    const NS = 'downloadRouter';
    const ROUTE = '/api/download-router/tasks';
    const GEOM_KEY = 'dsh-download-router-panel-geom';
    const POLL_MS = 800;

    const zh = {
      panelTitle: '下载面板',
      tasksTitle: '下载任务',
      close: '关闭',
      empty: '暂无下载任务。调用 download 工具后会在这里显示地址、路径、速度和进度。',
      urlLabel: '地址',
      destLabel: '路径',
      routeLabel: '路径',
      avg: '平均',
      pendingSize: '等待数据…',
      loadError: '读取任务失败',
      degraded: '⚠ 降级下载（所有路径低于基准，按兜底线完成）',
      stateDone: '已完成',
      stateFailed: '失败',
      stateRunning: '进行中',
      phasePreparing: '准备中',
      phaseProbing: '探测路径…',
      phaseBaseline: '测速基准…',
      phaseSelecting: '择优中…',
      phaseDownloading: '下载中',
      phaseVerifying: '校验中…',
      phaseDone: '已完成',
      phaseFailed: '失败',
      resetTitle: '复位面板位置',
    };
    const en = {
      panelTitle: 'Downloads',
      tasksTitle: 'Download tasks',
      close: 'Close',
      empty: 'No download tasks yet. Calls to the download tool will show URL, path, speed and progress here.',
      urlLabel: 'URL',
      destLabel: 'Path',
      routeLabel: 'Route',
      avg: 'avg',
      pendingSize: 'Waiting for data…',
      loadError: 'Failed to load tasks',
      degraded: '⚠ Degraded download (all routes below baseline)',
      stateDone: 'Done',
      stateFailed: 'Failed',
      stateRunning: 'Running',
      phasePreparing: 'Preparing',
      phaseProbing: 'Probing routes…',
      phaseBaseline: 'Measuring baseline…',
      phaseSelecting: 'Selecting route…',
      phaseDownloading: 'Downloading',
      phaseVerifying: 'Verifying…',
      phaseDone: 'Done',
      phaseFailed: 'Failed',
      resetTitle: 'Reset panel position',
    };

    const PHASE_KEYS = {
      preparing: 'phasePreparing',
      probing: 'phaseProbing',
      baseline: 'phaseBaseline',
      selecting: 'phaseSelecting',
      downloading: 'phaseDownloading',
      verifying: 'phaseVerifying',
      done: 'phaseDone',
      failed: 'phaseFailed',
    };

    /** 翻译函数；apply 里换成 Client locale 服务的绑定。 */
    let tr = (key) => zh[key] ?? en[key] ?? key;

    /* ───────────────────────── 共享状态 ───────────────────────── */

    const listeners = new Set();
    let state = { open: false, tasks: [], active: 0, error: '', fetchedAt: 0, anchor: null };
    const seenRunning = new Set();

    const setState = (patch) => {
      state = { ...state, ...patch };
      for (const listener of [...listeners]) {
        try { listener(); } catch { /* 一个视图失败不影响其它视图 */ }
      }
    };
    const subscribe = (fn) => {
      listeners.add(fn);
      return () => listeners.delete(fn);
    };
    function useStore() {
      const [snap, setSnap] = useState(state);
      useEffect(() => {
        const un = subscribe(() => setSnap(state));
        setSnap(state);
        return un;
      }, []);
      return snap;
    }

    let pollImpl = () => {};

    /* ───────────────────────── 格式化 ───────────────────────── */

    function fmtBytes(n) {
      const v = Number(n);
      if (!Number.isFinite(v) || v < 0) return '—';
      if (v < 1024) return `${Math.round(v)} B`;
      if (v < 1024 * 1024) return `${(v / 1024).toFixed(1)} KB`;
      if (v < 1024 * 1024 * 1024) return `${(v / 1024 / 1024).toFixed(2)} MB`;
      return `${(v / 1024 / 1024 / 1024).toFixed(2)} GB`;
    }

    function fmtSpeed(kbps) {
      const v = Number(kbps);
      if (!Number.isFinite(v) || v <= 0) return '—';
      if (v >= 1024) return `${(v / 1024).toFixed(2)} MB/s`;
      return `${v >= 100 ? v.toFixed(0) : v.toFixed(1)} KB/s`;
    }

    function fmtDuration(ms) {
      const v = Number(ms);
      if (!Number.isFinite(v) || v < 0) return '';
      const sec = v / 1000;
      if (sec < 60) return `${sec.toFixed(sec < 10 ? 1 : 0)}s`;
      const m = Math.floor(sec / 60);
      const s = Math.floor(sec % 60);
      return `${m}m ${String(s).padStart(2, '0')}s`;
    }

    function fileNameOf(task) {
      const path = String(task?.dest ?? '');
      const parts = path.split(/[\\/]/).filter(Boolean);
      const last = parts[parts.length - 1];
      if (last) return last;
      try {
        const u = new URL(String(task?.url ?? ''));
        const name = decodeURIComponent(u.pathname.split('/').filter(Boolean).pop() ?? '');
        if (name) return name;
      } catch { /* noop */ }
      return String(task?.url ?? 'download');
    }

    /* ───────────────────────── 图标 ───────────────────────── */

    function DownloadIcon() {
      return h('svg', {
        viewBox: '0 0 24 24', width: '1em', height: '1em', fill: 'none',
        stroke: 'currentColor', strokeWidth: 1.8, strokeLinecap: 'round', strokeLinejoin: 'round',
        style: { display: 'block' }, 'aria-hidden': true,
      },
        h('path', { d: 'M12 3v12' }),
        h('path', { d: 'M7 10l5 5 5-5' }),
        h('path', { d: 'M4 20h16' }));
    }

    /* ───────────────────────── 任务卡片 ───────────────────────── */

    function TaskCard({ task }) {
      const running = task.state === 'running';
      const done = task.state === 'done';
      const failed = task.state === 'failed';
      const bytes = Number(task.bytes) || 0;
      const total = Number(task.total) || 0;
      const pct = total > 0 ? Math.min(100, Math.max(0, (bytes / total) * 100)) : null;
      const indeterminate = running && pct === null;
      const isDownloading = running && task.phase === 'downloading';
      const phaseKey = PHASE_KEYS[task.phase];
      const phaseLabel = failed ? tr('stateFailed') : done ? tr('stateDone') : phaseKey ? tr(phaseKey) : (task.phase || tr('phasePreparing'));
      const startedAt = Number(task.startedAt) || 0;
      const finishedAt = Number(task.finishedAt) || 0;
      const elapsed = running && startedAt
        ? Date.now() - startedAt
        : (finishedAt && startedAt ? finishedAt - startedAt : (Number(task.ms) || 0));
      const badgeClass = failed ? 'dlr-badge--fail' : done ? 'dlr-badge--ok' : 'dlr-badge--run';

      return h('div', { className: `dlr-task${running ? ' dlr-task--running' : ''}${failed ? ' dlr-task--failed' : ''}` },
        h('div', { className: 'dlr-task-head' },
          h('div', { className: 'dlr-task-name', title: task.url || task.dest || '' }, fileNameOf(task)),
          h('span', { className: `dlr-badge ${badgeClass}` }, phaseLabel)),
        h('div', { className: 'dlr-field' },
          h('span', { className: 'dlr-label' }, tr('urlLabel')),
          h('span', { className: 'dlr-value', title: task.url || '' }, task.url || '—')),
        h('div', { className: 'dlr-field' },
          h('span', { className: 'dlr-label' }, tr('destLabel')),
          h('span', { className: 'dlr-value', title: task.dest || '' }, task.dest || '—')),
        h('div', { className: 'dlr-progress-row' },
          h('div', {
            className: 'dlr-track',
            role: 'progressbar',
            'aria-valuemin': 0,
            'aria-valuemax': 100,
            ...(pct === null ? {} : { 'aria-valuenow': Math.round(pct) }),
          },
            h('div', {
              className: `dlr-fill${indeterminate ? ' dlr-fill--indeterminate' : ''}${failed ? ' dlr-fill--fail' : ''}`,
              style: pct === null ? undefined : { width: `${pct}%` },
            })),
          h('span', { className: 'dlr-pct' }, pct === null ? '' : `${pct >= 100 ? '100' : pct.toFixed(1)}%`)),
        h('div', { className: 'dlr-meta' },
          h('span', null, bytes > 0 || total > 0
            ? `${fmtBytes(bytes)}${total > 0 ? ` / ${fmtBytes(total)}` : ''}`
            : (running ? tr('pendingSize') : '')),
          isDownloading ? h('span', { className: 'dlr-speed' }, fmtSpeed(task.kbps)) : null,
          done && Number(task.kbps) > 0 ? h('span', null, `${tr('avg')} ${fmtSpeed(task.kbps)}`) : null,
          task.route ? h('span', null, `${tr('routeLabel')} ${task.route}${task.via && task.via !== 'origin' ? ` @${task.via}` : ''}`) : null,
          elapsed > 0 ? h('span', null, fmtDuration(elapsed)) : null,
          task.detail && running ? h('span', null, task.detail) : null),
        failed && task.error ? h('div', { className: 'dlr-error' }, task.error) : null,
        task.degraded ? h('div', { className: 'dlr-warn' }, tr('degraded')) : null);
    }

    /* ───────────────────────── 面板与触发按钮 ───────────────────────── */

    function useDrag() {
      const [geom, setGeom] = useState(() => {
        try {
          const raw = window.localStorage.getItem(GEOM_KEY);
          const p = raw ? JSON.parse(raw) : null;
          if (p && Number.isFinite(p.x) && Number.isFinite(p.y)) return { x: p.x, y: p.y };
        } catch { /* noop */ }
        return null;
      });
      const dragRef = useRef(null);
      useEffect(() => {
        if (!geom) return;
        try { window.localStorage.setItem(GEOM_KEY, JSON.stringify(geom)); } catch { /* noop */ }
      }, [geom]);
      const onPointerDown = (event) => {
        if (event.target && typeof event.target.closest === 'function' && event.target.closest('button')) return;
        const panel = event.currentTarget.closest('.dlr-panel');
        if (!panel) return;
        const rect = panel.getBoundingClientRect();
        dragRef.current = { dx: event.clientX - rect.left, dy: event.clientY - rect.top };
        try { event.currentTarget.setPointerCapture(event.pointerId); } catch { /* noop */ }
      };
      const onPointerMove = (event) => {
        if (!dragRef.current) return;
        const x = Math.max(4, Math.min(window.innerWidth - 120, event.clientX - dragRef.current.dx));
        const y = Math.max(4, Math.min(window.innerHeight - 60, event.clientY - dragRef.current.dy));
        setGeom({ x, y });
      };
      const onPointerUp = () => { dragRef.current = null; };
      const reset = () => setGeom(null);
      return { geom, reset, handlers: { onPointerDown, onPointerMove, onPointerUp, onPointerCancel: onPointerUp } };
    }

    function Panel() {
      const snap = useStore();
      const drag = useDrag();
      const [, setTick] = useState(0);
      useEffect(() => {
        const onResize = () => setTick((n) => n + 1);
        window.addEventListener('resize', onResize);
        return () => window.removeEventListener('resize', onResize);
      }, []);
      if (!snap.open) return null;
      const running = snap.tasks.filter((t) => t && t.state === 'running');
      const finished = snap.tasks
        .filter((t) => t && t.state !== 'running')
        .sort((a, b) => (Number(b.finishedAt) || Number(b.updatedAt) || 0) - (Number(a.finishedAt) || Number(a.updatedAt) || 0));
      const all = [...running, ...finished];
      // 无论全屏还是窗口模式，面板都贴在触发按钮下方；拖动后以手动位置为准。
      let style;
      if (drag.geom) {
        style = { left: `${drag.geom.x}px`, top: `${drag.geom.y}px`, right: 'auto' };
      } else if (snap.anchor) {
        const width = Math.min(400, Math.max(260, window.innerWidth - 16));
        const left = Math.max(8, Math.min(snap.anchor.left, Math.max(8, window.innerWidth - width - 8)));
        const top = Math.max(8, Math.min(window.innerHeight - 60, snap.anchor.bottom + 6));
        style = {
          left: `${left}px`,
          top: `${top}px`,
          right: 'auto',
          width: `${width}px`,
          maxHeight: `calc(100vh - ${top + 12}px)`,
        };
      }

      return h('div', { className: 'dlr-panel', style, role: 'dialog', 'aria-label': tr('panelTitle') },
        h('div', { className: 'dlr-panel-head', ...drag.handlers, title: tr('panelTitle') },
          h('div', { className: 'dlr-panel-title' },
            h('span', { className: 'dlr-panel-glyph' }, h(DownloadIcon)),
            h('span', null, tr('tasksTitle')),
            running.length > 0 ? h('span', { className: 'dlr-count' }, String(running.length)) : null),
          h('div', { className: 'dlr-panel-actions' },
            drag.geom ? h('button', {
              className: 'dlr-icon-btn', type: 'button', title: tr('resetTitle'), 'aria-label': tr('resetTitle'),
              onClick: drag.reset,
            }, '⟲') : null,
            h('button', {
              className: 'dlr-icon-btn dlr-close', type: 'button', title: tr('close'), 'aria-label': tr('close'),
              onClick: () => setState({ open: false }),
            }, '✕'))),
        h('div', { className: 'dlr-panel-body' },
          snap.error ? h('div', { className: 'dlr-panel-error' }, `${tr('loadError')}：${snap.error}`) : null,
          all.length === 0
            ? h('div', { className: 'dlr-empty' }, tr('empty'))
            : all.map((task) => h(TaskCard, { key: task.id, task }))));
    }

    function Trigger() {
      const snap = useStore();
      const buttonRef = useRef(null);
      const measure = () => {
        const el = buttonRef.current;
        if (!el || typeof el.getBoundingClientRect !== 'function') return;
        const rect = el.getBoundingClientRect();
        const next = {
          left: Math.round(rect.left),
          top: Math.round(rect.top),
          bottom: Math.round(rect.bottom),
          right: Math.round(rect.right),
          width: Math.round(rect.width),
          height: Math.round(rect.height),
        };
        const prev = state.anchor;
        if (prev && prev.left === next.left && prev.top === next.top
          && prev.bottom === next.bottom && prev.right === next.right) return;
        setState({ anchor: next });
      };
      useEffect(() => {
        measure();
        window.addEventListener('resize', measure);
        return () => window.removeEventListener('resize', measure);
      }, []);
      const active = snap.tasks.filter((t) => t && t.state === 'running').length;
      return h('button', {
        ref: buttonRef,
        className: 'dlr-trigger',
        type: 'button',
        title: tr('panelTitle'),
        'aria-label': tr('panelTitle'),
        'aria-pressed': Boolean(snap.open),
        onClick: () => {
          measure();
          const opening = !state.open;
          setState({ open: opening });
          if (opening) pollImpl();
        },
      },
        h('span', { className: 'dlr-trigger-glyph', 'aria-hidden': true }, h(DownloadIcon)),
        h('span', null, tr('panelTitle')),
        active > 0 ? h('span', { className: 'dlr-trigger-badge' }, String(active)) : null);
    }

    /* ───────────────────────── 样式 ───────────────────────── */

    const CSS = `
.dlr-trigger {
  display: inline-flex; align-items: center; gap: 5px;
  border: 1px solid transparent; background: transparent; color: var(--dsw-alias-label-secondary);
  cursor: pointer; font-size: 13px; padding: 3px 8px; border-radius: 6px; white-space: nowrap;
}
.dlr-trigger:hover { color: var(--dsw-alias-label-primary); background: var(--dsw-alias-bg-layer-1); border-color: var(--dsw-alias-border-l1); }
.dlr-trigger[aria-pressed='true'] { color: var(--dsw-alias-label-primary); background: var(--dsw-alias-bg-layer-2); }
.dlr-trigger-glyph { display: inline-flex; align-items: center; line-height: 1; }
.dlr-trigger-badge {
  min-width: 16px; height: 16px; padding: 0 4px; border-radius: 999px; box-sizing: border-box;
  background: var(--dsw-alias-brand-primary); color: var(--dsw-alias-bg-layer-1);
  font-size: 11px; line-height: 16px; text-align: center; font-weight: 600;
}
.dlr-panel {
  position: fixed; top: var(--dlr-panel-top, 9%); right: var(--dlr-panel-right, 1.5%);
  width: var(--dlr-panel-width, 400px); max-width: min(92vw, 560px);
  max-height: 78vh; z-index: 901;
  display: flex; flex-direction: column;
  background: var(--dsw-alias-bg-layer-1); border: 1px solid var(--dsw-alias-border-l2);
  border-radius: 14px; box-shadow: 0 12px 40px rgba(0, 0, 0, 0.28), 0 2px 8px rgba(0, 0, 0, 0.12);
  color: var(--dsw-alias-label-primary); overflow: hidden; user-select: text;
}
.dlr-panel-head {
  display: flex; align-items: center; justify-content: space-between; gap: 8px;
  padding: 10px 12px; border-bottom: 1px solid var(--dsw-alias-border-l1);
  cursor: grab; touch-action: none; user-select: none;
}
.dlr-panel-title { display: inline-flex; align-items: center; gap: 6px; font-weight: 600; font-size: 14px; }
.dlr-panel-glyph { display: inline-flex; align-items: center; }
.dlr-count {
  min-width: 18px; height: 18px; padding: 0 5px; border-radius: 999px; box-sizing: border-box;
  background: var(--dsw-alias-brand-primary); color: var(--dsw-alias-bg-layer-1);
  font-size: 11px; line-height: 18px; text-align: center;
}
.dlr-panel-actions { display: inline-flex; align-items: center; gap: 2px; }
.dlr-icon-btn {
  border: none; background: transparent; color: var(--dsw-alias-label-secondary);
  cursor: pointer; font-size: 14px; padding: 4px 7px; line-height: 1; border-radius: 6px;
}
.dlr-icon-btn:hover { color: var(--dsw-alias-label-primary); background: var(--dsw-alias-bg-layer-2); }
.dlr-panel-body { flex: 1; overflow-y: auto; padding: 10px 12px; display: flex; flex-direction: column; gap: 8px; overscroll-behavior: contain; }
.dlr-panel-error { color: var(--dsw-alias-state-error-primary); font-size: 12px; }
.dlr-empty { color: var(--dsw-alias-label-secondary); font-size: 12px; line-height: 1.6; padding: 14px 4px; }
.dlr-task {
  border: 1px solid var(--dsw-alias-border-l1); border-radius: 10px;
  padding: 8px 10px; background: var(--dsw-alias-bg-layer-1);
  display: flex; flex-direction: column; gap: 5px;
}
.dlr-task--running { border-color: var(--dsw-alias-brand-primary); }
.dlr-task--failed { border-color: var(--dsw-alias-state-error-primary); }
.dlr-task-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
.dlr-task-name { font-weight: 600; font-size: 13px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.dlr-badge {
  flex: none; font-size: 11px; padding: 1px 8px; border-radius: 999px; line-height: 1.5;
  border: 1px solid currentColor;
}
.dlr-badge--run { color: var(--dsw-alias-brand-primary); }
.dlr-badge--ok { color: var(--dsw-alias-state-success-primary); }
.dlr-badge--fail { color: var(--dsw-alias-state-error-primary); }
.dlr-field { display: flex; gap: 6px; font-size: 12px; line-height: 1.5; min-width: 0; }
.dlr-label { flex: none; color: var(--dsw-alias-label-tertiary); width: 30px; }
.dlr-value {
  flex: 1; min-width: 0; color: var(--dsw-alias-label-secondary);
  overflow-wrap: anywhere; word-break: break-all;
  display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden;
}
.dlr-progress-row { display: flex; align-items: center; gap: 8px; margin-top: 1px; }
.dlr-track { flex: 1; height: 6px; border-radius: 3px; background: var(--dsw-alias-bg-layer-2); overflow: hidden; position: relative; }
.dlr-fill { height: 100%; background: var(--dsw-alias-brand-primary); transition: width 0.25s ease; border-radius: 3px; }
.dlr-fill--fail { background: var(--dsw-alias-state-error-primary); }
.dlr-fill--indeterminate {
  width: 38%; position: absolute; left: 0; top: 0;
  animation: dlr-indeterminate 1.15s ease-in-out infinite;
}
@keyframes dlr-indeterminate {
  0% { left: -40%; }
  100% { left: 100%; }
}
.dlr-pct { flex: none; min-width: 40px; text-align: right; font-size: 11px; color: var(--dsw-alias-label-secondary); font-variant-numeric: tabular-nums; }
.dlr-meta { display: flex; flex-wrap: wrap; gap: 4px 10px; font-size: 11px; color: var(--dsw-alias-label-tertiary); font-variant-numeric: tabular-nums; }
.dlr-speed { color: var(--dsw-alias-brand-primary); font-weight: 600; }
.dlr-error { font-size: 12px; color: var(--dsw-alias-state-error-primary); overflow-wrap: anywhere; }
.dlr-warn { font-size: 12px; color: var(--dsw-alias-state-warn-primary); }
`;

    /* ───────────────────────── 插件入口 ───────────────────────── */

    function apply(ctx) {
      try {
        if (ctx.locale && typeof ctx.locale.register === 'function') {
          ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'download-router: dictionaries');
          const bound = ctx.locale.bind(NS);
          tr = (key) => {
            try {
              const text = bound(key);
              return typeof text === 'string' && text !== '' ? text : (zh[key] ?? en[key] ?? key);
            } catch {
              return zh[key] ?? en[key] ?? key;
            }
          };
        }
      } catch { /* 没有 locale 服务时退回内置中文 */ }

      try {
        ctx.effect(() => {
          const el = document.createElement('style');
          el.setAttribute('data-plugin', 'dsh-multiroute-dl');
          el.textContent = CSS;
          document.head.appendChild(el);
          return () => { try { el.remove(); } catch { /* noop */ } };
        }, 'download-router: styles');
      } catch { /* 样式失败不影响面板注册 */ }

      let stopped = false;
      let inflight = false;
      const poll = async () => {
        if (stopped || inflight) return;
        inflight = true;
        try {
          const response = await fetch(ROUTE, { headers: { accept: 'application/json' }, cache: 'no-store' });
          if (!response.ok) throw new Error(`HTTP ${response.status}`);
          const data = await response.json();
          if (!data || data.ok === false) throw new Error(data?.error || 'bad payload');
          if (stopped) return;
          const tasks = Array.isArray(data.tasks) ? data.tasks : [];
          let autoOpen = false;
          for (const task of tasks) {
            if (task && task.state === 'running' && !seenRunning.has(task.id)) {
              seenRunning.add(task.id);
              autoOpen = true;
            }
          }
          const active = Number.isFinite(Number(data.active))
            ? Number(data.active)
            : tasks.filter((t) => t && t.state === 'running').length;
          const patch = { tasks, active, error: '', fetchedAt: Date.now() };
          if (autoOpen) patch.open = true;
          setState(patch);
        } catch (error) {
          if (stopped) return;
          setState({ error: String(error?.message || error), fetchedAt: Date.now() });
        } finally {
          inflight = false;
        }
      };
      pollImpl = poll;

      ctx.effect(() => {
        stopped = false;
        poll();
        const timer = window.setInterval(poll, POLL_MS);
        return () => { stopped = true; window.clearInterval(timer); };
      }, 'download-router: task polling');

      ctx.slots.inject('conversation.session.header.actions', () => ctx.slots.register({
        name: 'conversation.session.header.actions',
        id: 'download-router',
        order: 110,
        label: () => tr('panelTitle'),
      }, Trigger));

      ctx.slots.inject('shell.overlay', () => ctx.slots.register({
        name: 'shell.overlay',
        id: 'download-router.panel',
        order: 21,
        label: () => tr('panelTitle'),
      }, Panel));
    }

    return {
      name: 'dsh-multiroute-dl',
      inject: ['slots', 'locale'],
      apply,
    };
  },
});
