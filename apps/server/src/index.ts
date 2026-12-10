import { existsSync } from "node:fs";
import path from "node:path";
import dotenv from "dotenv";
import { createServerApp } from "./app.js";

dotenv.config({ path: path.resolve(process.cwd(), ".env") });

const port = Number.parseInt(process.env.PORT ?? "3001", 10);
const repoRoot = resolveRepoRoot(process.cwd());
const webDist = path.join(repoRoot, "apps", "web", "dist");

const { server } = createServerApp({
  dataDir: process.env.DATA_DIR ? path.resolve(process.env.DATA_DIR) : path.join(repoRoot, "data"),
  demoFixturesDir: path.join(repoRoot, "fixtures", "demo-callcenter"),
  staticWebDistDir: existsSync(webDist) ? webDist : undefined
});

server.listen(port, () => {
  console.log(`[cc-onboarding/server] Listening on http://localhost:${port}`);
  console.log(`[cc-onboarding/server] WebSocket endpoint: ws://localhost:${port}/ws/voice-session`);
});

function resolveRepoRoot(cwd: string): string {
  if (existsSync(path.join(cwd, "fixtures", "demo-callcenter"))) {
    return cwd;
  }
  const parentTwo = path.resolve(cwd, "..", "..");
  if (existsSync(path.join(parentTwo, "fixtures", "demo-callcenter"))) {
    return parentTwo;
  }
  return cwd;
}
