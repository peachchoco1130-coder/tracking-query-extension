function normalizeText(s) {
  return (s || '').toString().toLowerCase().replace(/[-_\s]+/g, '');
}

function bigrams(s) {
  const t = normalizeText(s);
  const out = new Set();
  for (let i = 0; i < t.length - 1; i++) out.add(t.slice(i, i + 2));
  return out;
}

function jaccard(a, b) {
  if (!a.size || !b.size) return 0;
  let inter = 0;
  for (const x of a) if (b.has(x)) inter++;
  return inter / (a.size + b.size - inter);
}

function leafOf(labelCn) {
  if (!labelCn) return '';
  const parts = labelCn.split(/[-–—>》→›»]/);
  return parts[parts.length - 1].trim();
}

function elementTokens(fp) {
  const tokens = [
    fp.innerText,
    fp.ariaLabel,
    fp.title,
    fp.describedText,
    fp.visibleTooltip,   // JS 单独渲染的浮层 tooltip 文本
    fp.containerContext, // 上溯 DOM 推断的容器类型："工具栏"/"右键菜单"/...
    fp.parentText,
  ]
    .map((s) => (s || '').trim())
    .filter((s) => s && s.length > 0 && s.length <= 80);

  // visibleTooltip 可能含多条用 "|" 分隔，展开
  const expanded = [];
  for (const t of tokens) {
    if (t.includes('|')) {
      for (const p of t.split('|')) {
        const s = p.trim();
        if (s && s.length <= 40) expanded.push(s);
      }
    } else {
      expanded.push(t);
    }
  }
  return expanded;
}

function classnameTokens(fp) {
  const cls = (fp.className || '').toString().split(/[\s_-]+/);
  const attrs = (fp.attrs || '').toString().split(/[\s=_-]+/);
  return [...cls, ...attrs].filter((s) => s && s.length >= 3 && /[a-zA-Z]/.test(s));
}

export function pickSheet(pathname, urlToSheet) {
  const p = (pathname || '').toLowerCase();
  for (const rule of urlToSheet) {
    if (p.includes(rule.match)) return rule.sheet;
  }
  return null;
}

function scoreEvent(fp, evt) {
  const elTokens = elementTokens(fp);
  const enTokens = classnameTokens(fp);
  if (!elTokens.length && !enTokens.length) return { score: 0, tier: 0 };

  const labelCn = evt.label_cn || evt.desc_cn || '';
  const labelEn = evt.event_label || evt.event_category || '';
  const leaf = leafOf(labelCn);

  const labelCnN = normalizeText(labelCn);
  const labelEnN = normalizeText(labelEn);
  const leafN = normalizeText(leaf);

  let score = 0;
  let tier = 0;

  for (const raw of elTokens) {
    const n = normalizeText(raw);
    if (!n) continue;
    if (leafN && (n === leafN || leafN.includes(n) || n.includes(leafN))) {
      score += 10 + Math.min(n.length, leafN.length);
      tier = Math.max(tier, 3);
    } else if (labelCnN && labelCnN.includes(n) && n.length >= 2) {
      score += 5 + Math.min(n.length, 4);
      tier = Math.max(tier, 2);
    }
  }

  for (const raw of enTokens) {
    const n = normalizeText(raw);
    if (!n) continue;
    if (labelEnN && labelEnN.includes(n)) {
      score += 3 + Math.min(n.length, 4) * 0.3;
      tier = Math.max(tier, 1);
    }
  }

  const cnQuery = bigrams(elTokens.join(' '));
  const cnHay = bigrams(labelCn + ' ' + (evt.desc_cn || '') + ' ' + (evt.extra || ''));
  score += jaccard(cnQuery, cnHay) * 2;

  return { score, tier };
}

export function rank(fp, events, { topK = 5, minScore = 0.05 } = {}) {
  const scored = [];
  for (const evt of events) {
    const s = scoreEvent(fp, evt);
    if (s.score >= minScore) scored.push({ evt, score: s.score, tier: s.tier });
  }
  scored.sort((a, b) => (b.tier - a.tier) || (b.score - a.score));
  return scored.slice(0, topK);
}

export function rankBySheet(fp, events, urlToSheet, opts = {}) {
  const sheet = pickSheet(fp.pathname, urlToSheet);
  const pool = sheet ? events.filter((e) => e.sheet === sheet) : events;
  const result = rank(fp, pool, opts);
  if (sheet && result.length > 0) return result;
  if (sheet && result.length === 0) {
    return rank(fp, events, opts);
  }
  return result;
}
