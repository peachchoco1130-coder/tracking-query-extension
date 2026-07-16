console.log('[panel] js module loading', new Date().toISOString());

import { rankBySheet } from '../lib/match.js';
import {
  buildQueries,
  aggregateDaily,
  ratio,
  TIME_PRESETS,
  METRIC_PRESETS,
} from '../lib/sql.js';

console.log('[panel] imports resolved');

const $ = (id) => document.getElementById(id);

const state = {
  scenarios: null,
  events: [],
  selected: null,
  filters: null,
  timePreset: 'last_7d',
  metric: 'uv_pv_ratio',
  articleType: '',
  customStart: '',
  customEnd: '',
  lastResult: null,
  running: false,
  cancelled: false,
  runToken: 0,
};

/* ─────────── load ─────────── */

async function loadScenarios() {
  const url = chrome.runtime.getURL('presets/scenarios.json');
  state.scenarios = await (await fetch(url)).json();
  const sel = $('articleType');
  for (const [code, label] of Object.entries(state.scenarios.article_type_map)) {
    const opt = document.createElement('option');
    opt.value = code;
    opt.textContent = `${label}（${code}）`;
    sel.appendChild(opt);
  }
  const scenSel = $('scenarioSelect');
  for (const sc of state.scenarios.scenarios) {
    const opt = document.createElement('option');
    opt.value = sc.id;
    opt.textContent = sc.name;
    opt.title = sc.desc;
    scenSel.appendChild(opt);
  }
}

async function loadEvents() {
  try {
    const { events } = await chrome.storage.local.get('events');
    if (Array.isArray(events) && events.length) {
      state.events = events;
      setDictStatus(`字典：${state.events.length} 条（缓存）`);
      return;
    }
  } catch {}
  try {
    const url = chrome.runtime.getURL('presets/events.json');
    const data = await (await fetch(url)).json();
    state.events = data.events || [];
    setDictStatus(`字典：${state.events.length} 条（内置 · ${(data.sheets || []).join('/')} · ${data.synced_at}）`);
  } catch (e) {
    state.events = [];
    setDictStatus('字典加载失败：' + e.message);
  }
}

function initSelects() {
  const tp = $('timePreset');
  for (const p of TIME_PRESETS) {
    const o = document.createElement('option');
    o.value = p.id; o.textContent = p.label;
    if (p.id === state.timePreset) o.selected = true;
    tp.appendChild(o);
  }
  const mp = $('metricPreset');
  for (const p of METRIC_PRESETS) {
    const o = document.createElement('option');
    o.value = p.id; o.textContent = p.label;
    if (p.id === state.metric) o.selected = true;
    mp.appendChild(o);
  }
  const today = new Date();
  const y = today.getFullYear();
  const m = String(today.getMonth() + 1).padStart(2, '0');
  const d = String(today.getDate()).padStart(2, '0');
  const monthAgo = new Date(today); monthAgo.setDate(monthAgo.getDate() - 30);
  $('customEnd').value = `${y}-${m}-${d}`;
  $('customStart').value = `${monthAgo.getFullYear()}-${String(monthAgo.getMonth()+1).padStart(2,'0')}-${String(monthAgo.getDate()).padStart(2,'0')}`;
}

/* ─────────── search / pick ─────────── */

function searchEvents(query, topK = 30) {
  const q = (query || '').trim().toLowerCase();
  if (!q) return [];
  const tokens = q.split(/\s+/).filter(Boolean).map((t) => t.replace(/[-_\s]/g, ''));
  const results = [];
  for (const evt of state.events) {
    const raw = [
      evt.event_category, evt.event_label, evt.event_action,
      evt.desc_cn, evt.label_cn, evt.extra, evt.sheet,
    ].filter(Boolean).join(' ').toLowerCase();
    const hay = raw.replace(/[-_]/g, '');
    let allMatch = true, score = 0;
    for (const t of tokens) {
      const idx = hay.indexOf(t);
      if (idx < 0) { allMatch = false; break; }
      score += 1 + Math.max(0, 20 - idx) / 20;
      if ((evt.label_cn || '').toLowerCase().replace(/[-_]/g,'').includes(t)) score += 0.5;
      if ((evt.event_label || '').toLowerCase().replace(/[-_]/g,'').includes(t)) score += 0.3;
    }
    if (allMatch) results.push({ evt, score });
  }
  results.sort((a, b) => b.score - a.score);
  return results.slice(0, topK);
}

