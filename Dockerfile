# Serves the VELO website and the paste-a-link downloader together.
FROM node:22-slim
RUN apt-get update && apt-get install -y --no-install-recommends ffmpeg python3 python3-pip ca-certificates \
 && pip3 install --break-system-packages --no-cache-dir yt-dlp \
 && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY . /app
ENV PORT=8787 TRUST_PROXY=1 YTDLP_JS_RUNTIME=node
EXPOSE 8787
USER node
CMD ["node", "server/server.js"]
