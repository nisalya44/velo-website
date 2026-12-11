# VELO website

A website for VELO, the Windows browser with a built-in download manager. The pages are plain static files
(open `index.html` to preview them). The **Paste a link** page also needs the small server in `server/` (see below).
It adjusts automatically to phones, tablets and desktops, and has a light and a dark theme.

## Pages

| File | Page |
| --- | --- |
| `index.html` | Home, with a tabbed tour of the app |
| `features.html` | Full feature list with screenshots |
| `how-it-works.html` | Five-step guide and good habits |
| `compare.html` | App vs website comparison (becomes cards on phones) |
| `downloader.html` | Paste a link and save a video, song or picture online |
| `download.html` | Download for Windows and Android, install steps and requirements |
| `faq.html` | Frequently asked questions |
| `changelog.html` | Release notes |
| `404.html` | Not-found page (uses absolute paths, so it works when the site is at the domain root) |

## Folders

- `css/style.css` holds all styles. The colours for both themes are the variables at the top.
- `js/main.js` handles the theme toggle, the mobile menu, the tabs, the screenshot viewer and the link checker.
- `js/downloader.js` runs the Paste a link page; `js/config.js` says where the server is.
- `server/` is the downloader server (Node, no npm packages).
- `assets/` holds the logo and favicons. `assets/img/` holds the app screenshots.

## Install as an app (PWA)

`downloader.html` is an installable web app. In Chrome or Edge, press **Install as an app** on the page (or the install icon in the address bar);
on Android use the browser menu > Add to Home screen. Once installed, Android's **Share** menu lists VELO, so sharing a link from YouTube or
a browser opens the page and reads the link at once. It needs the website to be served over https (GitHub Pages and Render both are).

## Android app

`download.html#android` links to the release page `https://github.com/nisalya44/VELO_Downloader/releases/tag/android-v0.1.0`.
If you want a direct APK button, check the exact file name under that release's Assets and use
`https://github.com/nisalya44/VELO_Downloader/releases/download/android-v0.1.0/<file>.apk`.

## Download link (Windows)

Every download button points to the v0.1.0 release of VELO_Downloader:

    https://github.com/nisalya44/VELO_Downloader/releases/download/v0.1.0/VELO-Setup-0.1.0.exe

The release page is `https://github.com/nisalya44/VELO_Downloader/releases/tag/v0.1.0`.

For a new release, search all `.html` files for `v0.1.0` and `0.1.0`, replace them, and add a new
entry at the top of `changelog.html`.

## Screenshots

| File | Shows |
| --- | --- |
| `velo-newtab.webp` | Home tab (hero image) |
| `velo-detect.webp` | Media detection on a video page |
| `velo-detect-panel.webp` | Quality and captions panel (cropped) |
| `velo-playlist.webp` | Audio detection on a playlist |
| `velo-audio-panel.webp` | Audio options panel (cropped, not used on a page yet) |
| `velo-downloads.webp` | Downloads page |
| `velo-schedule.webp` | Download from a link and schedule (cropped) |

To use a new screenshot, save it in `assets/img/` and update the `src`, `width`, `height` and `alt`
of the matching `<img>` tag. Visitors can tap or click any screenshot to enlarge it.

## Dark theme

The site follows the visitor's system theme the first time and remembers the choice made with the
sun/moon button in the header.

## Online downloader (Paste a link)

Visitors paste a link on `downloader.html` (or in the home page box) and the server reads it:

- a direct picture, video or audio file link is saved as it is
- a video or music page (YouTube, SoundCloud, Vimeo and many more) lists qualities, MP3 and M4A, via **yt-dlp** and **ffmpeg**
- an ordinary web page lists every picture, video and audio file found on it
- a playlist link lists its items; the visitor picks one

A static host cannot do this, so the server must run somewhere that allows long-running programs
(a small VPS, Render, Railway, Fly.io, a home PC). Vercel, Netlify and GitHub Pages are not suitable for the server.

Run it on your own PC (needs Node 20+, yt-dlp and ffmpeg on the PATH):

    Windows:  double-click start-windows.bat  (it tells you what to install if something is missing)
    Mac/Linux: ./start.sh
    Any:       node server/server.js

Then open http://localhost:8787/downloader.html. Do not open `downloader.html` by double-clicking it: without the server the page cannot work.

Or with Docker, which bundles everything:

    docker build -t velo-web . && docker run -p 8787:8787 velo-web

The server serves the website too, so one deployment is enough. If the website is hosted elsewhere, set
`window.VELO_API` in `js/config.js` to the server's address and set `ALLOWED_ORIGINS` on the server to the website's address.

Settings (environment variables): `PORT`, `MAX_FILE_MB` (1024), `MAX_DURATION_MIN` (180), `MAX_JOBS` (4 at once),
`MAX_JOBS_PER_IP` (2), `RATE_PER_MIN` (30), `JOB_TTL_MIN` (15), `ALLOWED_ORIGINS`, `TRUST_PROXY=1` behind a proxy,
`YTDLP_COOKIES` (optional cookies file path).

Safety built in: only http/https links, private and internal addresses are refused (also after redirects), size, length,
time and rate limits, temporary files deleted after a few minutes. Keep it in a container with no access to your internal network.

Things to know before going public:
- Sites such as YouTube often block data-centre servers ("sign in to confirm you are not a bot"). On a home or residential connection it works far more often.
- Downloading can break a site's terms of service, and copyright law applies to what visitors save. The page tells visitors to save only media they own or may download, and DRM, paywalls and logins are never bypassed. You run the server, so you carry the responsibility for how it is used.
- yt-dlp needs regular updates as sites change: `pip install -U yt-dlp` (rebuild the Docker image).

## Making Paste a link work for every visitor

Easiest: put the WHOLE site on Render (the server also serves the pages), so there is one address and nothing else to set up.

1. Push this folder to your GitHub repo.
2. On https://render.com sign in with GitHub, then New > Blueprint > pick the repo > Apply. Render reads `render.yaml`, builds the Docker image (yt-dlp, ffmpeg, Node) and gives you an address like `https://velo-downloader.onrender.com`.
3. Open `https://velo-downloader.onrender.com/downloader.html`. Leave `js/config.js` empty.

Free plan notes: it sleeps when idle (the first link takes up to a minute), has little memory, and allows one download per visitor at a time.
YouTube often blocks cloud servers like Render. If YouTube says "sign in to confirm you are not a bot", use the next option.

Alternative that works well for YouTube: share your own PC. Double-click `start-public-windows.bat`. It starts the server and a free Cloudflare tunnel and prints a public
`https://....trycloudflare.com` address. Anyone can use it while your PC is on and the window is open. The address changes each time.

If you keep the website on GitHub Pages instead, set `window.VELO_API` in `js/config.js` to the server address and set `ALLOWED_ORIGINS` on the server to your Pages address.

## Hosting

The pages alone work on any static host (GitHub Pages, Netlify, Cloudflare Pages). For the Paste a link page,
run the server as described above. The home page is `index.html`.
