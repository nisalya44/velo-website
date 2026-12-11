'use strict';
/*
  VELO online downloader: a small server with no npm dependencies.
  It serves the website AND the API the "Paste a link" page talks to.

    POST /api/info      { url }                      -> what can be saved from that link
    POST /api/prepare   { url, mode, ... }           -> starts a job, returns { id }
    GET  /api/job/:id                                -> { status, progress, phase, error }
    GET  /api/file/:id                               -> the finished file
    GET  /api/health

  Needs Node 20+, and yt-dlp + ffmpeg on the PATH for video sites. See ../README.md.
*/
const http = require('http');
const https = require('https');
const dns = require('dns');
const net = require('net');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { spawn } = require('child_process');
const { pipeline } = require('stream');

const env = process.env;
const CFG = {
  port: Number(env.PORT) || 8787,
  host: env.HOST || '0.0.0.0',
  siteDir: path.resolve(env.SITE_DIR || path.join(__dirname, '..')),
  origins: (env.ALLOWED_ORIGINS || '').split(',').map(s => s.trim()).filter(Boolean),
  maxFileBytes: (Number(env.MAX_FILE_MB) || 1024) * 1024 * 1024,
  maxDurationSec: (Number(env.MAX_DURATION_MIN) || 180) * 60,
  maxJobsPerIp: Number(env.MAX_JOBS_PER_IP) || 3,
  maxJobs: Number(env.MAX_JOBS) || 4,
  jobTtlMs: (Number(env.JOB_TTL_MIN) || 15) * 60e3,
  jobRunMs: (Number(env.JOB_TIMEOUT_MIN) || 20) * 60e3,
  ratePerMin: Number(env.RATE_PER_MIN) || 30,
  trustProxy: env.TRUST_PROXY === '1',
  allowPrivate: env.ALLOW_PRIVATE === '1',          /* testing only: lets the server fetch localhost */
  ytdlp: env.YTDLP_PATH || 'yt-dlp',
  cookies: env.YTDLP_COOKIES || '',
  tmp: env.TMP_DIR || path.join(os.tmpdir(), 'velo-dl'),
};
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36';

/* ---------------------------------------------------------------- helpers */
function userErr(message, status) { const e = new Error(message); e.isUser = true; e.status = status || 400; return e; }

function isPrivateIp(ip) {
  if (net.isIPv4(ip)) {
    const [a, b] = ip.split('.').map(Number);
    return a === 0 || a === 10 || a === 127 || a >= 224 ||
      (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) ||
      (a === 192 && b === 0) || (a === 198 && (b === 18 || b === 19));
  }
  const v = ip.toLowerCase();
  if (v === '::' || v === '::1') return true;
  let m = v.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
  if (m) return isPrivateIp(m[1]);
  m = v.match(/^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/);
  if (m) { const x = parseInt(m[1], 16), y = parseInt(m[2], 16); return isPrivateIp(`${x >> 8}.${x & 255}.${y >> 8}.${y & 255}`); }
  return /^(fc|fd|fe[89ab]|ff)/.test(v);
}

async function assertPublicHost(host) {
  if (CFG.allowPrivate) return;
  let addrs;
  if (net.isIP(host)) addrs = [{ address: host }];
  else {
    try { addrs = await dns.promises.lookup(host, { all: true }); }
    catch (e) { throw userErr('Could not find that site. Check the link and try again.'); }
  }
  if (!addrs.length || addrs.some(a => isPrivateIp(a.address))) throw userErr('That address is not allowed.');
}

/* Used for every connection this server opens: closes the gap between "checked" and "connected". */
function guardedLookup(hostname, opts, cb) {
  dns.lookup(hostname, { all: true }, (err, addrs) => {
    if (err) return cb(err);
    const ok = addrs.filter(a => CFG.allowPrivate || !isPrivateIp(a.address));
    if (!ok.length) return cb(new Error('blocked address'));
    if (opts && opts.all) return cb(null, ok);
    cb(null, ok[0].address, ok[0].family);
  });
}

