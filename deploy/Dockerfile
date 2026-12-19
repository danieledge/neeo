# The NEEO brain server (src/server.js) as a small container: Node on Alpine, sharp's prebuilt musl binary, the
# house fonts (OFL, deploy/fonts) for the cards. State, firmware and local data live in the /app/data volume.
FROM node:22-alpine
RUN apk add --no-cache fontconfig ttf-dejavu tzdata
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force
COPY deploy/fonts /usr/share/fonts/neeo
RUN fc-cache -f
COPY src ./src
COPY sim ./sim
COPY tools ./tools
ENV NODE_ENV=production TZ=Europe/London
CMD ["node", "src/server.js"]
