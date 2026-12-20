FROM node:22-bookworm-slim

WORKDIR /app

# Install workspace dependencies first for layer caching. The UI dependency is a local tarball.
COPY package.json package-lock.json ./
COPY server/package.json ./server/package.json
COPY web/package.json ./web/package.json
COPY vendor/enterprise-ui-react-0.1.0.tgz ./vendor/enterprise-ui-react-0.1.0.tgz
RUN npm ci

COPY . .
RUN npm run build

ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=4000 \
    VMCC_DATA_DIR=/data \
    HOME=/home/node

RUN mkdir -p /data && chown node:node /data
USER node

EXPOSE 4000
CMD ["npm", "run", "start", "-w", "server"]