async function checkUrl(raw) {
  if (typeof raw !== 'string' || !raw.trim() || raw.length > 2048) throw userErr('Paste a link first.');
  let s = raw.trim();
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(s)) s = 'https://' + s;
  let u;
  try { u = new URL(s); } catch (e) { throw userErr('That does not look like a web address.'); }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') throw userErr('Only http and https links work.');
  if (u.username || u.password) throw userErr('Links with a username or password are not supported.');
  const host = u.hostname.replace(/^\[|\]$/g, '');
  if (!CFG.allowPrivate && !net.isIP(host) && host.indexOf('.') < 1) throw userErr('That does not look like a web address.');
  await assertPublicHost(host);
  return u;
}

/* GET with manual redirects; every hop is checked. Caller consumes (or destroys) the response. */
function request(u, { headers = {}, timeout = 15000, redirects = 5 } = {}) {
  return new Promise((resolve, reject) => {
    const lib = u.protocol === 'https:' ? https : http;
    const req = lib.request(u, {
      method: 'GET', lookup: guardedLookup, timeout,
      headers: Object.assign({ 'user-agent': UA, accept: '*/*', 'accept-encoding': 'identity' }, headers),
    }, res => {
      if ([301, 302, 303, 307, 308].includes(res.statusCode) && res.headers.location) {
        res.resume();
        if (redirects <= 0) return reject(userErr('That link redirects too many times.'));
        let next;
        try { next = new URL(res.headers.location, u); } catch (e) { return reject(userErr('That link redirects somewhere invalid.')); }
        if (next.protocol !== 'http:' && next.protocol !== 'https:') return reject(userErr('That link redirects somewhere invalid.'));
        return assertPublicHost(next.hostname.replace(/^\[|\]$/g, ''))
          .then(() => resolve(request(next, { headers, timeout, redirects: redirects - 1 })), reject);
      }
      res.finalUrl = u;
      resolve(res);
    });
    req.on('timeout', () => req.destroy(userErr('The site took too long to answer.')));
    req.on('error', e => reject(e.isUser ? e : userErr('Could not reach that site.')));
    req.end();
  });
}

