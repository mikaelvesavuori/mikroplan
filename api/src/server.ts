import { resolve } from "node:path";
import { MikroPlanAuth } from "./auth/MikroPlanAuth.js";
import { getConfig, validateConfig } from "./config.js";
import { MikroPlanDatabase } from "./database/MikroPlanDatabase.js";
import { AppServer } from "./http/AppServer.js";

const config = getConfig();
const validation = validateConfig(config);

if (!validation.success) {
  console.error("Found configuration validation errors:");

  for (const error of validation.errors) {
    console.error(`- ${error}`);
  }

  process.exit(1);
}

const staticRoot = resolve(
  getArgumentValue("--static-root") ?? process.env.MIKROPLAN_STATIC_ROOT ?? "dist/app",
);
const database = new MikroPlanDatabase(config.databasePath);
database.migrate();
const auth = new MikroPlanAuth(config);

const server = new AppServer({
  auth,
  config,
  database,
  staticRoot,
});

await server.start();
console.log(`MikroPlan listening on ${server.getBaseUrl()}`);

process.on("SIGINT", () => {
  void shutdown();
});
process.on("SIGTERM", () => {
  void shutdown();
});

async function shutdown() {
  await server.stop();
  auth.close();
  database.close();
  process.exit(0);
}

function getArgumentValue(name: string): string | null {
  const index = process.argv.indexOf(name);
  return index >= 0 ? (process.argv[index + 1] ?? null) : null;
}