function looksLikeEventLabel(s) {
  const t = (s || '').trim();
  if (t.length < 4) return false;
  // event_label 规范：小写字母 + 下划线 + 数字，通常含 _v1.xx 后缀
  return /^[a-z][a-z0-9_.]*$/.test(t) || /_v\d+(\.\d+)?$/.test(t);
}

function makeManualCandidate(input) {
  const s = input.trim();
  return {
    _manual: true,
    event_label: s,
    event_action: '',
    event_category: '',
    label_cn: `手动查询：${s}`,
    desc_cn: '直接用你输入的 label 作为 event_label 查（不校验字典）',
    sheet: '手动',
  };
}

function renderCandidates(list, source = 'search', rawQuery = '') {
  const wrap = $('candidates');
  wrap.innerHTML = '';

  // 手动 label：搜索模式下，输入像 event_label 且没匹配到，第一条显示"直接用它"
  const showManual = source === 'search' && rawQuery && looksLikeEventLabel(rawQuery);

  if (!list.length && !showManual) {
    $('finderState').textContent = source === 'pick'
      ? '选中的元素在字典里没匹配到。试试搜索关键词或直接粘 event_label。'
      : (source === 'search-empty' ? '支持关键词搜索、粘 event_label,或到页面选元素。' : '没有匹配。');
    return;
  }

  $('finderState').textContent = source === 'pick'
    ? `选元素匹配到 ${list.length} 条候选：`
    : (showManual && !list.length
      ? '字典里没找到匹配，可用手动候选直接查：'
      : `${list.length} 条结果${showManual ? '（可选手动）' : ''}：`);

  if (showManual) {
    const evt = makeManualCandidate(rawQuery);
    const el = document.createElement('div');
    el.className = 'candidate manual';
    el.innerHTML = `
      <div class="cn">🖊️ ${escapeHtml(evt.label_cn)}</div>
      <div class="en">${escapeHtml(evt.event_label)}</div>
      <div class="meta">
        <span>${escapeHtml(evt.desc_cn)}</span>
      </div>`;
    el.addEventListener('click', () => selectCandidate(evt));
    wrap.appendChild(el);
  }

  for (const item of list) {
    const evt = item.evt;
    const el = document.createElement('div');
    el.className = 'candidate';
    el.innerHTML = `
      <div class="cn">${escapeHtml(evt.label_cn || evt.desc_cn || '(未命名)')}</div>
      <div class="en">${escapeHtml(evt.event_label || evt.event_category)}</div>
      <div class="meta">
        <span>${escapeHtml(evt.event_action || '?')}</span>
        <span class="sheet">${escapeHtml(evt.sheet || '?')}</span>
      </div>`;
    el.addEventListener('click', () => selectCandidate(evt));
    wrap.appendChild(el);
  }
}

function selectCandidate(evt) {
  state.selected = evt;
  state.filters = {};
  if (evt.event_label) state.filters.event_label = evt.event_label;
  else if (evt.event_category) state.filters.event_category = evt.event_category;
  if (evt.event_action) state.filters.event_action = evt.event_action;
  $('selEvtCn').textContent = evt.label_cn || evt.desc_cn || '(未命名)';
  $('selEvtEn').textContent = evt.event_label || evt.event_category;
  $('selEvtAction').textContent = evt.event_action || '';
  $('selEvtSheet').textContent = evt.sheet || '';
  $('querySection').classList.remove('hidden');
  $('resultSection').classList.add('hidden');
  refreshSql();
  $('querySection').scrollIntoView({ behavior: 'smooth', block: 'nearest' });
}

