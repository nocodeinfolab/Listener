(() => {
  const TABS = [
    ['index.html', 'Overview', 'overview'],
    ['conversations.html', 'Conversations', 'conversations'],
    ['opportunities.html', 'Pipeline', 'opportunities'],
    ['insights.html', 'Insights', 'insights'],
    ['monitors.html', 'Monitors', 'monitors'],
  ];

  // Calls the API. Any 401 sends the user to the login page.
  window.api = async (path, opts = {}) => {
    const res = await fetch(path, {
      ...opts,
      headers: { 'Content-Type': 'application/json', ...(opts.headers || {}) },
      body: opts.body ? JSON.stringify(opts.body) : undefined,
    });
    if (res.status === 401) {
      location.href = '/login.html';
      throw new Error('Not signed in');
    }
    if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || 'Request failed');
    return res.json();
  };

  // Scraped URLs are untrusted: only http(s) links are allowed.
  window.safeUrl = (u) => (/^https?:\/\//i.test(u || '') ? u : '#');
  window.fmtWhen = (c) =>
    (c.published_at ? 'Posted ' : 'Found ') + new Date(c.published_at || c.found_at).toLocaleString();
  window.srcName = (s) => ({ x: 'X', facebook: 'Facebook', tiktok: 'TikTok', nairaland: 'Nairaland', web: 'Web' }[s] || s);

    // Source badges. Icon markup comes only from constants here, never from scraped data.
  const SRC_LABELS = { x: 'X', facebook: 'Facebook', tiktok: 'TikTok', nairaland: 'Nairaland', web: 'Web' };
  window.srcIcon = (s, withName = false) => {
    const key = SRC_LABELS[s] ? s : 'web';
    const label = SRC_LABELS[key];
    const brand = (window.SRC_ICONS || {})[key];
    const stroke = 'fill="none" stroke="#0f5c55" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"';
    let svg;
    if (brand) {
      svg = `<svg viewBox="0 0 24 24" width="17" height="17" fill="#${brand.hex}" aria-hidden="true"><path d="${brand.path}"/></svg>`;
    } else if (key === 'nairaland') {
      svg = `<svg viewBox="0 0 24 24" width="17" height="17" ${stroke} aria-hidden="true"><path d="M4 5h16v11H9l-5 4z"/></svg>`;
    } else {
      svg = `<svg viewBox="0 0 24 24" width="17" height="17" ${stroke} aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3c3 3.2 3 14.8 0 18M12 3c-3 3.2-3 14.8 0 18"/></svg>`;
    }
    return `<span class="srcicon${withName ? ' named' : ''}" role="img" aria-label="${label}" title="${label}">${svg}${withName ? `<span>${label}</span>` : ''}</span>`;
  };
  
  document.addEventListener('DOMContentLoaded', async () => {
    const active = document.body.dataset.tab;
    const header = document.createElement('header');
    header.className = 'topbar';
    header.innerHTML =
      '<div class="brand">Listener</div>' +
      '<nav class="tabs" aria-label="Main">' +
      TABS.map(([href, label, key]) =>
        `<a href="/${href}"${key === active ? ' class="active" aria-current="page"' : ''}>${label}</a>`
      ).join('') +
      '</nav><div class="who"><span id="who"></span><button class="btn" id="signout">Sign out</button></div>';
    document.body.prepend(header);

    document.getElementById('signout').onclick = async () => {
      await fetch('/api/logout', { method: 'POST' });
      location.href = '/login.html';
    };
    try {
      const me = await api('/api/me');
      document.getElementById('who').textContent = `${me.user.name} · ${me.account.name}`;
    } catch {}
  });
})();