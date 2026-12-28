#!/usr/bin/env node
/**
 * ClawDao custom server-runtime launcher.
 * Supports HOSTNAME env var for remote module access (default: 127.0.0.1).
 */
import { createServer } from "@proj-airi/server-runtime/server";
import process, { env, exit } from "node:process";

const port = env.PORT ? Number.parseInt(env.PORT) : 6121;
const hostname = env.HOSTNAME || "127.0.0.1";
const authToken = env.AUTH_TOKEN || undefined;

const server = createServer({
  port,
  hostname,
  auth: authToken ? { token: authToken } : undefined,
});

let stopping = false;
async function shutdown() {
  if (stopping) return;
  stopping = true;
  await server.stop();
  exit(0);
}

process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
server.start();