function selectPreset(sc) {
  const filters = { ...sc.where };
  if (state.articleType) filters.article_type = state.articleType;
  state.selected = {
    event_label: sc.where.event_label || '(scenario)',
    event_action: sc.where.event_action || '',
    label_cn: sc.name,
    sheet: '(preset)',
  };
  state.filters = filters;
  $('selEvtCn').textContent = sc.name + '（预设场景）';
  $('selEvtEn').textContent = Object.entries(sc.where).map(([k, v]) => `${k}=${v}`).join(' · ');
  $('selEvtAction').textContent = sc.where.event_action || '';
  $('selEvtSheet').textContent = 'preset';
  $('querySection').classList.remove('hidden');
  $('resultSection').classList.add('hidden');
  refreshSql();
  $('querySection').scrollIntoView({ behavior: 'smooth', block: 'nearest' });
}

function scenarioById(id) {
  return state.scenarios?.scenarios?.find((s) => s.id === id) || null;
}

/* ─────────── query ─────────── */

function currentFilters() {
  const f = { ...(state.filters || {}) };
  if (state.articleType) f.article_type = state.articleType;
  return f;
}

function refreshSql() {
  if (!state.selected) { $('sqlBox').textContent = ''; return; }
  try {
    const q = buildQueries({
      filters: currentFilters(),
      timePreset: state.timePreset,
      metric: state.metric,
      customStart: state.customStart,
      customEnd: state.customEnd,
    });
    const parts = [`-- 本期 ${q.range.start} → ${q.range.end}`, q.sqls.current];
    if (q.sqls.previous) parts.push('', `-- 上期 ${q.range.prevStart} → ${q.range.prevEnd}`, q.sqls.previous);
    $('sqlBox').textContent = parts.join('\n');
  } catch (e) {
    $('sqlBox').textContent = '生成 SQL 失败：' + e.message;
  }
}

const LOCK_IDS = [
  'searchInput', 'scenarioSelect', 'btnPick',
  'timePreset', 'customStart', 'customEnd',
  'metricPreset', 'articleType',
  'btnResetEvent', 'btnCopySql',
];

function setRunning(on, phase = '') {
  state.running = on;
  const btn = $('btnRun');
  btn.disabled = on;
  btn.innerHTML = on ? '<span class="spinner"></span>跑中…' : '跑';
  $('btnCancel').classList.toggle('hidden', !on);

  for (const id of LOCK_IDS) {
    const el = $(id);
    if (!el) continue;
    if (on) el.setAttribute('disabled', 'disabled');
    else el.removeAttribute('disabled');
  }
  document.body.classList.toggle('running', on);

  const hint = $('runHint');
  if (on) {
    hint.classList.remove('hidden');
    hint.innerHTML = `<span class="spinner"></span><span>查询进行中…</span><span class="step">${escapeHtml(phase)}</span>`;
  } else {
    hint.classList.add('hidden');
  }
}

function updateRunPhase(phase) {
  const step = document.querySelector('#runHint .step');
  if (step) step.textContent = phase;
}

