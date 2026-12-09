import { join } from "node:path";
import { fileURLToPath } from "node:url";

/** The repo folder: data/ and public/ live here. */
export const ROOT = fileURLToPath(new URL("..", import.meta.url));
export const RUNS = join(ROOT, "data", "runs-mvp");
