# Amazon Ad Check, hosted mode (Google Cloud Run). No key is built in or read on the server:
# visitors bring their own Datawebot key, and without one they see the saved example checks.
FROM oven/bun:1.4.5-slim

WORKDIR /app
ENV NODE_ENV=production \
    HOSTED=1 \
    PORT=8080

# production packages only, exactly as locked
COPY package.json bun.lock ./
RUN bun install --frozen-lockfile --production --ignore-scripts

# the app, the page and the sample reads the example checks replay (owned by root, read-only to the app)
COPY src ./src
COPY public ./public
COPY data ./data

USER bun
EXPOSE 8080
CMD ["bun", "src/server.ts"]
