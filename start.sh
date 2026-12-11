#!/usr/bin/env bash
# Starts the VELO online downloader (needs node, yt-dlp and ffmpeg on the PATH).
cd "$(dirname "$0")"
for c in node yt-dlp ffmpeg; do command -v $c >/dev/null || { echo "Missing: $c"; exit 1; }; done
echo "Open http://localhost:8787/downloader.html"
exec node server/server.js
