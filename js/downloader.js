/* VELO online downloader page: paste a link, see what it contains, save it. No dependencies. */
(function () {
  var API = String(window.VELO_API || '').replace(/\/+$/, '');
  var form = document.getElementById('dl-form');
  if (!form) return;

  var input = document.getElementById('dl-url');
  var goBtn = document.getElementById('dl-go');
  var pasteBtn = document.getElementById('dl-paste');
  var statusEl = document.getElementById('dl-status');
  var result = document.getElementById('dl-result');
  var busy = false;
  var currentUrl = '';   /* the link the visitor pasted; video and audio jobs need it */

  /* ---------- small helpers ---------- */
  function el(tag, props, kids) {
    var n = document.createElement(tag);
    Object.keys(props || {}).forEach(function (k) {
      if (k === 'class') n.className = props[k];
      else if (k === 'text') n.textContent = props[k];
      else n.setAttribute(k, props[k]);
    });
    (kids || []).forEach(function (c) { if (c) n.appendChild(typeof c === 'string' ? document.createTextNode(c) : c); });
    return n;
  }
  function setStatus(kind, text) {
    statusEl.className = 'linkresult' + (kind ? ' ' + kind : '');
    statusEl.textContent = text || '';
  }
  function fmtTime(s) {
    s = Math.round(s || 0); if (!s) return '';
    var h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), r = s % 60;
    return (h ? h + ':' + String(m).padStart(2, '0') : m) + ':' + String(r).padStart(2, '0');
  }
  function fmtBytes(n) { return n >= 1048576 ? (n / 1048576).toFixed(1) + ' MB' : Math.max(1, Math.round(n / 1024)) + ' KB'; }
  function api(path, body) {
    var opts = body ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {};
    return fetch(API + path, opts).then(function (r) {
      return r.json().catch(function () { return {}; }).then(function (data) {
        if (!r.ok) { var e = new Error(data.error || 'Something went wrong. Try again.'); e.fromServer = true; throw e; }
        return data;
      });
    });
  }
  function networkMessage(e) {
    return e && e.fromServer ? e.message :
      'The downloader server is not reachable. If you run it yourself, make sure it is started (start-windows.bat) and that you opened the page at http://localhost:8787. Otherwise try again later, or use the VELO app.';
  }
  var ICONS = {
    video: '<path d="M4 6h11a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2z"/><path d="M17 10l5-3v10l-5-3"/>',
    audio: '<path d="M9 18V6l11-2v12"/><circle cx="6.5" cy="18" r="2.5"/><circle cx="17.5" cy="16" r="2.5"/>',
    image: '<rect x="3" y="4" width="18" height="16" rx="2"/><circle cx="9" cy="10" r="2"/><path d="M21 16l-5-5-9 9"/>'
  };
  function icon(type) {
    var s = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    s.setAttribute('width', '22'); s.setAttribute('height', '22'); s.setAttribute('viewBox', '0 0 24 24');
    s.setAttribute('fill', 'none'); s.setAttribute('stroke', 'currentColor'); s.setAttribute('stroke-width', '2');
    s.setAttribute('stroke-linecap', 'round'); s.setAttribute('stroke-linejoin', 'round'); s.setAttribute('aria-hidden', 'true');
    s.innerHTML = ICONS[type] || ICONS.video;
    return s;
  }
  var TYPE_NAME = { video: 'Video', audio: 'Audio', image: 'Picture' };

  /* ---------- looking a link up ---------- */
  function lookup(url) {
    if (busy) return;
    url = String(url || '').trim();
    result.hidden = true; result.textContent = '';
    if (!url) { setStatus('err', 'Paste a link first.'); input.focus(); return; }
    busy = true; goBtn.disabled = true; goBtn.textContent = 'Reading…';
    setStatus('ok', 'Reading the link… this can take a few seconds, up to a minute if the server was asleep.');
    api('/api/info', { url: url }).then(function (data) {
      currentUrl = url;
      setStatus('', '');
      render(data);
    }).catch(function (e) {
      setStatus('err', networkMessage(e));
    }).then(function () {
      busy = false; goBtn.disabled = false; goBtn.textContent = 'Get it';
    });
  }

  function render(data) {
    result.textContent = '';
    if (data.kind === 'media') renderMedia(data);
    else if (data.kind === 'scan') renderScan(data);
    else if (data.kind === 'list') renderList(data);
    result.hidden = false;
    result.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }

  function renderMedia(d) {
    var head = el('div', { class: 'found-head' });
    if (d.thumbnail) head.appendChild(el('img', { class: 'found-thumb', src: d.thumbnail, alt: '', referrerpolicy: 'no-referrer', loading: 'lazy' }));
    var meta = [d.uploader, fmtTime(d.duration)].filter(Boolean).join(' · ');
    head.appendChild(el('div', { class: 'found-meta' }, [
      el('h2', { class: 'h3', text: d.title }),
      meta ? el('p', { class: 'small', text: meta }) : null
    ]));
    result.appendChild(head);

    ['video', 'audio', 'image'].forEach(function (type) {
      var opts = d.options.filter(function (o) { return o.type === type; });
      if (!opts.length) return;
      var group = el('div', { class: 'optgroup' }, [el('h3', { class: 'optlabel', text: TYPE_NAME[type] })]);
      var row = el('div', { class: 'opts' });
      opts.forEach(function (o) {
        var b = el('button', { type: 'button', class: 'opt' }, [
          el('strong', { text: o.label }), el('span', { text: o.detail || '' })
        ]);
        b.addEventListener('click', function () { startJob(Object.assign({ title: d.title }, o.req), d.title + ' · ' + o.label, b); });
        row.appendChild(b);
      });
      group.appendChild(row); result.appendChild(group);
    });
    result.appendChild(el('div', { class: 'jobs', id: 'dl-jobs', 'aria-live': 'polite' }));
  }

  function renderScan(d) {
    result.appendChild(el('h2', { class: 'h3', text: d.title }));
    result.appendChild(el('p', { class: 'small', text: 'Found ' + d.items.length + (d.items.length === 1 ? ' file' : ' files') + ' on this page. Pick the ones you want.' }));
    var grid = el('ul', { class: 'found-grid' });
    d.items.forEach(function (it) {
      var name = '';
      try { name = decodeURIComponent(new URL(it.url).pathname.split('/').filter(Boolean).pop() || ''); } catch (e) { /* keep empty */ }
      var thumb = it.type === 'image'
        ? el('img', { src: it.url, alt: '', referrerpolicy: 'no-referrer', loading: 'lazy' })
        : el('div', { class: 'found-icon' }, [icon(it.type)]);
      var btn = el('button', { type: 'button', class: 'btn btn-primary btn-sm', text: 'Download' });
      btn.addEventListener('click', function () { startJob({ mode: 'direct', url: it.url }, (name || it.label), btn); });
      grid.appendChild(el('li', { class: 'found-item' }, [
        el('div', { class: 'found-pic' }, [thumb]),
        el('p', { class: 'found-name', text: name || it.label }),
        el('p', { class: 'small', text: TYPE_NAME[it.type] + ' · ' + it.label }),
        btn
      ]));
    });
    result.appendChild(grid);
    result.appendChild(el('div', { class: 'jobs', id: 'dl-jobs', 'aria-live': 'polite' }));
  }

  function renderList(d) {
    result.appendChild(el('h2', { class: 'h3', text: d.title }));
    result.appendChild(el('p', { class: 'small', text: 'This link is a playlist with ' + d.total + ' items. Choose one to save it. To download a whole playlist in one go, use the VELO app.' }));
    var list = el('ul', { class: 'entries' });
    d.entries.forEach(function (e) {
      var b = el('button', { type: 'button', class: 'entry' }, [
        e.thumbnail ? el('img', { src: e.thumbnail, alt: '', referrerpolicy: 'no-referrer', loading: 'lazy' }) : el('div', { class: 'found-icon' }, [icon('video')]),
        el('span', { class: 'entry-title', text: e.title }),
        el('span', { class: 'small', text: fmtTime(e.duration) })
      ]);
      b.addEventListener('click', function () { input.value = e.url; lookup(e.url); });
      list.appendChild(el('li', null, [b]));
    });
    result.appendChild(list);
  }

  /* ---------- saving a file ---------- */
  function startJob(req, label, trigger) {
    var jobs = document.getElementById('dl-jobs');
    var bar = el('span'); var track = el('div', { class: 'bar', role: 'progressbar', 'aria-valuemin': '0', 'aria-valuemax': '100', 'aria-valuenow': '0' }, [bar]);
    var phase = el('span', { class: 'small', text: 'Starting…' });
    var action = el('div', { class: 'job-action' });
    var row = el('div', { class: 'job' }, [el('p', { class: 'job-label', text: label }), track, el('div', { class: 'job-foot' }, [phase, action])]);
    jobs.insertBefore(row, jobs.firstChild);
    trigger.disabled = true;
    function end(failedText) {
      trigger.disabled = false;
      if (failedText) { row.classList.add('failed'); phase.textContent = failedText; }
    }
    api('/api/prepare', Object.assign({ url: currentUrl }, req)).then(function (j) { poll(j.id); }).catch(function (e) { end(networkMessage(e)); });

    function poll(id) {
      api('/api/job/' + id).then(function (s) {
        var pct = Math.round((s.progress || 0) * 100);
        bar.style.width = pct + '%'; track.setAttribute('aria-valuenow', String(pct));
        if (s.status === 'working' || s.status === 'queued') { phase.textContent = s.phase + (pct ? ' · ' + pct + '%' : '') + '…'; return setTimeout(function () { poll(id); }, 800); }
        if (s.status === 'error') return end(s.error || 'That did not work. Try again.');
        phase.textContent = 'Ready' + (s.size ? ' · ' + fmtBytes(s.size) : '');
        row.classList.add('ready');
        var a = el('a', { class: 'btn btn-primary btn-sm', href: API + '/api/file/' + id, download: s.name || '', text: 'Save file' });
        action.appendChild(a);
        trigger.disabled = false;
        a.click();                                         /* starts the browser's own download */
      }).catch(function (e) { end(networkMessage(e)); });
    }
  }

  /* ---------- wiring ---------- */
  form.addEventListener('submit', function (e) { e.preventDefault(); lookup(input.value); });

  if (navigator.clipboard && navigator.clipboard.readText && window.isSecureContext) {
    pasteBtn.hidden = false;
    pasteBtn.addEventListener('click', function () {
      navigator.clipboard.readText().then(function (t) { input.value = (t || '').trim(); if (input.value) lookup(input.value); input.focus(); },
        function () { input.focus(); setStatus('', 'Your browser did not allow pasting. Press Ctrl+V in the box instead.'); });
    });
  }

  /* Opened by double-clicking the file: there is no server, so say how to start one */
  if (window.location.protocol === 'file:' && !API) {
    goBtn.disabled = true; pasteBtn.disabled = true; input.disabled = true;
    setStatus('err', 'This page was opened as a file, so the downloader has no server to talk to. Start the server (double-click start-windows.bat in the website folder), then open http://localhost:8787/downloader.html in your browser.');
    return;
  }

  var q = '';
  try {
    var sp = new URLSearchParams(window.location.search);
    q = sp.get('url') || '';
    if (!q) { var m = (sp.get('text') || sp.get('title') || '').match(/https?:\/\/[^\s]+/); if (m) q = m[0]; }   /* phone "Share" sends the link as text */
  } catch (e) { /* old browser */ }
  if (q) { input.value = q; lookup(q); }
})();
