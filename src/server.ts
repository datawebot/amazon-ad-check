// Run with Bun: bun src/server.ts [port]
import { serveStatic } from "@hono/bun";
import { createApp, port } from "./app.ts";

const app = createApp(serveStatic);
const server = Bun.serve({
  hostname: "127.0.0.1",
  port: port(),
  fetch: app.fetch,
  idleTimeout: 255,   // seconds; "Suggest keywords" waits for a Datawebot product read
});
console.log(`Pre-Ad Check MVP: http://localhost:${server.port}/`);
