/** Privacy-safe demo adapter. Replace with an authorized analytics API. */
export async function runSql(sql, { onProgress = null } = {}) {
  onProgress?.({ phase: 'submitted', taskId: 'demo-task' });
  await new Promise((resolve) => setTimeout(resolve, 250));
  onProgress?.({ phase: 'poll', taskId: 'demo-task', status: 2, costTime: 250 });
  return {
    taskId: 'demo-task',
    columns: [{ prop: 'logdate' }, { prop: 'pv' }, { prop: 'uv' }],
    rows: [{ logdate: new Date().toISOString().slice(0, 10), pv: 128, uv: 84 }],
    costTimeMs: 250,
    demo: true,
    generatedSql: sql,
  };
}