async function runQuery() {
  if (state.running) return;
  if (!state.selected) return setStatus('请先选一个事件');
  let q;
  try {
    q = buildQueries({
      filters: currentFilters(),
      timePreset: state.timePreset,
      metric: state.metric,
      customStart: state.customStart,
      customEnd: state.customEnd,
    });
  } catch (e) { return setStatus('参数错误：' + e.message); }

  state.cancelled = false;
  const token = ++state.runToken;
  const snapshot = {
    event: { ...state.selected },
    filters: currentFilters(),
    timePreset: state.timePreset,
    metric: state.metric,
    articleType: state.articleType,
    range: q.range,
  };

  setRunning(true, '提交 SQL…');
  setStatus('');
  const t0 = performance.now();
  const tickTimer = setInterval(() => {
    const secs = Math.round((performance.now() - t0) / 1000);
    updateRunPhase(`已耗时 ${secs}s`);
  }, 1000);

  try {
    const tasks = [chrome.runtime.sendMessage({ type: 'KM_TRACK_RUN_SQL', sql: q.sqls.current })];
    if (q.sqls.previous) tasks.push(chrome.runtime.sendMessage({ type: 'KM_TRACK_RUN_SQL', sql: q.sqls.previous }));
    updateRunPhase('等待演示结果…');
    const [cur, prev] = await Promise.all(tasks);
    if (state.cancelled || token !== state.runToken) {
      console.log('[panel] query cancelled/superseded, ignoring result');
      return;
    }
    if (cur?.error) throw new Error(cur.error);
    if (prev?.error) throw new Error(prev.error);
    state.lastResult = {
      metric: state.metric,
      snapshot,
      curRows: cur.rows || [],
      prevRows: prev ? (prev.rows || []) : [],
      costMs: (cur.costTimeMs || 0) + (prev?.costTimeMs || 0),
      taskIds: [cur.taskId, prev?.taskId].filter(Boolean),
    };
    renderResult();
    setStatus(`查询完成，用时 ${Math.round((performance.now() - t0) / 1000)}s`);
  } catch (e) {
    if (state.cancelled || token !== state.runToken) return;
    setStatus('❌ 查询失败：' + e.message);
  } finally {
    clearInterval(tickTimer);
    if (token === state.runToken) setRunning(false);
  }
}

function cancelQuery() {
  if (!state.running) return;
  state.cancelled = true;
  state.runToken++;
  setRunning(false);
  setStatus('已取消');
}

/* ─────────── result render ─────────── */

function renderResultMeta(r) {
  const box = $('resultMetaBox');
  const s = r.snapshot;
  const metricLabel = (METRIC_PRESETS.find((p) => p.id === r.metric) || {}).label || r.metric;
  const timePresetLabel = (TIME_PRESETS.find((p) => p.id === s.timePreset) || {}).label || s.timePreset;
  const articleTypeName = s.articleType && state.scenarios?.article_type_map?.[s.articleType]
    ? `${state.scenarios.article_type_map[s.articleType]}（${s.articleType}）`
    : '';
  const timeText = s.range.prevStart
    ? `${s.range.start} → ${s.range.end}（对比 ${s.range.prevStart} → ${s.range.prevEnd}）`
    : `${s.range.start} → ${s.range.end}`;
  const pills = [
    { k: '事件', v: `${s.event.label_cn || s.event.event_label} · ${s.event.event_action || 'any'}` },
    { k: '时间', v: `${timePresetLabel} · ${timeText}` },
    { k: '指标', v: metricLabel },
  ];
  if (articleTypeName) pills.push({ k: '筛选', v: articleTypeName });
  pills.push({ k: '耗时', v: `${(r.costMs / 1000).toFixed(1)}s` });
  if (r.taskIds?.length) pills.push({ k: 'taskId', v: r.taskIds.join(' / '), mono: true });

  box.innerHTML = pills.map((p) =>
    `<div class="meta-row"><span class="meta-k">${escapeHtml(p.k)}</span><span class="meta-v${p.mono ? ' mono' : ''}">${escapeHtml(p.v)}</span></div>`
  ).join('');
}

