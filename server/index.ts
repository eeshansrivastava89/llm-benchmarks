import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { serve } from "@hono/node-server";

import { createApp } from "./app.ts";

// Load optional ignored project-local .env without adding a dotenv dependency.
function loadDotEnv(rootDir: string): void {
  try {
    const raw = readFileSync(join(rootDir, ".env"), "utf8");
    for (const line of raw.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith("#")) continue;
      const eq = trimmed.indexOf("=");
      if (eq <= 0) continue;
      const key = trimmed.slice(0, eq).trim();
      let value = trimmed.slice(eq + 1).trim();
      if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
        value = value.slice(1, -1);
      }
      if (key && process.env[key] === undefined) {
        process.env[key] = value;
      }
    }
  } catch {
    // .env is optional
  }
}

const rootDir = resolve(process.cwd());
loadDotEnv(rootDir);

const port = Number(process.env.BENCH_PORT ?? 4321);
const host = process.env.BENCH_HOST ?? "127.0.0.1";
const { app, liveManager, queue } = createApp({ rootDir });

const server = serve(
  {
    fetch: app.fetch,
    hostname: host,
    port,
  },
  (info) => {
    console.log(`Visual Bench server listening at http://${host}:${info.port}`);
  },
);

const shutdown = async () => {
  queue.shutdown();
  await liveManager.dispose().catch(() => {});
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 3000).unref();
};

process.on("SIGINT", () => void shutdown());
process.on("SIGTERM", () => void shutdown());
