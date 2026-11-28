import * as fs from "node:fs";
import { platform } from "../platform/index.ts";
import * as path from "node:path";
import { randomUUID } from "node:crypto";
import { loadSkills } from "@earendil-works/pi-coding-agent";
import { fail } from "../ops/errors.ts";

// A revision is immutable. Its editable skills checkout is private to this preset.
export function workingSkills(revisionDir: string) {
  const preset = path.dirname(path.dirname(revisionDir));
  return path.join(preset, ".skill-work", path.basename(revisionDir), "skills");
}

export function skillsLocation(revisionDir: string) {
  const preset = path.dirname(path.dirname(revisionDir));
  const link = path.join(preset, "skills");
  const work = workingSkills(revisionDir);
  if (!fs.existsSync(work)) {
    const archive = path.join(revisionDir, "skills");
    fs.mkdirSync(path.dirname(work), { recursive: true });
    const temp = fs.mkdtempSync(path.join(path.dirname(work), ".prepare-"));
    try {
      if (fs.existsSync(archive)) copyBundle(fs.realpathSync(archive), temp);
      fs.renameSync(temp, work);
    } finally { fs.rmSync(temp, { recursive: true, force: true }); }
  }
  const target = path.relative(preset, work);
  const existing = fs.lstatSync(link, { throwIfNoEntry: false });
  // A manually created top-level folder belongs to the user.
  if (existing && !existing.isSymbolicLink()) return work;
  if (existing) {
    const pointer = fs.readlinkSync(link);
    const relative = path.isAbsolute(pointer) ? path.relative(preset, pointer) : pointer;
    if ((platform.samePath?.(relative, target) ?? pointer === target)) return link;
    if (!/^\.skill-work\/rev_\d+\/skills$/.test(relative.split(path.sep).join("/"))) return work;
  }
  const tempLink = path.join(preset, ".skills-link-" + randomUUID());
  if (platform.createDirectoryLink) platform.createDirectoryLink(work, tempLink);
  else fs.symlinkSync(target, tempLink, "dir");
  try { fs.renameSync(tempLink, link); }
  finally { fs.rmSync(tempLink, { force: true }); }
  return link;
}

export function overlaySkills(revisionDir: string, destination: string) {
  const work = workingSkills(revisionDir);
  if (!fs.existsSync(work)) return;
  const to = path.join(destination, "skills");
  fs.rmSync(to, { recursive: true, force: true });
  copyBundle(fs.realpathSync(work), to);
}

function inside(dir: string, file: string) {
  const rel = path.relative(dir, file);
  return !path.isAbsolute(rel) && rel !== ".." && !rel.startsWith(".." + path.sep);
}

export function skillEntries(dir: string) {
  if (!fs.existsSync(dir)) return [];
  const root = fs.realpathSync(dir);
  return loadSkills({ cwd: root, agentDir: path.dirname(root), skillPaths: [root], includeDefaults: false }).skills
    .filter(skill => inside(root, fs.realpathSync(skill.filePath)))
    .map(skill => ({ name: skill.name, description: skill.description, file: path.relative(root, skill.filePath) }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

export function copySkill(source: string, target: string, name: string) {
  const item = skillEntries(source).find(s => s.name === name);
  if (!item) return fail("SKILL_NOT_FOUND", name);
  const packaged = path.basename(item.file) === "SKILL.md";
  const relative = packaged ? path.dirname(item.file) : item.file;
  const from = path.resolve(source, relative);
  const root = fs.realpathSync(source);
  const bundle = fs.realpathSync(from);
  if (!inside(root, bundle)) return fail("INVALID_SKILL_PATH", name);
  fs.mkdirSync(target, { recursive: true });
  // A root-level SKILL.md shadows sibling packages during Pi discovery.
  if (fs.existsSync(path.join(target, "SKILL.md"))) {
    const temp = fs.mkdtempSync(path.join(path.dirname(target), ".root-skill-"));
    for (const entry of fs.readdirSync(target)) fs.renameSync(path.join(target, entry), path.join(temp, entry));
    fs.renameSync(temp, path.join(target, path.basename(target)));
  }
  const leaf = path.basename(from);
  let to = path.join(target, leaf);
  for (let n = 2; fs.lstatSync(to, { throwIfNoEntry: false }); n++) {
    const parts = path.parse(leaf);
    to = path.join(target, parts.name + "-" + n + parts.ext);
  }
  copyBundle(bundle, to);
  if (!skillEntries(target).some(s => s.name === name)) fail("SKILL_NOT_DISCOVERABLE", name);
}

function copyBundle(bundle: string, to: string) {
  const ancestors = new Set<string>();
  function copy(file: string, dest: string): void {
    const real = fs.realpathSync(file);
    if (!inside(bundle, real) || ancestors.has(real)) return fail("INVALID_SKILL_LINK", path.basename(file));
    const stat = fs.statSync(real);
    if (stat.isFile()) {
      fs.copyFileSync(real, dest, fs.constants.COPYFILE_EXCL);
      platform.copyPermissions(dest, stat);
    } else if (stat.isDirectory()) {
      fs.mkdirSync(dest, { recursive: true });
      ancestors.add(real);
      for (const child of fs.readdirSync(real)) copy(path.join(real, child), path.join(dest, child));
      ancestors.delete(real);
    } else fail("INVALID_SKILL_FILE", path.basename(file));
  }
  copy(bundle, to);
}
