// Run with Bun: bun src/server.ts [port]
// Locally it listens on 127.0.0.1:8766. With PORT set (Cloud Run sets PORT=8080) or HOSTED=1 it listens on 0.0.0.0.
import { serveStatic } from "@hono/bun";
import { LIMITS, createApp } from "./app.ts";
import { hosted, listenOn } from "./config.ts";

const app = createApp(serveStatic);
const { hostname, port } = listenOn();
const server = Bun.serve({
  hostname,
  port,
  fetch: app.fetch,
  idleTimeout: 255,   // seconds; "Suggest keywords" waits for a Datawebot product read
  maxRequestBodySize: 64 * 1024 + LIMITS.bodyBytes,
});
console.log(`Amazon Ad Check MVP${hosted() ? " (hosted: visitors bring their own key)" : ""}: http://${hostname === "0.0.0.0" ? "localhost" : hostname}:${server.port}/`);
