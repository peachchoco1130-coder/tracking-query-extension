import { runSql } from './lib/analytics-adapter.js';

chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => {});

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg?.type === 'KM_TRACK_RUN_SQL') {
    handleRunSql(msg.sql).then(sendResponse).catch((e) => sendResponse({ error: e.message }));
    return true;
  }
});

async function handleRunSql(sql) {
  try {
    const r = await runSql(sql, {
      onProgress: (p) => {
        console.log('[km-track bg] poll', p);
        const phase = p.phase === 'submitted'
          ? `已提交 (taskId=${p.taskId})`
          : `查询中 status=${p.status}${p.costTime ? ` cost=${p.costTime}ms` : ''}`;
        chrome.runtime.sendMessage({ type: 'KM_TRACK_RUN_PROGRESS', phase }).catch(() => {});
      },
    });
    return { rows: r.rows, columns: r.columns, costTimeMs: r.costTimeMs, taskId: r.taskId };
  } catch (e) {
    console.error('[km-track bg] runSql error', e);
    return { error: e.message };
  }
}
