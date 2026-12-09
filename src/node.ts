// Run with Node.js 26+: node src/node.ts [port]
import { serve } from "@hono/node-server";
import { serveStatic } from "@hono/node-server/serve-static";
import { createApp, port } from "./app.ts";

const app = createApp(serveStatic);
serve({ fetch: app.fetch, hostname: "127.0.0.1", port: port() }, (info) => {
  console.log(`Pre-Ad Check MVP: http://localhost:${info.port}/`);
});