function renderResult() {
  const r = state.lastResult;
  if (!r) return;
  $('resultSection').classList.remove('hidden');
  renderResultMeta(r);
  const body = $('resultBody');
  body.innerHTML = '';

  const periodLabels = periodLabelPair(r.snapshot.timePreset);
  if (r.metric === 'uv_pv_ratio') {
    const cur = aggregateDaily(r.curRows);
    const prev = aggregateDaily(r.prevRows);
    body.appendChild(kpiGrid([
      { label: `${periodLabels.cur} UV`, value: fmt(cur.uv) },
      { label: `${periodLabels.cur} PV`, value: fmt(cur.pv) },
      { label: `环比 UV`, value: fmtRatio(ratio(cur.uv, prev.uv)), cls: rc(ratio(cur.uv, prev.uv)), sub: `vs ${periodLabels.prev}` },
      { label: `环比 PV`, value: fmtRatio(ratio(cur.pv, prev.pv)), cls: rc(ratio(cur.pv, prev.pv)), sub: `vs ${periodLabels.prev}` },
    ], 'cols-4'));
    body.appendChild(dailyTable(r.curRows));
  } else if (r.metric === 'total_only') {
    const raw = r.curRows[0] || {};
    body.appendChild(kpiGrid([
      { label: `${periodLabels.cur} UV`, value: fmt(raw.uv), sub: '去重域账号' },
      { label: `${periodLabels.cur} PV`, value: fmt(raw.pv), sub: '总触发数' },
    ], 'cols-2'));
  } else if (r.metric === 'daily_trend') {
    body.appendChild(dailyTable(r.curRows));
  } else if (r.metric === 'top_labels') {
    body.appendChild(topLabelsTable(r.curRows));
  }
}

function kpiGrid(items, cols = 'cols-4') {
  const w = document.createElement('div');
  w.className = 'kpi-grid ' + cols;
  for (const it of items) {
    const k = document.createElement('div');
    k.className = 'kpi';
    k.innerHTML = `<label>${escapeHtml(it.label)}</label><b class="${it.cls || ''}">${escapeHtml(it.value)}</b>${it.sub ? `<span class="sub">${escapeHtml(it.sub)}</span>` : ''}`;
    w.appendChild(k);
  }
  return w;
}

function dailyTable(rows) {
  const t = document.createElement('table');
  t.innerHTML = '<thead><tr><th>日期</th><th>PV</th><th>UV</th></tr></thead>';
  const body = document.createElement('tbody');
  if (!rows.length) {
    body.innerHTML = '<tr><td colspan="3" class="muted">（无数据）</td></tr>';
  } else {
    for (const r of rows) {
      const tr = document.createElement('tr');
      tr.innerHTML = `<td>${escapeHtml(r.logdate)}</td><td>${escapeHtml(r.pv)}</td><td>${escapeHtml(r.uv)}</td>`;
      body.appendChild(tr);
    }
  }
  t.appendChild(body);
  return t;
}

function topLabelsTable(rows) {
  const t = document.createElement('table');
  t.innerHTML = '<thead><tr><th>#</th><th>event_label</th><th>PV</th><th>UV</th></tr></thead>';
  const body = document.createElement('tbody');
  if (!rows.length) {
    body.innerHTML = '<tr><td colspan="4" class="muted">（无数据）</td></tr>';
  } else {
    rows.forEach((r, i) => {
      const tr = document.createElement('tr');
      tr.innerHTML = `<td>${i+1}</td><td class="label-en">${escapeHtml(r.event_label)}</td><td>${escapeHtml(r.pv)}</td><td>${escapeHtml(r.uv)}</td>`;
      body.appendChild(tr);
    });
  }
  t.appendChild(body);
  return t;
}

/* ─────────── markdown export ─────────── */

function toMarkdown() {
  const r = state.lastResult;
  if (!r) return '';
  const s = r.snapshot;
  const header = [
    `> **事件**：${s.event.label_cn || s.event.event_label}（\`${s.event.event_label}\` · ${s.event.event_action || 'any'}）`,
    `> **时间**：${s.range.start} → ${s.range.end}${s.range.prevStart ? ` （对比 ${s.range.prevStart} → ${s.range.prevEnd}）` : ''}`,
    `> **指标**：${(METRIC_PRESETS.find((p) => p.id === r.metric) || {}).label || r.metric}`,
  ].join('\n');
  if (r.metric === 'top_labels') {
    const lines = [header, '', '| # | event_label | PV | UV |', '|---|---|---|---|'];
    r.curRows.forEach((row, i) => lines.push(`| ${i+1} | ${row.event_label} | ${row.pv} | ${row.uv} |`));
    return lines.join('\n');
  }
  const rows = r.curRows;
  const lines = [header, '', '| 日期 | PV | UV |', '|------|----|----|'];
  for (const row of rows) lines.push(`| ${row.logdate} | ${row.pv} | ${row.uv} |`);
  return lines.join('\n');
}

