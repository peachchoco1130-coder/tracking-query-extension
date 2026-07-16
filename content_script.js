(function () {
  if (window.__kmTrackingContentLoaded__) return;
  window.__kmTrackingContentLoaded__ = true;
  const isTop = window.top === window;
  const LOG = (...a) => console.log('[km-track]', isTop ? 'top' : 'frame', ...a);
  LOG('content_script loaded on', location.href);

  function isExtValid() {
    try { return !!(chrome && chrome.runtime && chrome.runtime.id); } catch { return false; }
  }

  function warnExtDead() {
    if (!hintEl) return;
    hintEl.textContent = '⚠️ 扩展已重载，请刷新此页面（Cmd+R / F5）';
    hintEl.style.background = 'rgba(239, 68, 68, 0.95)';
  }

  let overlayEl = null;
  let hintEl = null;
  let hoverEl = null;
  let active = false;

  function ensureOverlay() {
    if (overlayEl) return overlayEl;
    overlayEl = document.createElement('div');
    Object.assign(overlayEl.style, {
      position: 'fixed',
      pointerEvents: 'none',
      zIndex: 2147483646,
      border: '2px solid #4c8bf5',
      background: 'rgba(76, 139, 245, 0.16)',
      borderRadius: '3px',
      transition: 'all 40ms linear',
      display: 'none',
      boxSizing: 'border-box',
    });
    document.documentElement.appendChild(overlayEl);

    hintEl = document.createElement('div');
    hintEl.id = '__km_tracking_hint__';
    Object.assign(hintEl.style, {
      position: 'fixed',
      top: '12px',
      left: '50%',
      transform: 'translateX(-50%)',
      background: 'rgba(20, 20, 20, 0.92)',
      color: '#fafafa',
      padding: '8px 14px',
      borderRadius: '8px',
      fontSize: '12px',
      fontFamily: '-apple-system, "PingFang SC", sans-serif',
      zIndex: 2147483647,
      pointerEvents: 'none',
      boxShadow: '0 4px 12px rgba(0,0,0,0.4)',
      backdropFilter: 'blur(6px)',
      border: '1px solid rgba(255,255,255,0.08)',
    });
    hintEl.textContent = '🎯 KM 埋点：点击目标元素，按 Esc 退出';
    document.documentElement.appendChild(hintEl);
    return overlayEl;
  }

  function removeOverlay() {
    if (overlayEl) { overlayEl.remove(); overlayEl = null; }
    if (hintEl) { hintEl.remove(); hintEl = null; }
  }

  function collectDataAttrs(el) {
    const out = [];
    for (const a of el.attributes || []) {
      if (a.name === 'class' || a.name === 'style' || a.name === 'src' || a.name === 'href') continue;
      if (!a.value || a.value.length > 80) continue;
      out.push(`${a.name}=${a.value}`);
    }
    return out.join(' ');
  }

  function textFromDescribedBy(el) {
    const ref = el.getAttribute('aria-describedby') || el.getAttribute('aria-labelledby');
    if (!ref) return '';
    const parts = [];
    for (const id of ref.split(/\s+/)) {
      const t = document.getElementById(id);
      if (t) parts.push((t.innerText || t.textContent || '').trim().slice(0, 60));
    }
    return parts.join(' ');
  }

  // 上溯 ancestor 链，从 role / class / 标签 推断当前元素所处容器类型
  // 返回中文语义标记，例如 "工具栏" / "右键菜单" / "侧边栏"，供匹配器直接消费
  const CONTAINER_HINTS = [
    { test: (el) => el.getAttribute('role') === 'toolbar', tag: '工具栏' },
    { test: (el) => el.getAttribute('role') === 'menubar', tag: '工具栏' },
    { test: (el) => el.getAttribute('role') === 'menu', tag: '菜单' },
    { test: (el) => /toolbar/i.test(el.className || ''), tag: '工具栏' },
    { test: (el) => /context[-_]?menu|contextmenu|right[-_]?click/i.test(el.className || ''), tag: '右键菜单' },
    { test: (el) => /dropdown|drop[-_]?down/i.test(el.className || ''), tag: '下拉' },
    { test: (el) => /sidebar|side[-_]?bar|side[-_]?panel/i.test(el.className || ''), tag: '侧边栏' },
    { test: (el) => /header|top[-_]?bar|nav[-_]?bar/i.test(el.className || ''), tag: '顶部' },
    { test: (el) => /footer/i.test(el.className || ''), tag: '底部' },
    { test: (el) => /modal|dialog/i.test(el.className || ''), tag: '弹窗' },
    { test: (el) => el.getAttribute('role') === 'dialog', tag: '弹窗' },
    { test: (el) => /popover/i.test(el.className || ''), tag: '悬浮层' },
    { test: (el) => /tab[-_]?bar|tabs\b/i.test(el.className || ''), tag: '标签栏' },
  ];

  function inferContainerContext(el) {
    const tags = new Set();
    let cur = el.parentElement;
    let depth = 0;
    while (cur && cur !== document.body && depth < 10) {
      for (const h of CONTAINER_HINTS) {
        try { if (h.test(cur)) tags.add(h.tag); } catch {}
      }
      cur = cur.parentElement;
      depth++;
    }
    return [...tags].join(' ');
  }

  // 全页扫描当前可见的 tooltip / popover 浮层（JS 独立渲染的那种）
  function visibleTooltipsText() {
    const SELECTORS = [
      '[role="tooltip"]',
      '.tooltip', '.el-tooltip__popper', '.ant-tooltip', '.rc-tooltip',
      '[class*="tooltip"]', '[class*="Tooltip"]',
      '[class*="popover"]', '[class*="Popover"]',
    ];
    const out = new Set();
    let nodes;
    try { nodes = document.querySelectorAll(SELECTORS.join(',')); } catch { return ''; }
    for (const n of nodes) {
      const rect = n.getBoundingClientRect();
      if (rect.width < 4 || rect.height < 4) continue;
      const cs = getComputedStyle(n);
      if (cs.display === 'none' || cs.visibility === 'hidden' || cs.opacity === '0') continue;
      const txt = (n.innerText || n.textContent || '').trim().replace(/\s+/g, ' ').slice(0, 80);
      if (!txt) continue;
      // 过滤太长的（多半是菜单而不是 tooltip）
      if (txt.length > 40) continue;
      out.add(txt);
    }
    return [...out].join(' | ');
  }

  function collectFingerprint(el) {
    const text = (el.innerText || '').trim().slice(0, 60);
    let parent = el.parentElement;
    const parentTexts = [];
    for (let i = 0; i < 3 && parent; i++) {
      const t = (parent.getAttribute('aria-label') || parent.title || '').trim();
      if (t) parentTexts.push(t.slice(0, 30));
      parent = parent.parentElement;
    }
    const domPath = [];
    let cur = el;
    for (let i = 0; i < 5 && cur && cur !== document.body; i++) {
      const tag = cur.tagName ? cur.tagName.toLowerCase() : '';
      const cls = (cur.className && typeof cur.className === 'string')
        ? cur.className.split(/\s+/).slice(0, 2).join('.')
        : '';
      domPath.unshift(cls ? `${tag}.${cls}` : tag);
      cur = cur.parentElement;
    }

    // 采集尽可能多的语义提示：所有 data-* / aria-* 属性值 + describedby 文本 + 页面可见 tooltip + 容器上下文
    const attrs = collectDataAttrs(el);
    const describedText = textFromDescribedBy(el);
    const visibleTooltip = visibleTooltipsText();
    const containerContext = inferContainerContext(el);

    return {
      innerText: text,
      parentText: parentTexts.join(' '),
      ariaLabel: el.getAttribute('aria-label') || '',
      title: el.title || el.getAttribute('data-tooltip') || el.getAttribute('data-original-title') || el.getAttribute('data-title') || '',
      describedText,
      visibleTooltip,
      containerContext,
      attrs,
      tagName: el.tagName ? el.tagName.toLowerCase() : '',
      className: (typeof el.className === 'string') ? el.className : '',
      role: el.getAttribute('role') || '',
      pathname: location.pathname,
      href: location.href,
      domPath: domPath.join(' > '),
    };
  }

  function onMove(e) {
    if (!active) return;
    const el = e.target;
    if (el === hoverEl) return;
    hoverEl = el;
    const rect = el.getBoundingClientRect();
    const ov = ensureOverlay();
    ov.style.display = 'block';
    ov.style.left = rect.left + 'px';
    ov.style.top = rect.top + 'px';
    ov.style.width = rect.width + 'px';
    ov.style.height = rect.height + 'px';
  }

  function onClick(e) {
    if (!active) return;
    e.preventDefault();
    e.stopPropagation();
    e.stopImmediatePropagation();
    const fp = collectFingerprint(e.target);
    LOG('picked element, fingerprint:', fp);
    if (!isExtValid()) {
      warnExtDead();
      stop();
      return;
    }
    try {
      chrome.runtime.sendMessage({ type: 'KM_TRACK_FINGERPRINT', fingerprint: fp })
        .catch((err) => { LOG('sendMessage error', err); if (!isExtValid()) warnExtDead(); });
    } catch (err) {
      LOG('sendMessage sync error', err);
      warnExtDead();
    }
    stop();
  }

  function onKey(e) {
    if (!active) return;
    if (e.key === 'Escape') {
      e.preventDefault();
      stop();
    }
  }

  function start() {
    if (active) return;
    active = true;
    ensureOverlay();
    document.addEventListener('mousemove', onMove, true);
    document.addEventListener('click', onClick, true);
    document.addEventListener('keydown', onKey, true);
  }

  function stop() {
    active = false;
    removeOverlay();
    document.removeEventListener('mousemove', onMove, true);
    document.removeEventListener('click', onClick, true);
    document.removeEventListener('keydown', onKey, true);
  }

  if (isExtValid()) {
    chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
      LOG('received message', msg?.type);
      if (msg?.type === 'KM_TRACK_START_PICK') {
        start();
        sendResponse({ ok: true, frame: isTop ? 'top' : 'child' });
      } else if (msg?.type === 'KM_TRACK_STOP_PICK') {
        stop();
        sendResponse({ ok: true });
      }
      return true;
    });
  } else {
    LOG('extension context invalidated at load; skip listener registration');
  }
})();
