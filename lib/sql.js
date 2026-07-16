const TABLE = 'analytics.product_events';
const APP_ID = 'demo-app';

function fmt(d) {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function addDays(d, n) {
  const r = new Date(d);
  r.setDate(r.getDate() + n);
  return r;
}

function startOfMonth(d) {
  const r = new Date(d);
  r.setDate(1);
  return r;
}

function endOfMonth(d) {
  const r = new Date(d.getFullYear(), d.getMonth() + 1, 0);
  return r;
}

export const TIME_PRESETS = [
  { id: 'today', label: '今天' },
  { id: 'yesterday', label: '昨天' },
  { id: 'last_7d', label: '过去 7 天' },
  { id: 'last_30d', label: '过去 30 天' },
  { id: 'this_month', label: '本月' },
  { id: 'last_month', label: '上月' },
  { id: 'custom', label: '自定义' },
];

export const METRIC_PRESETS = [
  { id: 'uv_pv_ratio', label: 'UV/PV + 环比 + 明细' },
  { id: 'total_only', label: '只看总量' },
  { id: 'daily_trend', label: '按天趋势（无环比）' },
  { id: 'top_labels', label: 'TOP 按钮排名' },
];

export function resolveTimeRange(preset, { anchor = new Date(), customStart, customEnd } = {}) {
  const today = new Date(anchor.getFullYear(), anchor.getMonth(), anchor.getDate());
  let start, end, prevStart, prevEnd;
  switch (preset) {
    case 'today':
      start = today; end = today;
      prevStart = prevEnd = addDays(today, -1);
      break;
    case 'yesterday':
      end = addDays(today, -1); start = end;
      prevEnd = addDays(end, -1); prevStart = prevEnd;
      break;
    case 'last_7d':
      end = today; start = addDays(today, -6);
      prevEnd = addDays(start, -1); prevStart = addDays(prevEnd, -6);
      break;
    case 'last_30d':
      end = today; start = addDays(today, -29);
      prevEnd = addDays(start, -1); prevStart = addDays(prevEnd, -29);
      break;
    case 'this_month': {
      start = startOfMonth(today); end = today;
      const days = Math.round((end - start) / 86400000);
      const lastMonthEnd = endOfMonth(addDays(start, -1));
      prevEnd = lastMonthEnd;
      prevStart = addDays(prevEnd, -days);
      break;
    }
    case 'last_month': {
      const lastEnd = endOfMonth(addDays(startOfMonth(today), -1));
      const lastStart = startOfMonth(lastEnd);
      start = lastStart; end = lastEnd;
      const prev = addDays(lastStart, -1);
      prevEnd = prev;
      prevStart = startOfMonth(prev);
      break;
    }
    case 'custom': {
      if (!customStart || !customEnd) throw new Error('自定义时间需传 customStart 和 customEnd');
      start = new Date(customStart); end = new Date(customEnd);
      const days = Math.round((end - start) / 86400000);
      prevEnd = addDays(start, -1);
      prevStart = addDays(prevEnd, -days);
      break;
    }
    default:
      throw new Error(`未知时间预设: ${preset}`);
  }
  return { start: fmt(start), end: fmt(end), prevStart: fmt(prevStart), prevEnd: fmt(prevEnd) };
}

function buildWhere(filters) {
  const parts = [`app_id = '${APP_ID}'`];
  for (const [k, v] of Object.entries(filters || {})) {
    if (v === undefined || v === null || v === '') continue;
    if (k === 'article_type') {
      parts.push(`get_json_object(event_extra_info, '$.article_type') = '${v}'`);
    } else {
      parts.push(`${k} = '${String(v).replace(/'/g, "''")}'`);
    }
  }
  return parts.join('\n    AND ');
}

function dailyQuery({ filters, start, end }) {
  return `SELECT logdate,
         COUNT(*) AS pv,
         COUNT(DISTINCT get_json_object(event_value, '$.account')) AS uv
FROM ${TABLE}
WHERE logdate BETWEEN '${start}' AND '${end}'
    AND ${buildWhere(filters)}
GROUP BY logdate
ORDER BY logdate;`;
}

function totalQuery({ filters, start, end }) {
  return `SELECT COUNT(*) AS pv,
         COUNT(DISTINCT get_json_object(event_value, '$.account')) AS uv
FROM ${TABLE}
WHERE logdate BETWEEN '${start}' AND '${end}'
    AND ${buildWhere(filters)};`;
}

function topLabelsQuery({ filters, start, end, limit = 20 }) {
  return `SELECT event_label,
         COUNT(*) AS pv,
         COUNT(DISTINCT get_json_object(event_value, '$.account')) AS uv
FROM ${TABLE}
WHERE logdate BETWEEN '${start}' AND '${end}'
    AND ${buildWhere(filters)}
GROUP BY event_label
ORDER BY pv DESC
LIMIT ${limit};`;
}

export function buildQueries({
  filters,
  timePreset = 'last_7d',
  metric = 'uv_pv_ratio',
  customStart,
  customEnd,
  anchor = new Date(),
  topLimit = 20,
} = {}) {
  const r = resolveTimeRange(timePreset, { anchor, customStart, customEnd });
  const out = { range: r, metric, sqls: {} };

  switch (metric) {
    case 'uv_pv_ratio':
      out.sqls.current = dailyQuery({ filters, start: r.start, end: r.end });
      out.sqls.previous = dailyQuery({ filters, start: r.prevStart, end: r.prevEnd });
      break;
    case 'total_only':
      out.sqls.current = totalQuery({ filters, start: r.start, end: r.end });
      break;
    case 'daily_trend':
      out.sqls.current = dailyQuery({ filters, start: r.start, end: r.end });
      break;
    case 'top_labels':
      out.sqls.current = topLabelsQuery({ filters, start: r.start, end: r.end, limit: topLimit });
      break;
    default:
      throw new Error(`未知指标预设: ${metric}`);
  }
  return out;
}

export function aggregateDaily(rows) {
  let pv = 0, uv = 0;
  for (const r of rows) {
    pv += Number(r.pv) || 0;
    uv += Number(r.uv) || 0;
  }
  return { pv, uv };
}

export function ratio(current, previous) {
  if (previous === 0 || previous == null || Number.isNaN(previous)) return null;
  return (current - previous) / previous;
}