/* ─────────── util ─────────── */

function fmt(n) { return (n == null || n === '') ? '-' : Number(n).toLocaleString(); }
function fmtRatio(r) { if (r == null || Number.isNaN(r)) return '-'; return (r >= 0 ? '+' : '') + (r * 100).toFixed(1) + '%'; }
function rc(r) { if (r == null) return ''; return r >= 0 ? 'up' : 'down'; }
function escapeHtml(s) { return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;' }[c])); }
function setStatus(msg) { $('statusBar').textContent = msg; }
function setDictStatus(msg) { $('dictStatus').textContent = msg; }

function periodLabelPair(timePreset) {
  const map = {
    today:      { cur: '今天',       prev: '昨天' },
    yesterday:  { cur: '昨天',       prev: '前天' },
    last_7d:    { cur: '过去 7 天',  prev: '上 7 天' },
    last_30d:   { cur: '过去 30 天', prev: '上 30 天' },
    this_month: { cur: '本月',       prev: '上月同期' },
    last_month: { cur: '上月',       prev: '上上月' },
    custom:     { cur: '选定期',     prev: '对比期' },
  };
  return map[timePreset] || { cur: '本期', prev: '上一周期' };
}

function showFingerprint(fp) {
  const box = $('fingerprintBox');
  const dump = $('fingerprintDump');
  if (!box || !dump) return;
  const lines = [
    `innerText:        ${fp.innerText || '(空)'}`,
    `ariaLabel:        ${fp.ariaLabel || '(空)'}`,
    `title:            ${fp.title || '(空)'}`,
    `describedBy:      ${fp.describedText || '(空)'}`,
    `visibleTooltip:   ${fp.visibleTooltip || '(空)'}`,
    `containerContext: ${fp.containerContext || '(空)'}`,
    `parentText:       ${fp.parentText || '(空)'}`,
    `role:             ${fp.role || '(空)'}`,
    `tag:              ${fp.tagName}`,
    `className:        ${(fp.className || '').slice(0, 100)}`,
    `attrs:            ${(fp.attrs || '').slice(0, 200)}`,
    `pathname:         ${fp.pathname}`,
    `domPath:          ${fp.domPath}`,
  ];
  dump.textContent = lines.join('\n');
  box.classList.remove('hidden');
  box.open = false;
}

/* ─────────── pick element (direct: panel → content_script) ─────────── */

async function trySendPick(tabId) {
  return chrome.tabs.sendMessage(tabId, { type: 'KM_TRACK_START_PICK' });
}

async function startPick() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab) return setStatus('找不到当前标签页');
  if (!tab.url || !/^https:\/\/example\.com\/?/.test(tab.url)) {
    return setStatus(`⚠️ 概念演示仅在 example.com 启用（当前：${tab.url ? new URL(tab.url).host : '未知'}）。`);
  }
  const host = new URL(tab.url).host;
  try {
    await trySendPick(tab.id);
    setStatus(`🎯 已激活选元素模式（${host}）。到目标页面点击元素，按 Esc 退出。`);
    return;
  } catch (e) {
    const msg = String(e?.message || e);
    console.log('[panel] first sendMessage failed:', msg);
    // 只在"接收端不存在"时尝试注入 — 其他错误直接报
    if (!/Receiving end does not exist|Could not establish connection/i.test(msg)) {
      return setStatus(`⚠️ 注入失败：${msg}`);
    }
  }
  // Content script 不在，尝试主动注入
  setStatus(`正在注入 content_script 到 ${host}…`);
  try {
    await chrome.scripting.executeScript({
      target: { tabId: tab.id, allFrames: true },
      files: ['content_script.js'],
    });
  } catch (e) {
    return setStatus(`⚠️ 注入失败：${e.message}。请刷新页面后重试（F5）。`);
  }
  // 给 content_script 一点时间挂 listener
  await new Promise((r) => setTimeout(r, 150));
  try {
    await trySendPick(tab.id);
    setStatus(`🎯 已激活选元素模式（${host}，即时注入）。到目标页面点击元素，按 Esc 退出。`);
  } catch (e) {
    setStatus(`⚠️ 注入后仍无响应：${e.message}。请手动 F5 刷新页面。`);
  }
}

