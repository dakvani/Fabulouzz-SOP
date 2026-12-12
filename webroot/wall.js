'use strict';
/* wall display: read-only project command center for a client's monitor; refreshes every minute,
   keeps the last picture on screen if the connection drops for a while */
(function () {
  const src = document.body.dataset.src, host = document.getElementById('wall');
  let fails = 0;
  async function load() {
    try {
      const r = await fetch(src, { cache: 'no-store' });
      const d = await r.json();
      if (!r.ok) { host.innerHTML = '<div id="msg">' + SL.esc(d.error || 'This display is not available.') + '</div>'; return; }
      SL.render(host, d, { kiosk: true });
      fails = 0;
    } catch (e) {
      fails++;
      if (fails > 3 && !host.querySelector('.sl')) host.innerHTML = '<div id="msg">Waiting for the network…</div>';
    }
  }
  load();
  setInterval(load, 60000);
  document.getElementById('fs').onclick = () => { const el = document.documentElement; if (el.requestFullscreen) el.requestFullscreen().catch(() => {}); };
  // keep the screen awake where the browser allows it
  if ('wakeLock' in navigator) { const lock = () => navigator.wakeLock.request('screen').catch(() => {}); lock(); document.addEventListener('visibilitychange', () => { if (!document.hidden) lock(); }); }
})();
