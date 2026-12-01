/* =========================================================
   Spadafy — cookie consent and advertising opt-out
   Self-contained: include consent.css + this file on any page.

   - Nothing but necessary storage runs until the visitor chooses.
   - "Reject optional" is as easy as "Accept optional": same size, same place, one click.
   - Two optional purposes: analytics and advertising. Analytics alone never enables advertising.
   - A "yes" to any optional purpose lasts at most 6 months, then we ask again.
     A refusal is kept (it is not re-asked on a timer).
   - Advertising opt-outs live in their own record ("spadafy-ad-optout") that never expires on
     its own. They come from:
       · "Do Not Sell or Share My Personal Information" ([data-ad-optout] on any element), or
       · a Global Privacy Control signal (navigator.globalPrivacyControl).
     While GPC is on, advertising stays off whatever was stored before. When GPC goes away,
     the opt-out stays until the visitor turns advertising on themselves; time passing never
     switches it back on, and we never re-prompt for it.
   - Withdrawing a purpose clears our first-party storage for it, tells Google's consent API,
     and reloads the page if a tag of that purpose had already run, so it can't keep sending.
   - Any element with [data-cookie-settings] reopens the settings.
   - Third-party tags wait until allowed. Mark them up like:
       <script type="text/plain" data-consent="analytics" data-src="https://…"></script>
       <script type="text/plain" data-consent="advertising" data-src="https://…"></script>
     and they are switched on the moment that purpose is allowed (Basic Consent Mode:
     Google tags are not loaded at all while denied).
   - Other code can read the choice:
       window.spadafyConsent.get()  → { analytics, advertising, gpc, optedOut, ts } or null
       document.addEventListener('spadafy:consent', e => e.detail)
   ========================================================= */
