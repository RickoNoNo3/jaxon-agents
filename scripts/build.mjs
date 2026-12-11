import { spawnSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import * as fs from "node:fs";
import { platform } from "../src/platform/index.ts";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { runtimeFromLock, sourceUpgrade, validateVersions } from "./release-version.mjs";
import { wireUpgrade } from "../src/upgrade/graph.ts";

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const src = path.join(root, "src");
const dist = path.join(root, "dist");
const staging = path.join(root, ".dist-staging");
const old = path.join(root, ".dist-old");

function files(directory, prefix = "") {
  return fs.readdirSync(path.join(directory, prefix), { withFileTypes: true }).flatMap((entry) => {
    const relative = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) return files(directory, relative);
    if (entry.isFile()) return [relative];
    throw new Error(`Unsupported file type in ${directory}: ${relative}`);
  });
}

async function build() {
  // Recover the last usable release if a previous build was killed between renames.
  if (!fs.existsSync(dist) && fs.existsSync(old)) fs.renameSync(old, dist);
  fs.rmSync(old, { recursive: true, force: true });
  fs.rmSync(staging, { recursive: true, force: true });

  try {
    const tsc = spawnSync(process.execPath,
      [path.join(root, "node_modules/typescript/bin/tsc"), "-p", "tsconfig.build.json"],
      { cwd: root, stdio: "inherit" });
    if (tsc.error) throw tsc.error;
    if (tsc.status !== 0) throw new Error(`TypeScript compilation failed (${tsc.signal ?? tsc.status})`);

    for (const relative of files(src)) {
      if (/\.(?:[cm]?ts|tsx)$/.test(relative)) continue;
      const dest = path.join(staging, relative);
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.copyFileSync(path.join(src, relative), dest, fs.constants.COPYFILE_EXCL);
    }
    fs.copyFileSync(path.join(root, "assets", "jaxon-logo.svg"),
      path.join(staging, "console", "jaxon-logo.svg"), fs.constants.COPYFILE_EXCL);

    const jaxonTemplate = path.join("templates", "JaXon");
    const templateDest = path.join(staging, jaxonTemplate);
    fs.mkdirSync(templateDest, { recursive: true });
    for (const name of ["DESCRIPTION", "settings.json", "APPEND_SYSTEM.md"]) {
      fs.copyFileSync(path.join(root, jaxonTemplate, name), path.join(templateDest, name), fs.constants.COPYFILE_EXCL);
    }
    for (const bin of ["index.js", "launcher.js"]) platform.makeExecutable(path.join(staging, bin));

    const manifest = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));
    const lock = JSON.parse(fs.readFileSync(path.join(root, "package-lock.json"), "utf8"));
    validateVersions(manifest, lock);
    const upgrade = sourceUpgrade(manifest);
    for (const edge of upgrade.from) {
      if (edge.kind === "script" && !fs.statSync(path.join(staging, "migrations", edge.script + ".mjs"), { throwIfNoEntry: false })?.isFile())
        throw new Error("MIGRATION_SCRIPT_MISSING: " + edge.script);
    }
    fs.writeFileSync(path.join(staging, "RELEASE_META.json"), JSON.stringify({
      version: manifest.version, upgrade: wireUpgrade(upgrade), runtime: runtimeFromLock(lock),
    }, null, 2) + "\n", { flag: "wx" });

    const { packageDiscovery, publicPromiseContract, SERVER_INSTRUCTIONS } = await import(new URL("../.dist-staging/api/mcp-discovery.js", import.meta.url));
    if (Buffer.byteLength(publicPromiseContract()?.instructions ?? SERVER_INSTRUCTIONS) > 4096) throw new Error("SERVER_INSTRUCTIONS exceeds 4096 bytes");
    fs.writeFileSync(path.join(staging, "api/mcp-discovery.json"), JSON.stringify(packageDiscovery()) + "\n", { flag: "wx" });

    const hash = createHash("sha256");
    for (const relative of files(staging).sort()) {
      const bytes = fs.readFileSync(path.join(staging, relative));
      hash.update(JSON.stringify([relative, bytes.length]) + "\n").update(bytes);
    }
    const content_hash = hash.digest("hex");
    fs.writeFileSync(path.join(staging, "BUILD_INFO.json"),
      JSON.stringify({ build_id: randomUUID(), built_at: new Date().toISOString(), content_hash }, null, 2) + "\n",
      { flag: "wx" });

    const replaced = fs.existsSync(dist);
    if (replaced) fs.renameSync(dist, old);
    try {
      fs.renameSync(staging, dist);
    } catch (err) {
      if (replaced) fs.renameSync(old, dist);
      throw err;
    }
    try {
      fs.rmSync(old, { recursive: true, force: true });
    } catch (err) {
      console.warn("Build published; unable to remove .dist-old:", err);
    }
    console.log(`Published dist/ (${content_hash})`);
  } finally {
    fs.rmSync(staging, { recursive: true, force: true });
  }
}

try {
  const lock = await platform.instanceLock(root, "build", 0, { discardConnections: true, referenced: true });
  try {
    await build();
  } finally {
    lock.close();
  }
} catch (err) {
  console.error(err?.code === "EADDRINUSE" ? "Another build is already running in this checkout." : err);
  process.exitCode = 1;
}
