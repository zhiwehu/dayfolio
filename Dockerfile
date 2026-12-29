FROM node:22.22.3-bookworm-slim AS build
WORKDIR /app
ENV NEXT_TELEMETRY_DISABLED=1
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY app ./app
COPY lib ./lib
COPY public ./public
COPY scripts ./scripts
COPY docs/openapi.yaml ./docs/openapi.yaml
COPY skills/dayfolio/SKILL.md ./skills/dayfolio/SKILL.md
COPY next.config.mjs tsconfig.json ./
RUN npm run build

FROM node:22.22.3-bookworm-slim
WORKDIR /app
ENV NODE_ENV=production \
    NEXT_TELEMETRY_DISABLED=1 \
    DAYFOLIO_CONTAINER=1 \
    DAYFOLIO_HOME=/data
RUN mkdir -p /data && chown node:node /data && chmod 700 /data
COPY --from=build --chown=node:node /app /app
USER node
EXPOSE 3000
CMD ["node", "scripts/local.mjs"]
