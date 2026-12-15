// Run mode and where the server listens.
// HOSTED=1 is the public mode (Cloud Run): the server never reads a Datawebot or OpenRouter key of its own.
// Visitors bring their own Datawebot key per request; without one they see the saved example checks.

type Env = Record<string, string | undefined>;

const on = (v: string | undefined) => /^(1|true|yes|on)$/i.test((v ?? "").trim());

/** Read on every call, so tests (and a changed env) take effect without a restart. */
export const hosted = (env: Env = process.env) => on(env.HOSTED);

/** Local default: 127.0.0.1:8766, or the port given as the first CLI argument.
 * When PORT is set (Cloud Run sets PORT=8080) or HOSTED=1, listen on all interfaces. HOST overrides the address. */
export function listenOn(argv: string[] = process.argv, env: Env = process.env): { hostname: string; port: number } {
  const port = Number(argv[2] || env.PORT || 8766);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error(`Bad port: ${argv[2] || env.PORT}`);
  const hostname = (env.HOST ?? "").trim() || (env.PORT || hosted(env) ? "0.0.0.0" : "127.0.0.1");
  return { hostname, port };
}
