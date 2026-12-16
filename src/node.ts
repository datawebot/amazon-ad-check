// Run with Node.js 26+: node src/node.ts [port]
// Locally it listens on 127.0.0.1:8766. With PORT set or HOSTED=1 it listens on 0.0.0.0.
import { serve } from "@hono/node-server";
import { serveStatic } from "@hono/node-server/serve-static";
import { createApp } from "./app.ts";
import { hosted, listenOn } from "./config.ts";

const app = createApp(serveStatic);
const { hostname, port } = listenOn();
serve({ fetch: app.fetch, hostname, port }, (info) => {
  console.log(`Amazon Ad Check MVP${hosted() ? " (hosted: visitors bring their own key)" : ""}: http://${hostname === "0.0.0.0" ? "localhost" : hostname}:${info.port}/`);
});
