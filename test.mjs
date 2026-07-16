import { readFileSync } from 'fs';
import { rankBySheet, rank } from './lib/match.js';
import { buildQueries, resolveTimeRange, TIME_PRESETS, METRIC_PRESETS } from './lib/sql.js';

const scenarios = JSON.parse(readFileSync('./presets/scenarios.json', 'utf8'));
const events = JSON.parse(readFileSync('./presets/events.json', 'utf8')).events;
const ANCHOR = new Date('2026-07-06T12:00:00');

let pass = 0, fail = 0;
function assert(cond, name) {
  if (cond) { pass++; console.log(`  ✓ ${name}`); }
  else { fail++; console.log(`  ✗ ${name}`); }
}

console.log('\n=== MATCH: title="加粗"（图标按钮无 innerText） ===');
const fp1 = { innerText: '', ariaLabel: '', title: '加粗', parentText: '', tagName: 'button', className: 'toolbar-btn bold-btn', role: 'button', pathname: '/doc/xxx-spreadsheet' };
const r1 = rankBySheet(fp1, events, scenarios.url_to_sheet);
r1.slice(0, 3).forEach((x, i) => console.log(`  ${i+1}. tier=${x.tier} score=${x.score.toFixed(2)} ${x.evt.label_cn} · ${x.evt.event_action}`));
assert(r1[0]?.evt?.event_label?.includes('bold'), 'top1 应命中 bold 事件');
assert(r1[0]?.score > 10, 'top1 分数应 > 10（tier 3 精确匹配）');

console.log('\n=== MATCH: innerText="撤销" ===');
const fp2 = { innerText: '撤销', title: '', ariaLabel: '', parentText: '工具栏', tagName: 'button', className: 'undo', role: 'button', pathname: '/doc/xxx-spreadsheet' };
const r2 = rankBySheet(fp2, events, scenarios.url_to_sheet);
r2.slice(0, 3).forEach((x, i) => console.log(`  ${i+1}. tier=${x.tier} score=${x.score.toFixed(2)} ${x.evt.label_cn}`));
assert(r2[0]?.evt?.label_cn?.includes('撤销'), 'top1 应包含"撤销"');

console.log('\n=== MATCH: aria-label="插入图片" ===');
const fp3 = { innerText: '', ariaLabel: '插入图片', title: '', parentText: '', tagName: 'button', className: '', role: 'button', pathname: '/doc/xxx-spreadsheet' };
const r3 = rankBySheet(fp3, events, scenarios.url_to_sheet);
r3.slice(0, 3).forEach((x, i) => console.log(`  ${i+1}. tier=${x.tier} score=${x.score.toFixed(2)} ${x.evt.label_cn}`));

console.log('\n=== MATCH: URL 严格圈定 sheet（非 spreadsheet URL 无关键词） ===');
const fp4 = { innerText: '加粗', pathname: '/some/random/path' };
const r4 = rankBySheet(fp4, events, scenarios.url_to_sheet);
console.log(`  当 URL 未命中任何 sheet 规则：返回 ${r4.length} 条候选`);
r4.slice(0, 2).forEach((x, i) => console.log(`  ${i+1}. tier=${x.tier} score=${x.score.toFixed(2)} ${x.evt.label_cn}`));

console.log('\n=== TIME: 时间预设 ===');
TIME_PRESETS.filter(p => p.id !== 'custom').forEach(p => {
  const r = resolveTimeRange(p.id, { anchor: ANCHOR });
  console.log(`  ${p.label.padEnd(12)}: 本期 ${r.start}→${r.end}  |  上期 ${r.prevStart}→${r.prevEnd}`);
});
const custom = resolveTimeRange('custom', { anchor: ANCHOR, customStart: '2026-06-01', customEnd: '2026-06-15' });
console.log(`  自定义 6/1-6/15: 本期 ${custom.start}→${custom.end}  |  上期 ${custom.prevStart}→${custom.prevEnd}`);
assert(resolveTimeRange('last_7d', { anchor: ANCHOR }).start === '2026-06-30', 'last_7d 本期起始');
assert(resolveTimeRange('last_30d', { anchor: ANCHOR }).start === '2026-06-07', 'last_30d 本期起始');
assert(resolveTimeRange('this_month', { anchor: ANCHOR }).start === '2026-07-01', 'this_month 本期起始');
assert(resolveTimeRange('last_month', { anchor: ANCHOR }).start === '2026-06-01', 'last_month 本期起始');

console.log('\n=== METRIC: 指标预设 SQL ===');
METRIC_PRESETS.forEach(m => {
  const q = buildQueries({
    filters: { event_label: 'demo_toolbar_bold', event_action: 'click' },
    timePreset: 'last_7d',
    metric: m.id,
    anchor: ANCHOR,
  });
  const hasPrev = 'previous' in q.sqls;
  const first = q.sqls.current.split('\n')[0];
  console.log(`  ${m.label.padEnd(28)} 本期✓ 上期${hasPrev ? '✓' : '✗'}  首行: ${first}`);
});

console.log(`\n=== 总计: ${pass} pass / ${fail} fail ===`);
process.exit(fail > 0 ? 1 : 0);
