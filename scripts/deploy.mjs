/** Build without embedding local credentials; production uses Worker runtime secrets. */
import { spawnSync } from "node:child_process";
import { existsSync, renameSync } from "node:fs";
import { resolve } from "node:path";

const envFiles = [
  ".env",
  ".env.local",
  ".env.production",
  ".env.production.local",
  ".dev.vars",
];
const moved = [];
function run(args) {
  const env = { ...process.env };
  for (const key of Object.keys(env)) {
    if (
      key.startsWith("HIOBUY_") ||
      key.startsWith("TURNSTILE_") ||
      key.startsWith("DEMO_")
    )
      delete env[key];
  }
  const result = spawnSync("pnpm", ["exec", "opennextjs-cloudflare", ...args], {
    stdio: "inherit",
    shell: process.platform === "win32",
    env,
  });
  if (result.error) throw result.error;
  if (result.status !== 0)
    throw new Error(
      `OpenNext ${args[0]} failed with exit code ${result.status ?? 1}`,
    );
}
try {
  for (const name of envFiles) {
    const path = resolve(name),
      backup = resolve(`${name}.deploy-bak`);
    if (existsSync(backup))
      throw new Error(`Restore or remove ${name}.deploy-bak before building.`);
    if (existsSync(path)) {
      renameSync(path, backup);
      moved.push([path, backup]);
    }
  }
  console.log(
    "Building without local environment files. Production credentials use Cloudflare Secrets.",
  );
  run(["build"]);
  if (!process.argv.includes("--build-only"))
    run(["deploy", "--", "--keep-vars"]);
} finally {
  for (const [path, backup] of moved.reverse()) {
    if (existsSync(backup)) renameSync(backup, path);
  }
}