/* ─────────── wire ─────────── */

function wire() {
  console.log('[panel] wiring events');
  let tmr = null;
  $('searchInput').addEventListener('input', (e) => {
    clearTimeout(tmr);
    tmr = setTimeout(() => {
      const v = e.target.value.trim();
      renderCandidates(v ? searchEvents(v) : [], v ? 'search' : 'search-empty', v);
    }, 100);
  });

  $('btnPick').addEventListener('click', () => {
    console.log('[panel] pick clicked');
    startPick();
  });

  $('scenarioSelect').addEventListener('change', (e) => {
    const id = e.target.value;
    if (!id) return;
    const sc = scenarioById(id);
    if (sc) selectPreset(sc);
    e.target.value = '';
  });

  $('btnCancel').addEventListener('click', cancelQuery);

  $('timePreset').addEventListener('change', (e) => {
    state.timePreset = e.target.value;
    $('customRangeField').classList.toggle('hidden', state.timePreset !== 'custom');
    refreshSql();
  });
  $('customStart').addEventListener('change', (e) => { state.customStart = e.target.value; refreshSql(); });
  $('customEnd').addEventListener('change', (e) => { state.customEnd = e.target.value; refreshSql(); });
  $('metricPreset').addEventListener('change', (e) => { state.metric = e.target.value; refreshSql(); });
  $('articleType').addEventListener('change', (e) => { state.articleType = e.target.value; refreshSql(); });

  $('btnRun').addEventListener('click', runQuery);
  $('btnCopySql').addEventListener('click', async () => {
    await navigator.clipboard.writeText($('sqlBox').textContent);
    setStatus('SQL 已复制');
  });
  $('btnResetEvent').addEventListener('click', () => {
    state.selected = null;
    state.filters = null;
    state.lastResult = null;
    $('querySection').classList.add('hidden');
    $('resultSection').classList.add('hidden');
    $('searchInput').focus();
  });
  $('btnCopyMd').addEventListener('click', async () => {
    await navigator.clipboard.writeText(toMarkdown());
    setStatus('markdown 已复制');
  });

  // 监听 content_script 直接发来的 FINGERPRINT（不经过 background）
  chrome.runtime.onMessage.addListener((msg) => {
    if (msg?.type === 'KM_TRACK_FINGERPRINT') {
      console.log('[panel] got fingerprint', msg.fingerprint);
      showFingerprint(msg.fingerprint);
      const list = rankBySheet(msg.fingerprint, state.events, state.scenarios?.url_to_sheet || []);
      renderCandidates(list, 'pick');
      if (list.length === 0 || (list[0]?.tier ?? 0) < 2) {
        $('finderState').textContent = '⚠️ 选到的元素没抓到语义文本（可能是图标按钮 tooltip 由 JS 单独渲染）。查看上方指纹，然后用搜索框直接搜关键词更靠谱。';
      }
      setStatus('');
    }
    if (msg?.type === 'KM_TRACK_RUN_PROGRESS') {
      updateRunPhase(msg.phase);
    }
  });

  console.log('[panel] wire complete');
}

(async function main() {
  try {
    wire();
    initSelects();
    await loadScenarios();
    await loadEvents();
    console.log('[panel] main complete');
  } catch (e) {
    console.error('[panel] main error', e);
    setStatus('❌ 初始化失败：' + e.message);
    const box = document.createElement('div');
    box.style.cssText = 'position:fixed;top:0;left:0;right:0;z-index:99999;background:#ef4444;color:#fff;padding:8px 12px;font:12px/1.5 ui-monospace,monospace;white-space:pre-wrap;';
    box.textContent = `[main] ${e.stack || e.message}`;
    document.body.appendChild(box);
  }
})();
