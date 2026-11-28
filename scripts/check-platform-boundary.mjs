import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";

const root = fileURLToPath(new URL("../", import.meta.url));
const rules = [
  ["process filesystem", /\/proc\//],
  ["abstract socket prefix", /["'`]\\(?:0(?!\d)|x00|u0000)(?:[\w-]+:|["'`]\s*\+)/],
  ["platform selection", /\bprocess\s*\.\s*platform\b/],
  ["Unix process control", /\bsetsid\b|\bprocess\s*\.\s*(?:execve|kill)\b/],
  ["Unix file ownership and mode bits", /\bprocess\s*\.\s*getuid\b|\bchmod(?:Sync)?\s*\(/],
  ["Linux browser opener", /\bxdg-open\b/],
];

function check(relative) {
  for (const entry of readdirSync(path.join(root, relative), { withFileTypes: true })) {
    const file = path.posix.join(relative, entry.name);
    if (file === "src/platform" || file === "scripts/check-platform-boundary.mjs") continue;
    if (entry.isDirectory()) { check(file); continue; }
    if (!entry.isFile() || !/\.[cm]?[jt]s$/.test(entry.name)) continue;
    const lines = readFileSync(path.join(root, file), "utf8").split("\n");
    for (const [i, line] of lines.entries()) {
      for (const [label, pattern] of rules) {
        if (!pattern.test(line)) continue;
        console.error(`${file}:${i + 1}: ${label} belongs in src/platform/`);
        process.exitCode = 1;
      }
    }
  }
}

check("src");
check("scripts");
