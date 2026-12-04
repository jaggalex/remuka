# syntax=docker/dockerfile:1
FROM node:22-bookworm-slim AS build
ARG REMO_VERSION=0.0.0
ARG REMO_BUILD=0
ARG REMO_COMMIT=unknown
ENV REMO_VERSION=$REMO_VERSION REMO_BUILD=$REMO_BUILD REMO_COMMIT=$REMO_COMMIT
WORKDIR /src
RUN npm install --global pnpm@11.2.2
COPY . .
RUN pnpm install --frozen-lockfile
RUN pnpm build && pnpm guide:build
RUN pnpm --filter @remo/sync deploy --prod --legacy /runtime

FROM node:22-bookworm-slim AS sync
ENV NODE_ENV=production PORT=1234 REMO_DATA_DIR=/var/lib/remo
# Keep the repository-relative imports shared by the service and operator scripts.
WORKDIR /app/apps/sync
COPY --from=build --chown=node:node /runtime/ ./
COPY --from=build --chown=node:node /src/apps/sync/dist/room-cover.mjs ./dist/room-cover.mjs
COPY --from=build --chown=node:node /src/packages/ui/src/fonts /app/packages/ui/src/fonts
COPY --from=build --chown=node:node /src/scripts /app/scripts
COPY --from=build --chown=node:node /src/skills/remuka-mcp/SKILL.md /app/skills/remuka-mcp/SKILL.md
RUN ln -s /app/apps/sync/node_modules /app/node_modules
# The registry and texts of the installation's legal documents (ADR-256). The service
# reads `content/legal/` at start; shipping it with the image keeps the hash a person
# accepts and the hash the server checks the same bytes.
COPY --from=build --chown=node:node /src/content/legal ./content/legal
COPY --from=build --chown=node:node /src/content/hints ./content/hints
RUN mkdir -p /var/lib/remo && chown node:node /var/lib/remo
USER node
EXPOSE 1234
CMD ["node", "server.mjs"]

FROM nginx:1.28-alpine AS web
COPY deploy/nginx.container.conf /etc/nginx/conf.d/default.conf
COPY deploy/nginx-security-headers.conf /etc/nginx/snippets/remo-security-headers.conf
COPY deploy/nginx-security-headers-docs.conf /etc/nginx/snippets/remo-security-headers-docs.conf
COPY --from=build /src/apps/web/dist /srv/app
COPY --from=build /src/docs-site /srv/docs
RUN chmod -R a+rX /srv/app /srv/docs
EXPOSE 8080 8081
