# The NEEO brain server (src/server.js) as a small container: Node on Alpine, sharp's prebuilt musl binary, the
# house fonts (OFL, deploy/fonts) for the cards. State, firmware and local data live in the /app/data volume.
FROM node:22-alpine
# ffmpeg: v15's live camera picture (src/live.js) reads a camera's Low RTSPS stream from UniFi Protect
# iputils-ping with cap_net_raw: the Firmware screen pings the remote as the non-root user (busybox ping can't, and
# the NAS kernel's ping_group_range is "1 0")
RUN apk add --no-cache fontconfig ttf-dejavu tzdata iputils-ping libcap ffmpeg \
 && setcap cap_net_raw+ep "$(readlink -f "$(command -v ping)")" && apk del libcap
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force
COPY deploy/fonts /usr/share/fonts/neeo
RUN fc-cache -f
COPY src ./src
COPY sim ./sim
COPY admin ./admin
COPY assets ./assets
COPY tools ./tools
# the time zone comes from compose (NEEO_TZ, default UTC)
ENV NODE_ENV=production
# 21 Dec: libuv threads for sharp (every resize and encode takes one), file and DNS work: Node gives 4. About the
# cores + 2; to check on the NAS (nproc in the container) together with the card times in remote.log.
ENV UV_THREADPOOL_SIZE=6
CMD ["node", "src/server.js"]