const EXT = {
  image: /\.(jpe?g|png|gif|webp|avif|bmp)(\?|#|$)/i,
  video: /\.(mp4|webm|mov|m4v|mkv|ogv)(\?|#|$)/i,
  audio: /\.(mp3|m4a|aac|ogg|oga|opus|wav|flac)(\?|#|$)/i,
};
function kindFromExt(p) { for (const k of Object.keys(EXT)) if (EXT[k].test(p)) return k; return null; }
function classify(contentType, urlPath) {
  const t = (contentType || '').split(';')[0].trim().toLowerCase();
  if (t.startsWith('image/') && t !== 'image/svg+xml') return 'image';
  if (t.startsWith('video/')) return 'video';
  if (t.startsWith('audio/')) return 'audio';
  if (t === 'application/octet-stream' || t === 'binary/octet-stream' || !t) return kindFromExt(urlPath);
  return null;
}
const MIME = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json', '.webmanifest': 'application/manifest+json', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif',
  '.webp': 'image/webp', '.avif': 'image/avif', '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.mp4': 'video/mp4',
  '.webm': 'video/webm', '.mkv': 'video/x-matroska', '.mov': 'video/quicktime', '.mp3': 'audio/mpeg', '.m4a': 'audio/mp4',
  '.ogg': 'audio/ogg', '.opus': 'audio/ogg', '.wav': 'audio/wav', '.flac': 'audio/flac', '.aac': 'audio/aac', '.txt': 'text/plain',
};
const TYPE_EXT = { 'image/jpeg': '.jpg', 'image/png': '.png', 'image/gif': '.gif', 'image/webp': '.webp', 'image/avif': '.avif', 'image/bmp': '.bmp',
  'video/mp4': '.mp4', 'video/webm': '.webm', 'video/quicktime': '.mov', 'video/x-matroska': '.mkv', 'audio/mpeg': '.mp3', 'audio/mp4': '.m4a',
  'audio/ogg': '.ogg', 'audio/wav': '.wav', 'audio/x-wav': '.wav', 'audio/flac': '.flac', 'audio/aac': '.aac' };

function cleanName(s, fallback) {
  s = String(s || '').normalize('NFC').replace(/[\u0000-\u001f\u007f<>:"/\\|?*]+/g, ' ').replace(/\s+/g, ' ').trim().replace(/^\.+/, '');
  return (s.slice(0, 120).trim()) || fallback;
}
function disposition(name) {
  const ascii = name.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_');
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(name).replace(/['()]/g, escape)}`;
}

/* ---------------------------------------------------------------- yt-dlp */
function runCapture(cmd, args, timeoutMs, maxOut) {
  return new Promise((resolve, reject) => {
    let child;
    try { child = spawn(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'] }); } catch (e) { return reject(e); }
    let out = '', err = '', over = false;
    const timer = setTimeout(() => child.kill('SIGKILL'), timeoutMs);
    child.stdout.on('data', d => { if (out.length < (maxOut || 8e6)) out += d; else over = true; });
    child.stderr.on('data', d => { if (err.length < 20000) err += d; });
    child.on('error', e => { clearTimeout(timer); reject(e); });
    child.on('close', code => { clearTimeout(timer); resolve({ code, out, err, over }); });
  });
}
function ytArgs(extra) {
  const a = ['--ignore-config', '--no-warnings', '--no-exec', '--socket-timeout', '20'];
  if (CFG.cookies) a.push('--cookies', CFG.cookies);
  if (env.YTDLP_JS_RUNTIME) a.push('--js-runtimes', env.YTDLP_JS_RUNTIME);
  return a.concat(extra);
}
const GENERIC_YT = 'Could not read that link. Check it, or try another one.';
function friendlyYtError(stderr) {
  const m = String(stderr).toLowerCase();
  if (m.includes('unsupported url')) return null;
  if (m.includes('drm')) return 'That video is protected by DRM, so it cannot be saved.';
  if (/sign in|log in|login|private video|members[- ]only|premium|confirm your age|age-restricted|not a bot|cookies/.test(m)) return 'That link needs a login or is private, so it cannot be saved here.';
  if (/not available in your country|geo|blocked it in your country/.test(m)) return 'That video is not available in this server\u2019s region.';
  if (/429|too many requests|rate.?limit/.test(m)) return 'The site is limiting requests right now. Try again in a few minutes.';
  if (/unavailable|removed|does not exist|404|not found/.test(m)) return 'That video is not available any more.';
  return GENERIC_YT;
}

async function ytdlpInfo(url) {
  let r;
  try { r = await runCapture(CFG.ytdlp, ytArgs(['--no-playlist', '--flat-playlist', '-J', '--skip-download', '--', url]), 60000, 30e6); }
  catch (e) { return null; }                       /* yt-dlp not installed: fall back to scanning the page */
  if (r.code !== 0 || r.over) {
    const msg = friendlyYtError(r.err);
    if (msg === null) return null;                 /* "Unsupported URL": let the page scan try */
    throw userErr(msg);
  }
  let info; try { info = JSON.parse(r.out); } catch (e) { return null; }

  if (info._type === 'playlist') {
    const entries = (info.entries || []).filter(Boolean).slice(0, 100).map(e => ({
      title: e.title || e.id || 'Untitled', url: e.url || e.webpage_url || '',
      thumbnail: (e.thumbnails && e.thumbnails.length ? e.thumbnails[e.thumbnails.length - 1].url : e.thumbnail) || '',
      duration: e.duration || 0,
    })).filter(e => /^https?:\/\//.test(e.url));
    if (!entries.length) return null;
    return { kind: 'list', title: info.title || 'Playlist', total: (info.entries || []).length, entries };
  }
  if (info.is_live) throw userErr('That is a live stream. Wait until it has ended, then paste the link again.');
  if (info.duration && info.duration > CFG.maxDurationSec) throw userErr(`That video is longer than ${Math.round(CFG.maxDurationSec / 60)} minutes. Use the VELO app for very long files.`);

  const fmts = info.formats || [];
  const hasV = f => f.vcodec && f.vcodec !== 'none';
  const hasA = f => f.acodec && f.acodec !== 'none';
  const audioOnly = fmts.length > 0 && fmts.every(f => !hasV(f));
  const heights = [...new Set(fmts.filter(f => hasV(f) && f.height).map(f => f.height))].sort((a, b) => b - a);
  const anyAudio = audioOnly || fmts.some(hasA) || fmts.length === 0;
  const options = [];
  if (!audioOnly) {
    if (heights.length) heights.slice(0, 8).forEach(h => options.push({ type: 'video', label: `${h}p`, detail: 'MP4 video', req: { mode: 'video', height: h } }));
    else options.push({ type: 'video', label: 'Best quality', detail: 'MP4 video', req: { mode: 'video', height: 0 } });
  }
  if (anyAudio) {
    options.push({ type: 'audio', label: 'MP3', detail: 'Audio only', req: { mode: 'audio', audioFormat: 'mp3' } });
    options.push({ type: 'audio', label: 'M4A', detail: 'Audio only, original quality', req: { mode: 'audio', audioFormat: 'm4a' } });
  }
  if (info.thumbnail && /^https?:\/\//.test(info.thumbnail)) options.push({ type: 'image', label: 'Cover picture', detail: 'Thumbnail image', req: { mode: 'direct', url: info.thumbnail } });
  if (!options.length) return null;
  return {
    kind: 'media', source: 'yt-dlp', title: String(info.title || 'Untitled').replace(/ \(\d+\)$/, ''), thumbnail: info.thumbnail || '',
    duration: info.duration || 0, uploader: info.uploader || info.channel || '', site: info.extractor_key || '', options,
  };
}

/* ---------------------------------------------------------------- page scan (pictures, video, audio tags) */
function attr(tag, name) {
  const m = tag.match(new RegExp('(?:^|\\s)' + name + '\\s*=\\s*(?:"([^"]*)"|\'([^\']*)\'|([^\\s>]+))', 'i'));
  return m ? (m[1] !== undefined ? m[1] : m[2] !== undefined ? m[2] : m[3]) : '';
}
function scanHtml(html, base) {
  const found = new Map();
  const add = (raw, type, label) => {
    if (!raw || found.size >= 80) return;
    raw = raw.trim().replace(/&amp;/g, '&');
    if (/^(data|blob|javascript):/i.test(raw)) return;
    let abs; try { abs = new URL(raw, base); } catch (e) { return; }
    if (abs.protocol !== 'http:' && abs.protocol !== 'https:') return;
    if (/\.(svg|ico)(\?|#|$)/i.test(abs.pathname)) return;
    if (!found.has(abs.href)) found.set(abs.href, { url: abs.href, type, label });
  };
  for (const m of html.matchAll(/<meta\b[^>]*>/gi)) {
    const prop = (attr(m[0], 'property') || attr(m[0], 'name')).toLowerCase(), c = attr(m[0], 'content');
    if (/^(og:image(:url|:secure_url)?|twitter:image(:src)?)$/.test(prop)) add(c, 'image', 'Main picture of the page');
    else if (/^og:video(:url|:secure_url)?$/.test(prop)) add(c, 'video', 'Main video of the page');
    else if (prop === 'og:audio' || prop === 'og:audio:url') add(c, 'audio', 'Main audio of the page');
  }
  for (const m of html.matchAll(/<(video|audio|source)\b[^>]*>/gi)) {
    const src = attr(m[0], 'src'); if (!src) continue;
    const t = (attr(m[0], 'type') || '').toLowerCase();
    const type = t.startsWith('audio') ? 'audio' : t.startsWith('video') ? 'video' : kindFromExt(src) || (m[1].toLowerCase() === 'audio' ? 'audio' : 'video');
    if (type === 'image') continue;
    add(src, type, type === 'audio' ? 'Audio on the page' : 'Video on the page');
  }
  for (const m of html.matchAll(/<img\b[^>]*>/gi)) {
    const w = parseInt(attr(m[0], 'width'), 10), h = parseInt(attr(m[0], 'height'), 10);
    if ((w && w < 64) || (h && h < 64)) continue;                      /* icons and tracking pixels */
    let src = attr(m[0], 'data-src') || attr(m[0], 'data-original') || attr(m[0], 'src');
    const set = attr(m[0], 'srcset') || attr(m[0], 'data-srcset');
    if (set) { const last = set.split(',').map(s => s.trim().split(/\s+/)[0]).filter(Boolean).pop(); if (last) src = last; }
    if (/pixel|spacer|sprite|blank\.|1x1/i.test(src || '')) continue;
    add(src, 'image', 'Picture on the page');
  }
  for (const m of html.matchAll(/<a\b[^>]*>/gi)) {
    const href = attr(m[0], 'href'); const k = href && kindFromExt(href.split('#')[0]);
    if (k) add(href, k, k === 'image' ? 'Linked picture' : k === 'audio' ? 'Linked audio' : 'Linked video');
  }
  return [...found.values()].slice(0, 60);
}
function pageTitle(html) {
  const m = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  return m ? m[1].replace(/\s+/g, ' ').replace(/&amp;/g, '&').trim().slice(0, 140) : '';
}

/* ---------------------------------------------------------------- info */
async function getInfo(rawUrl) {
  const u = await checkUrl(rawUrl);
  const res = await request(u, { headers: { range: 'bytes=0-0' } });
  const ctype = (res.headers['content-type'] || '').toLowerCase();
  const status = res.statusCode;
  const direct = classify(ctype, res.finalUrl.pathname);

  if (direct && status < 400) {
    res.destroy();
    const name = decodeURIComponent(path.basename(res.finalUrl.pathname) || '') || 'file';
    const total = Number((res.headers['content-range'] || '').split('/')[1]) || Number(res.headers['content-length']) || 0;
    return { kind: 'media', source: 'direct', title: name, thumbnail: direct === 'image' ? res.finalUrl.href : '', duration: 0, uploader: res.finalUrl.hostname.replace(/^www\./, ''), site: '',
      options: [{ type: direct, label: 'Original file', detail: total ? fmtBytes(total) : direct, req: { mode: 'direct', url: res.finalUrl.href } }] };
  }
  const isHtml = ctype.includes('html') || ctype.includes('xml');
  /* Read the page now (before the long yt-dlp call) so a scan is ready if yt-dlp has nothing */
  let html = '';
  if (isHtml && status < 400) {
    html = await new Promise(resolve => {
      let size = 0; const chunks = [];
      res.on('data', d => { size += d.length; if (size <= 2e6) chunks.push(d); else res.destroy(); });
      res.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
      res.on('close', () => resolve(Buffer.concat(chunks).toString('utf8')));
      res.on('error', () => resolve(''));
    });
  } else res.destroy();

  const yt = await ytdlpInfo(u.href);
  /* Real video sites (YouTube, SoundCloud...) are handled by yt-dlp. For an ordinary web page it only
     finds embedded players, so the page scan (pictures too) is the better answer when it finds something. */
  const ordinaryPage = yt && yt.kind === 'media' && /^(Generic|HTML5MediaEmbed)$/.test(yt.site);
  if (yt && !ordinaryPage) return yt;

  if (!yt && status >= 400 && !isHtml) throw userErr(status === 404 ? 'That page was not found.' : 'That site did not let us open the link.');
  /* A range request can return only part of a page, so fetch it fully for scanning */
  if (isHtml && !html) html = await fetchText(u);
  const items = html ? scanHtml(html, res.finalUrl) : [];
  if (!items.length && yt) return yt;
  if (!items.length) throw userErr('No videos, audio or pictures found on that page. If the media only appears while it plays, open the page in the VELO app, press play, then scan.');
  return { kind: 'scan', title: pageTitle(html) || res.finalUrl.hostname, items };
}
async function fetchText(u) {
  const r = await request(u);
  if (r.statusCode >= 400) { r.destroy(); throw userErr('That site did not let us open the link.'); }
  return new Promise(resolve => {
    let size = 0; const chunks = [];
    r.on('data', d => { size += d.length; if (size <= 2e6) chunks.push(d); else r.destroy(); });
    r.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    r.on('close', () => resolve(Buffer.concat(chunks).toString('utf8')));
    r.on('error', () => resolve(''));
  });
}
function fmtBytes(n) { return n >= 1048576 ? (n / 1048576).toFixed(1) + ' MB' : Math.max(1, Math.round(n / 1024)) + ' KB'; }

/* ---------------------------------------------------------------- jobs */
const jobs = new Map();
const activeCount = ip => [...jobs.values()].filter(j => j.status === 'working' && (!ip || j.ip === ip)).length;
const queuedCount = ip => [...jobs.values()].filter(j => j.status === 'queued' && j.ip === ip).length;

function startJob(ip, body) {
  if (queuedCount(ip) >= 12) throw userErr('Too many downloads waiting. Let some finish first.', 429);
  const id = crypto.randomBytes(16).toString('hex');
  const dir = path.join(CFG.tmp, id);
  fs.mkdirSync(dir, { recursive: true });
  const job = { id, ip, dir, body, status: 'queued', progress: 0, phase: 'Waiting in line', created: Date.now(), file: null, name: null, error: null, kill: null };
  jobs.set(id, job);
  pump();
  return job;
}
/* Starts waiting jobs whenever there is room, so extra clicks wait their turn instead of failing. */
function pump() {
  for (const job of jobs.values()) {
    if (job.status !== 'queued') continue;
    if (activeCount() >= CFG.maxJobs) return;
    if (activeCount(job.ip) >= CFG.maxJobsPerIp) continue;
    runJob(job);
  }
}
function runJob(job) {
  job.status = 'working'; job.phase = 'Starting';
  const timer = setTimeout(() => { if (job.status === 'working') { job.kill && job.kill(); fail(job, 'That took too long, so it was stopped. Try a lower quality.'); } }, CFG.jobRunMs);
  const body = job.body;
  const attempt = () => (body.mode === 'direct' ? runDirect(job, body) : runYtdlp(job, body));
  attempt().catch(e => {
    if (e.retryable && job.status === 'working') { job.progress = 0; job.phase = 'Retrying'; return new Promise(r => setTimeout(r, 2000)).then(attempt); }
    throw e;
  }).then(() => {}, e => { fail(job, e.isUser ? e.message : 'Something went wrong while saving that file.'); if (!e.isUser) console.error('job error', e); })
    .then(() => { clearTimeout(timer); pump(); });
}
function fail(job, msg) { if (job.status === 'working') { job.status = 'error'; job.error = msg; } }
function finish(job, file, name) { job.status = 'done'; job.progress = 1; job.phase = 'Ready'; job.file = file; job.name = name; job.size = fs.statSync(file).size; job.finished = Date.now(); }

async function runDirect(job, body) {
  const u = await checkUrl(body.url);
  job.phase = 'Downloading';
  const res = await request(u);
  job.kill = () => res.destroy();
  if (res.statusCode >= 400) { res.destroy(); throw userErr('That site did not let us download the file.'); }
  const kind = classify(res.headers['content-type'], res.finalUrl.pathname);
  if (!kind) { res.destroy(); throw userErr('That link is not a picture, video or audio file.'); }
  const len = Number(res.headers['content-length']) || 0;
  if (len > CFG.maxFileBytes) { res.destroy(); throw userErr(`That file is bigger than ${Math.round(CFG.maxFileBytes / 1048576)} MB.`); }
  const type = (res.headers['content-type'] || '').split(';')[0].trim().toLowerCase();
  let base = decodeURIComponent(path.basename(res.finalUrl.pathname) || '');
  const cd = (res.headers['content-disposition'] || '').match(/filename\*?=(?:UTF-8'')?"?([^";]+)"?/i);
  if (cd) { try { base = decodeURIComponent(cd[1]); } catch (e) { base = cd[1]; } }
  base = cleanName(base, 'file');
  let ext = path.extname(base).toLowerCase();
  if (!ext || !MIME[ext]) { base = base.replace(/\.[^.]*$/, '') + (TYPE_EXT[type] || ''); ext = path.extname(base); }
  const file = path.join(job.dir, 'download' + (ext || '.bin'));
  let got = 0;
  res.on('data', d => {
    got += d.length;
    if (len) job.progress = Math.min(0.99, got / len);
    if (got > CFG.maxFileBytes) res.destroy(userErr('That file is too big.'));
  });
  await new Promise((resolve, reject) => pipeline(res, fs.createWriteStream(file), e => (e ? reject(e.isUser ? e : userErr('The download was interrupted.')) : resolve())));
  finish(job, file, base);
}

async function runYtdlp(job, body) {
  const u = await checkUrl(body.url);
  const out = path.join(job.dir, 'download.%(ext)s');
  let args;
  const mb = Math.floor(CFG.maxFileBytes / 1048576);
  if (body.mode === 'audio') {
    const fmt = body.audioFormat === 'm4a' ? 'm4a' : 'mp3';
    args = ['-f', 'ba/b', '-x', '--audio-format', fmt, '--audio-quality', '0'];
  } else {
    const h = Number(body.height) || 0;
    if (h && (!Number.isInteger(h) || h < 100 || h > 4320)) throw userErr('Unknown quality.');
    const sel = h ? `bv*[height<=${h}]+ba/b[height<=${h}]/b` : 'bv*+ba/b';
    args = ['-f', sel, '-S', 'ext:mp4:m4a', '--merge-output-format', 'mp4'];
  }
  args = ytArgs(args.concat(['--no-playlist', '--max-filesize', mb + 'M', '--newline', '--no-part', '--embed-metadata',
    '--progress-template', 'download:P %(progress._percent_str)s', '-o', out, '--', u.href]));
  job.phase = 'Downloading';
  await new Promise((resolve, reject) => {
    const child = spawn(CFG.ytdlp, args, { stdio: ['ignore', 'pipe', 'pipe'], cwd: job.dir });
    job.kill = () => child.kill('SIGKILL');
    let err = '', buf = '';
    child.stdout.on('data', d => {
      buf += d; let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i); buf = buf.slice(i + 1);
        const p = line.match(/^download:P\s+([\d.]+)%/);
        if (p) job.progress = Math.min(0.97, Number(p[1]) / 100);
        else if (/^\[(Merger|ExtractAudio|VideoRemuxer|FFmpeg)/.test(line)) { job.phase = 'Converting'; job.progress = 0.98; }
      }
    });
    child.stderr.on('data', d => { if (err.length < 20000) err += d; });
    child.on('error', () => reject(userErr('The downloader is not installed on this server.', 503)));
    child.on('close', code => {
      if (code === 0) return resolve();
      if (/larger than max-filesize|max.filesize/i.test(err)) return reject(userErr(`That file is bigger than ${mb} MB.`));
      console.error('yt-dlp failed:', err.trim().split('\n').slice(-3).join(' | '));
      const known = friendlyYtError(err);
      const e = userErr(known || 'Could not save that link.');
      e.retryable = known === GENERIC_YT;           /* an unexplained failure is often a hiccup, so try once more */
      reject(e);
    });
  });
  const files = fs.readdirSync(job.dir).filter(f => f.startsWith('download.') && !/\.(part|ytdl|temp)$/.test(f));
  if (!files.length) throw userErr('Nothing was saved. Try another quality.');
  files.sort((a, b) => fs.statSync(path.join(job.dir, b)).size - fs.statSync(path.join(job.dir, a)).size);
  const file = path.join(job.dir, files[0]);
  finish(job, file, cleanName(body.title, 'video') + path.extname(file));
}

function sweep() {
  const now = Date.now();
  for (const [id, j] of jobs) {
    const age = now - (j.finished || j.created);
    if ((j.status === 'done' || j.status === 'error') && age > CFG.jobTtlMs) { fs.rm(j.dir, { recursive: true, force: true }, () => {}); jobs.delete(id); }
  }
}

/* ---------------------------------------------------------------- HTTP */
const buckets = new Map();
function rateLimited(ip) {
  const now = Date.now(); let b = buckets.get(ip);
  if (!b || b.reset < now) { b = { n: 0, reset: now + 60000 }; buckets.set(ip, b); }
  return ++b.n > CFG.ratePerMin;
}
setInterval(() => { const n = Date.now(); for (const [k, b] of buckets) if (b.reset < n) buckets.delete(k); sweep(); }, 60000).unref();

function clientIp(req) {
  if (CFG.trustProxy) { const x = (req.headers['x-forwarded-for'] || '').split(',')[0].trim(); if (x) return x; }
  return req.socket.remoteAddress || 'unknown';
}
function send(res, code, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(code, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'content-length': Buffer.byteLength(body) });
  res.end(body);
}
function readJson(req) {
  return new Promise((resolve, reject) => {
    let s = '';
    req.on('data', d => { s += d; if (s.length > 20000) { req.destroy(); reject(userErr('Request too large.', 413)); } });
    req.on('end', () => { try { resolve(JSON.parse(s || '{}')); } catch (e) { reject(userErr('Bad request.')); } });
    req.on('error', () => reject(userErr('Bad request.')));
  });
}

async function api(req, res, pathname) {
  const origin = req.headers.origin;
  if (origin && (CFG.origins.includes('*') || CFG.origins.includes(origin))) {
    res.setHeader('access-control-allow-origin', origin);
    res.setHeader('vary', 'Origin');
    res.setHeader('access-control-allow-headers', 'content-type');
    res.setHeader('access-control-allow-methods', 'GET,POST,OPTIONS');
  }
  if (req.method === 'OPTIONS') { res.writeHead(204); return res.end(); }
  const ip = clientIp(req);
  try {
    if (pathname === '/api/health') {
      const v = await runCapture(CFG.ytdlp, ['--version'], 5000).then(r => r.out.trim(), () => null);
      const f = await runCapture('ffmpeg', ['-version'], 5000).then(r => r.code === 0, () => false);
      return send(res, 200, { ok: true, ytdlp: v, ffmpeg: f });
    }
    if (req.method === 'POST' && (pathname === '/api/info' || pathname === '/api/prepare')) {
      if (rateLimited(ip)) throw userErr('Too many requests. Wait a minute and try again.', 429);
      const body = await readJson(req);
      if (pathname === '/api/info') return send(res, 200, await getInfo(body.url));
      if (!['video', 'audio', 'direct'].includes(body.mode)) throw userErr('Unknown request.');
      const job = startJob(ip, body);
      return send(res, 202, { id: job.id });
    }
    let m = pathname.match(/^\/api\/job\/([0-9a-f]{32})$/);
    if (req.method === 'GET' && m) {
      const j = jobs.get(m[1]); if (!j) throw userErr('That download has expired. Start it again.', 404);
      return send(res, 200, { status: j.status, progress: j.progress, phase: j.phase, error: j.error, name: j.name, size: j.size || 0 });
    }
    m = pathname.match(/^\/api\/file\/([0-9a-f]{32})$/);
    if (req.method === 'GET' && m) {
      const j = jobs.get(m[1]);
      if (!j || j.status !== 'done') throw userErr('That file is not ready or has expired. Start it again.', 404);
      const ext = path.extname(j.file).toLowerCase();
      res.writeHead(200, { 'content-type': MIME[ext] || 'application/octet-stream', 'content-length': j.size, 'content-disposition': disposition(j.name), 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' });
      return fs.createReadStream(j.file).on('error', () => res.destroy()).pipe(res);
    }
    throw userErr('Not found.', 404);
  } catch (e) {
    if (e.isUser) return send(res, e.status, { error: e.message });
    console.error(e); send(res, 500, { error: 'Something went wrong on the server.' });
  }
}

const HIDDEN = new Set(['server', 'dockerfile', 'readme.md', 'node_modules']);
function serveStatic(req, res, pathname) {
  let rel;
  try { rel = decodeURIComponent(pathname); } catch (e) { res.writeHead(400); return res.end(); }
  if (rel.endsWith('/')) rel += 'index.html';
  const full = path.join(CFG.siteDir, rel);
  const parts = path.relative(CFG.siteDir, full).split(path.sep);
  const blocked = parts[0] === '..' || path.isAbsolute(parts[0]) || parts.some(p => p.startsWith('.')) || HIDDEN.has(parts[0].toLowerCase());
  const notFound = () => fs.readFile(path.join(CFG.siteDir, '404.html'), (e, data) => {
    res.writeHead(404, { 'content-type': 'text/html; charset=utf-8' }); res.end(e ? 'Not found' : data);
  });
  if (blocked || req.method !== 'GET' && req.method !== 'HEAD') return notFound();
  fs.stat(full, (err, st) => {
    if (err || !st.isFile()) return notFound();
    const ext = path.extname(full).toLowerCase();
    const cache = /\.(png|webp|ico|jpg|svg)$/.test(ext) ? 'public, max-age=86400' : 'no-cache';
    res.writeHead(200, { 'content-type': MIME[ext] || 'application/octet-stream', 'content-length': st.size, 'cache-control': cache });
    if (req.method === 'HEAD') return res.end();
    fs.createReadStream(full).pipe(res);
  });
}

const server = http.createServer((req, res) => {
  res.setHeader('x-content-type-options', 'nosniff');
  res.setHeader('x-frame-options', 'SAMEORIGIN');
  res.setHeader('referrer-policy', 'strict-origin-when-cross-origin');
  let pathname;
  try { pathname = new URL(req.url, 'http://x').pathname; } catch (e) { res.writeHead(400); return res.end(); }
  if (pathname.startsWith('/api/')) return api(req, res, pathname);
  serveStatic(req, res, pathname);
});
server.requestTimeout = 0;           /* downloads of big files can take a while */
server.headersTimeout = 20000;

fs.rmSync(CFG.tmp, { recursive: true, force: true });
fs.mkdirSync(CFG.tmp, { recursive: true });
server.listen(CFG.port, CFG.host, () => console.log(`VELO online downloader on http://localhost:${CFG.port}  (site: ${CFG.siteDir})`));
process.on('SIGTERM', () => { fs.rmSync(CFG.tmp, { recursive: true, force: true }); process.exit(0); });
