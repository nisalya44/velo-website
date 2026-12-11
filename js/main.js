/* VELO website scripts: theme toggle, mobile menu, tabs, screenshot viewer. No dependencies. */
(function () {
  var root = document.documentElement;

  /* ---------- Theme ---------- */
  var themeBtn = document.querySelector('[data-theme-toggle]');
  var metaTheme = document.querySelectorAll('meta[name="theme-color"]');

  function currentTheme() {
    return root.getAttribute('data-theme') ||
      (window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');
  }

  function syncTheme() {
    var dark = currentTheme() === 'dark';
    if (themeBtn) {
      themeBtn.setAttribute('aria-pressed', String(dark));
      themeBtn.setAttribute('aria-label', dark ? 'Switch to light theme' : 'Switch to dark theme');
    }
    /* Colour the phone's browser bar to match the chosen theme */
    if (metaTheme.length) {
      metaTheme.forEach(function (m) { m.removeAttribute('media'); });
      for (var i = 1; i < metaTheme.length; i++) { metaTheme[i].remove(); }
      metaTheme[0].setAttribute('content', dark ? '#121120' : '#F6F5FB');
    }
  }

  if (themeBtn) {
    themeBtn.addEventListener('click', function () {
      var next = currentTheme() === 'dark' ? 'light' : 'dark';
      root.setAttribute('data-theme', next);
      try { localStorage.setItem('velo-theme', next); } catch (e) { /* storage may be blocked */ }
      syncTheme();
    });
  }
  syncTheme();

  /* ---------- Mobile menu ---------- */
  var navBtn = document.querySelector('.nav-toggle');
  var nav = document.getElementById('site-nav');
  function setMenu(open) {
    nav.setAttribute('data-open', String(open));
    navBtn.setAttribute('aria-expanded', String(open));
    navBtn.setAttribute('aria-label', open ? 'Close menu' : 'Open menu');
  }
  if (navBtn && nav) {
    navBtn.addEventListener('click', function () { setMenu(nav.getAttribute('data-open') !== 'true'); });
    nav.addEventListener('click', function (e) { if (e.target.closest('a')) setMenu(false); });
    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape' && nav.getAttribute('data-open') === 'true') { setMenu(false); navBtn.focus(); }
    });
    window.addEventListener('resize', function () { if (window.innerWidth > 1040) setMenu(false); });
  }

  /* ---------- Tabs ---------- */
  document.querySelectorAll('[data-tabs]').forEach(function (group) {
    var tabs = Array.prototype.slice.call(group.querySelectorAll('[role="tab"]'));

    var list = group.querySelector('[role="tablist"]');

    function select(tab, focus, user) {
      tabs.forEach(function (t) {
        var on = t === tab;
        t.setAttribute('aria-selected', String(on));
        t.setAttribute('tabindex', on ? '0' : '-1');
        var panel = document.getElementById(t.getAttribute('aria-controls'));
        if (panel) panel.hidden = !on;
      });
      if (focus) tab.focus();
      /* On phones the tab row scrolls sideways: keep the chosen tab in view */
      if (user && list && list.scrollWidth > list.clientWidth) {
        var left = tab.offsetLeft - (list.clientWidth - tab.offsetWidth) / 2;
        try { list.scrollTo({ left: left, behavior: 'smooth' }); } catch (e) { list.scrollLeft = left; }
      }
    }

    tabs.forEach(function (tab, i) {
      tab.addEventListener('click', function () { select(tab, false, true); });
      tab.addEventListener('keydown', function (e) {
        var target = null;
        if (e.key === 'ArrowRight') target = tabs[(i + 1) % tabs.length];
        if (e.key === 'ArrowLeft') target = tabs[(i - 1 + tabs.length) % tabs.length];
        if (e.key === 'Home') target = tabs[0];
        if (e.key === 'End') target = tabs[tabs.length - 1];
        if (target) { e.preventDefault(); select(target, true, true); }
      });
    });

    var hash = window.location.hash.replace('#', '');
    var fromHash = hash && group.querySelector('#tab-' + hash);
    select(fromHash || tabs[0], false, false);
  });

  /* ---------- Screenshot viewer (tap or click a screenshot to enlarge) ---------- */
  var shots = document.querySelectorAll('.shot img');
  if (shots.length && typeof HTMLDialogElement === 'function') {
    var dlg = document.createElement('dialog');
    dlg.className = 'lightbox';
    dlg.setAttribute('aria-label', 'Screenshot viewer');
    dlg.innerHTML =
      '<div class="lb-bar"><span></span><button type="button" class="btn btn-ghost btn-sm">Close</button></div>' +
      '<div class="lb-scroll"><img alt=""></div>';
    document.body.appendChild(dlg);
    var lbImg = dlg.querySelector('img');
    var lbText = dlg.querySelector('span');
    var lastBtn = null;

    dlg.querySelector('button').addEventListener('click', function () { dlg.close(); });
    dlg.addEventListener('click', function (e) { if (e.target === dlg) dlg.close(); });
    dlg.addEventListener('close', function () { if (lastBtn) lastBtn.focus(); });

    shots.forEach(function (img) {
      var btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'zoom';
      btn.setAttribute('aria-label', 'Enlarge screenshot: ' + img.alt);
      img.parentNode.insertBefore(btn, img);
      btn.appendChild(img);
      btn.addEventListener('click', function () {
        lastBtn = btn;
        lbImg.src = img.currentSrc || img.src;
        lbImg.alt = img.alt;
        lbImg.className = img.hasAttribute('data-tall') ? 'tall' : '';
        lbText.textContent = 'Scroll to pan around the screenshot';
        dlg.showModal();
      });
    });
  }

  /* ---------- Link check helper (runs entirely in the browser, sends nothing) ---------- */
  document.querySelectorAll('[data-link-check]').forEach(function (box) {
    var form = box.querySelector('form');
    var input = box.querySelector('input');
    var out = box.querySelector('[data-link-result]');
    var copyBtn = box.querySelector('[data-link-copy]');
    var current = '';

    function show(kind, text) {
      out.className = 'linkresult ' + kind;
      out.textContent = text;
      copyBtn.hidden = kind !== 'ok';
      copyBtn.textContent = 'Copy link';
    }
    function parse(value) {
      value = value.trim();
      if (!value) return null;
      if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(value)) value = 'https://' + value;
      try {
        var u = new URL(value);
        if ((u.protocol !== 'http:' && u.protocol !== 'https:') || u.hostname.indexOf('.') < 1) return false;
        return u;
      } catch (e) { return false; }
    }

    form.addEventListener('submit', function (e) {
      e.preventDefault();
      var u = parse(input.value);
      current = '';
      if (u === null) { show('err', 'Paste a link first.'); return; }
      if (u === false) {
        show('err', 'That does not look like a web address. A link starts with https:// and has a site name such as example.com.');
        return;
      }
      current = u.href;
      show('ok', 'The link looks good (' + u.hostname.replace(/^www\./, '') + '). Now open VELO, paste it into \u201cDownload from a link\u201d and press Check link.');
    });

    copyBtn.addEventListener('click', function () {
      function fallback() { input.focus(); input.select(); copyBtn.textContent = 'Press Ctrl+C to copy'; }
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(current).then(function () {
          copyBtn.textContent = 'Copied';
        }, fallback);
      } else { fallback(); }
    });
  });
})();