(() => {
  'use strict';
  const KEY = 'spadafy-consent';
  const OPTOUT_KEY = 'spadafy-ad-optout';
  const POLICY_VERSION = 2;
  const RENEW_AFTER = 180 * 24 * 60 * 60 * 1000;        // positive permission: renew within 6 months
  const POLICY_URL = 'privacy-policy.html';
  const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const gpc = navigator.globalPrivacyControl === true;

  const CATS = [
    { id: 'necessary', title: 'Necessary', text: 'Security, core website functions, and remembering your privacy choices. Chat storage is used only when you open chat. These don’t depend on analytics or advertising permission.', locked: true },
    { id: 'analytics', title: 'Analytics', text: 'Google Analytics and configured Microsoft/Bing measurement help us understand visits and website use.' },
    { id: 'advertising', title: 'Advertising', text: 'Google Ads, LinkedIn, Meta and, if used, Microsoft Advertising measure our campaigns and support relevant ads. This can count as “selling” or “sharing” under some US privacy laws.' }
  ];

  /* What each purpose can store. TODO before launch: rebuild this from the deployed site
     (names, lifespans and providers as actually observed) — these are the vendors' documented defaults. */
  const TECH = {
    necessary: [
      ['spadafy-consent', 'Spadafy', 'Remembers your cookie choices', 'Local storage · first-party', 'Until changed; a “yes” is renewed within 6 months'],
      ['spadafy-ad-optout', 'Spadafy', 'Remembers an advertising opt-out or GPC signal', 'Local storage · first-party', 'Until you change it'],
      ['spadafy-visited, spadafy-nav', 'Spadafy', 'Page-to-page navigation animation', 'Session storage · first-party', 'Until the tab closes']
    ],
    analytics: [
      ['_ga', 'Google Analytics', 'Distinguishes visitors', 'Cookie · first-party', '2 years'],
      ['_ga_<container-id>', 'Google Analytics', 'Keeps session state', 'Cookie · first-party', '2 years']
    ],
    advertising: [
      ['_gcl_au', 'Google Ads', 'Measures ad conversions', 'Cookie · first-party', '90 days'],
      ['li_sugr, bcookie, lidc, UserMatchHistory, AnalyticsSyncHistory', 'LinkedIn Insight Tag', 'Campaign measurement and ad targeting', 'Cookies · third-party', '1 day to 1 year'],
      ['_fbp, fr', 'Meta Pixel', 'Campaign measurement and ad delivery', 'Cookies · first- and third-party', '90 days'],
      ['_uetsid, _uetvid, MUID', 'Microsoft Advertising (if used)', 'Campaign measurement', 'Cookies · first- and third-party', '1 day to 13 months']
    ]
  };
  /* first-party storage we remove when a purpose is withdrawn */
  const CLEAR = {
    analytics: [/^_ga($|_)/, /^_gid$/, /^_clck$/, /^_clsk$/],
    advertising: [/^_gcl_/, /^_fbp$/, /^_fbc$/, /^_uet/, /^li_/, /^_ttp$/]
  };

  /* ---------- storage ---------- */
  const load = k => { try { return JSON.parse(localStorage.getItem(k)); } catch (e) { return null; } };
  const store = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) { /* private mode: lasts this page view */ } };

  function readOptOut() { return load(OPTOUT_KEY); }
  function recordOptOut(source) {
    const o = readOptOut();
    if (o && o.source === source) return o;
    const n = { ts: Date.now(), source, first: o ? o.first : Date.now() };
    store(OPTOUT_KEY, n);
    return n;
  }
  function clearOptOut() { try { localStorage.removeItem(OPTOUT_KEY); } catch (e) {} }

  /* the stored choice, or null if we need to ask */
  function readChoice() {
    let c = load(KEY);
    if (!c) return null;
    if (c.v === 1) {
      // v1 had "marketing". Keep refusals; old permissions must be asked for again.
      if (c.analytics || c.marketing) return null;
      c = { v: POLICY_VERSION, ts: c.ts, analytics: false, advertising: false };
      store(KEY, c);
    }
    if (c.v !== POLICY_VERSION) return null;
    if ((c.analytics || c.advertising) && Date.now() - c.ts > RENEW_AFTER) return null;   // renew a "yes"; never re-ask a refusal on a timer
    return c;
  }

  /* what is actually allowed right now, after opt-outs and GPC */
  function effective() {
    const c = readChoice();
    const o = readOptOut();
    const optedOut = gpc || !!o;
    return {
      decided: !!c,
      analytics: !!(c && c.analytics),
      advertising: !!(c && c.advertising) && !optedOut,
      gpc, optedOut, optOutSource: gpc ? 'gpc' : (o ? o.source : null),
      ts: c ? c.ts : null
    };
  }

  let last = { analytics: false, advertising: false };
  function commit(choice, { userTurnedOnAds = false } = {}) {
    if (userTurnedOnAds && !gpc) clearOptOut();
    const c = { v: POLICY_VERSION, ts: Date.now(), analytics: !!choice.analytics, advertising: !!choice.advertising };
    if (c.advertising && (gpc || readOptOut())) c.advertising = false;
    if (!c.advertising && choice.advertising === false && last.advertising && !readOptOut()) recordOptOut('settings');
    store(KEY, c);
    return refresh();
  }

  /* bring the page in line with what is allowed */
  function refresh() {
    const e = effective();
    const withdrawn = ['analytics', 'advertising'].filter(p => last[p] && !e[p]);
    updateGoogle(e);
    withdrawn.forEach(clearStorage);
    const ran = withdrawn.some(p => document.querySelector(`script[data-consent="${p}"][data-done]`));
    last = { analytics: e.analytics, advertising: e.advertising };
    document.dispatchEvent(new CustomEvent('spadafy:consent', { detail: publicState(e) }));
    if (ran) { setTimeout(() => location.reload(), 900); return e; }   // a running tag can't be unloaded: start the page clean
    apply(e);
    return e;
  }
  function publicState(e) { return { analytics: e.analytics, advertising: e.advertising, gpc: e.gpc, optedOut: e.optedOut, ts: e.ts }; }

  /* switch on any tags the visitor has now allowed */
  function apply(e) {
    document.querySelectorAll('script[type="text/plain"][data-consent]').forEach(tag => {
      if (!e[tag.dataset.consent] || tag.dataset.done) return;
      const s = document.createElement('script');
      [...tag.attributes].forEach(a => { if (!['type', 'data-consent', 'data-src'].includes(a.name)) s.setAttribute(a.name, a.value); });
      if (tag.dataset.src) s.src = tag.dataset.src; else s.textContent = tag.textContent;
      tag.dataset.done = '1';
      tag.after(s);
    });
  }
  function updateGoogle(e) {
    if (typeof window.gtag !== 'function') return;
    const v = ok => ok ? 'granted' : 'denied';
    window.gtag('consent', 'update', {
      analytics_storage: v(e.analytics),
      ad_storage: v(e.advertising), ad_user_data: v(e.advertising), ad_personalization: v(e.advertising)
    });
  }
  function clearStorage(purpose) {
    const pats = CLEAR[purpose] || [];
    const host = location.hostname;
    const domains = ['', host, '.' + host, '.' + host.split('.').slice(-2).join('.')];
    document.cookie.split(';').map(s => s.split('=')[0].trim()).filter(n => n && pats.some(p => p.test(n))).forEach(n => {
      domains.forEach(d => { document.cookie = `${n}=; Max-Age=0; path=/${d ? '; domain=' + d : ''}`; });
    });
    [localStorage, sessionStorage].forEach(st => {
      try { Object.keys(st).filter(k => pats.some(p => p.test(k))).forEach(k => st.removeItem(k)); } catch (e) {}
    });
  }

  /* ---------- markup helpers ---------- */
  const esc = s => String(s).replace(/[&<>"]/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[ch]));
  const techList = id => `
    <details class="ck-tech">
      <summary>${TECH[id].length} ${TECH[id].length === 1 ? 'technology' : 'technologies'}</summary>
      <ul>${TECH[id].map(([name, prov, purpose, kind, life]) => `
        <li><b>${esc(name)}</b><span>${esc(prov)} · ${esc(purpose)}</span><span>${esc(kind)} · ${esc(life)}</span></li>`).join('')}
      </ul>
    </details>`;

  /* ---------- banner ---------- */
  const banner = document.createElement('section');
  banner.className = 'ck-banner';
  banner.setAttribute('aria-labelledby', 'ck-title');
  banner.setAttribute('aria-describedby', 'ck-text');
  banner.innerHTML = `
    <div class="ck-head">
      <span class="ck-mark" aria-hidden="true"></span>
      <h2 class="ck-title" id="ck-title">Cookies, your call.</h2>
    </div>
    <p class="ck-text" id="ck-text">We use necessary storage to run this site. With your OK, we’d also use analytics to understand how the site is used, and advertising tools to measure our campaigns. Both stay off unless you allow them. <a href="${POLICY_URL}#cookies">Read our Privacy Policy</a>.</p>
    <p class="ck-gpc" data-gpc-note hidden>Your browser’s Global Privacy Control signal is on, so advertising stays off.</p>
    <div class="ck-btns">
      <button class="ck-btn" type="button" data-ck="reject">Reject optional</button>
      <button class="ck-btn" type="button" data-ck="accept">Accept optional</button>
    </div>
    <button class="ck-link" type="button" data-ck="settings">Manage preferences</button>`;

  /* ---------- settings dialog ---------- */
  const dlg = document.createElement('dialog');
  dlg.className = 'ck-dialog';
  dlg.setAttribute('aria-labelledby', 'ck-d-title');
  dlg.setAttribute('data-lenis-prevent', '');
  dlg.innerHTML = `
    <form class="ck-panel" method="dialog">
      <button class="ck-close" type="button" data-ck="close" aria-label="Close cookie settings"></button>
      <h2 class="ck-d-title" id="ck-d-title">Cookie settings</h2>
      <p class="ck-d-text">Choose which optional technologies we can use. Optional ones are off until you allow them, and you can change this any time from the footer or the <a href="${POLICY_URL}#cookies">Privacy Policy</a>.</p>
      <ul class="ck-cats">
        ${CATS.map(c => `
        <li class="ck-cat">
          <div class="ck-cat-row">
            <div class="ck-cat-text">
              <h3 class="ck-cat-t" id="ck-${c.id}-t">${c.title}</h3>
              <p class="ck-cat-d" id="ck-${c.id}-d">${c.text}</p>
              ${c.id === 'advertising' ? '<p class="ck-gpc" data-optout-note hidden></p>' : ''}
            </div>
            <label class="ck-switch">
              <input type="checkbox" role="switch" name="${c.id}" aria-labelledby="ck-${c.id}-t" aria-describedby="ck-${c.id}-d" ${c.locked ? 'checked disabled' : ''}>
              <span class="ck-track" aria-hidden="true"></span>
              <span class="ck-state" aria-hidden="true">${c.locked ? 'Always on' : ''}</span>
            </label>
          </div>
          ${techList(c.id)}
        </li>`).join('')}
      </ul>
      <div class="ck-d-btns">
        <button class="ck-btn ck-btn-ghost" type="button" data-ck="reject">Reject optional</button>
        <button class="ck-btn ck-btn-ghost" type="button" data-ck="save">Save my choices</button>
        <button class="ck-btn" type="button" data-ck="accept">Accept optional</button>
      </div>
    </form>`;

  const inputs = () => [...dlg.querySelectorAll('input[name]:not([name="necessary"])')];
  const adInput = () => dlg.querySelector('input[name="advertising"]');
  function syncStates() {
    inputs().forEach(i => { i.parentElement.querySelector('.ck-state').textContent = i.disabled ? 'Off (GPC)' : i.checked ? 'On' : 'Off'; });
  }
  function syncNotes() {
    const e = effective();
    banner.querySelector('[data-gpc-note]').hidden = !gpc;
    const note = dlg.querySelector('[data-optout-note]');
    note.hidden = !e.optedOut;
    note.textContent = gpc
      ? 'Your browser’s Global Privacy Control signal is on. We treat it as an opt-out of sale, sharing and targeted advertising, so this stays off.'
      : 'You opted out of sale and sharing for advertising on this browser. It stays off unless you switch it on here.';
    const ad = adInput();
    ad.disabled = gpc;
  }
  function showBanner() {
    if (banner.isConnected && banner.classList.contains('on')) return;
    syncNotes();
    document.body.prepend(banner);
    requestAnimationFrame(() => requestAnimationFrame(() => banner.classList.add('on')));
  }
  function hideBanner() {
    if (!banner.isConnected) return;
    banner.classList.remove('on'); banner.classList.add('off');
    setTimeout(() => { banner.remove(); banner.classList.remove('off'); }, reduce ? 0 : 500);
  }
  let opener = null;
  function openSettings() {
    const e = effective();
    if (!dlg.isConnected) document.body.appendChild(dlg);
    dlg.querySelector('input[name="analytics"]').checked = e.analytics;
    adInput().checked = e.advertising;
    syncNotes(); syncStates();
    opener = document.activeElement;
    dlg.showModal();
    requestAnimationFrame(() => requestAnimationFrame(() => dlg.classList.add('on')));
  }
  function closeSettings() {
    if (!dlg.open) return;
    dlg.classList.remove('on');
    setTimeout(() => { dlg.close(); if (opener && opener.focus) opener.focus({ preventScroll: true }); }, reduce ? 0 : 300);
  }
  function decide(kind) {
    let e;
    if (kind === 'accept') e = commit({ analytics: true, advertising: true }, { userTurnedOnAds: true });
    else if (kind === 'reject') e = commit({ analytics: false, advertising: false });
    else {
      const want = Object.fromEntries(inputs().map(i => [i.name, i.checked]));
      e = commit(want, { userTurnedOnAds: want.advertising && !last.advertising });
    }
    hideBanner(); closeSettings();
    const adNote = e.gpc ? ' Advertising stays off (Global Privacy Control).' : '';
    toast(kind === 'reject' ? 'Only necessary storage is used.'
      : kind === 'accept' ? (e.advertising ? 'Analytics and advertising allowed.' : 'Analytics allowed.' + adNote)
      : 'Your choices are saved.' + adNote);
  }

  /* "Do Not Sell or Share My Personal Information": a direct, one-click opt-out */
  function optOut() {
    const c = readChoice();
    recordOptOut(gpc ? 'gpc' : 'dns');
    commit({ analytics: c ? c.analytics : false, advertising: false });
    if (dlg.open) { adInput().checked = false; syncNotes(); syncStates(); }
    toast('You’ve opted out of sale and sharing for advertising on this browser.');
  }

  /* a small confirmation so the click visibly did something */
  const live = document.createElement('p');
  live.className = 'ck-toast'; live.setAttribute('role', 'status');
  let toastT = 0;
  function toast(msg) {
    if (!live.isConnected) document.body.appendChild(live);
    live.textContent = msg; live.classList.add('on');
    clearTimeout(toastT); toastT = setTimeout(() => live.classList.remove('on'), 3600);
  }

  document.addEventListener('click', e => {
    const b = e.target.closest('[data-ck]');
    if (b) {
      const k = b.dataset.ck;
      if (k === 'settings') openSettings();
      else if (k === 'close') closeSettings();
      else decide(k);
      return;
    }
    if (e.target.closest('[data-ad-optout]')) { e.preventDefault(); optOut(); return; }
    if (e.target.closest('[data-cookie-settings]')) { e.preventDefault(); openSettings(); }
  });
  dlg.addEventListener('change', syncStates);
  dlg.addEventListener('cancel', e => { e.preventDefault(); closeSettings(); });
  dlg.addEventListener('click', e => { if (e.target === dlg) closeSettings(); });

  window.spadafyConsent = {
    get: () => { const e = effective(); return e.decided || e.optedOut ? publicState(e) : null; },
    open: openSettings,
    optOut
  };

  const start = () => {
    if (gpc) recordOptOut('gpc');                    // remember it, so its later absence isn't read as consent
    const e = effective();
    last = { analytics: e.analytics, advertising: e.advertising };
    updateGoogle(e);
    apply(e);
    if (!e.decided) setTimeout(showBanner, reduce ? 0 : 700);
  };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start); else start();
})();
