#!/usr/bin/env bash
# Linux-only fixture builder. Checkout is read-only; all Git/npm writes go to DEST.
set -euo pipefail
umask 077
[[ $(uname -s) == Linux ]] || { echo 'Build XP7 fixtures on the Linux artifact job' >&2; exit 2; }
[[ $# -ge 2 && $# -le 3 ]] || { echo 'Usage: build-xp7.sh READ_ONLY_CHECKOUT EXISTING_EMPTY_PRIVATE_DEST [PRESEEDED_NPM_CACHE]' >&2; exit 2; }
checkout=$(cd "$1" && pwd -P)
out=$(cd "$2" && pwd -P)
case "$out" in /tmp/*) ;; *) exit 2 ;; esac
cache=${3:-}
if [[ -n $cache ]]; then cache=$(cd "$cache" && pwd -P); fi
p="$out"; while [[ $p != /tmp ]]; do [[ ! -e "$p/.git" && ! -L "$p/.git" ]] || { echo "Git ancestor $p" >&2; exit 2; }; p=$(dirname "$p"); done
[[ -z $(find "$out" -mindepth 1 -maxdepth 1 -print -quit) ]] || { echo 'DEST must be empty' >&2; exit 2; }
chmod 700 "$out"
cd "$out"
mkdir home npm tmp
if [[ -n $cache ]]; then cp -R "$cache/_cacache" "$out/npm/"; fi
: >user.npmrc; : >global.npmrc
# Never inherit npm credentials or read runner/user configuration.
exec env -i PATH="$PATH" LANG=C.UTF-8 HOME="$out/home" TMPDIR="$out/tmp" CI=1 \
  GIT_CEILING_DIRECTORIES=/tmp GIT_CONFIG_NOSYSTEM=1 GIT_CONFIG_GLOBAL="$out/user.npmrc" GIT_CONFIG_COUNT=0 GIT_OPTIONAL_LOCKS=0 \
  GIT_AUTHOR_NAME=XPFixture GIT_AUTHOR_EMAIL=fixture@example.invalid GIT_COMMITTER_NAME=XPFixture GIT_COMMITTER_EMAIL=fixture@example.invalid \
  npm_config_cache="$out/npm" npm_config_userconfig="$out/user.npmrc" npm_config_globalconfig="$out/global.npmrc" \
  npm_config_offline=true npm_config_update_notifier=false npm_config_audit=false npm_config_fund=false \
  bash -es -- "$checkout" "$out" "${XP_PREFETCH:-no}" <<'BASH'
checkout=$1 out=$2 prefetch=$3
commit=ee3802a4dd4bad6fdf7e7c15813097e030120338
for variant in next early hang; do
  git clone -q --no-local --no-checkout "$checkout" "$out/$variant"
  cd "$out/$variant"
  git -c core.hooksPath=/dev/null checkout -q --detach "$commit"
  if [[ $variant == next && $prefetch == yes ]]; then npm_config_offline=false npm ci --include=dev --ignore-scripts --no-audit --no-fund; fi
  npm version 0.3.1 --no-git-tag-version --ignore-scripts
  node --input-type=module - "$variant" <<'NODE'
import fs from 'node:fs'; import assert from 'node:assert/strict';
const variant=process.argv[2], p=JSON.parse(fs.readFileSync('package.json','utf8'));
p.jaxon.upgrade.from=[{id:'xp-replace',range:'>=0.3.0 <0.3.1',kind:'replace'}];
fs.writeFileSync('package.json',JSON.stringify(p,null,2)+'\n');
if(variant!=='next'){
  const f='src/daemon/host.ts'; let s=fs.readFileSync(f,'utf8');
  const inject=(anchor,line)=>{assert.equal(s.split(anchor).length,2,`Fixture anchor changed: ${anchor}`);s=s.replace(anchor,anchor+'\n'+line);};
  if(variant==='early')inject('      candidateTimer = candidateTimeout(handoff);','      console.error("XP_FIXTURE_EARLY"); process.exit(73);');
  if(variant==='hang'){
    const line='      candidateTimer = candidateTimeout(handoff);';assert.equal(s.split(line).length,2);
    s=s.replace(line,'      // Private fixture: the watchdog alone enforces timeout.');
    inject('    const port = await listenConsole(web);','    if (handoff) { console.error("XP_FIXTURE_HANG"); await new Promise<void>(() => {}); }');
  }
  fs.writeFileSync(f,s);
}
NODE
  git add package.json package-lock.json src/daemon/host.ts
  git -c core.hooksPath=/dev/null commit -qm "PRIVATE XP7 fixture: $variant"
  (umask 022; node scripts/release.mjs pack --out "$out/artifacts/$variant" --ref HEAD)
done
cd "$out/artifacts"
sha256sum {next,early,hang}/*.tgz > SHA256SUMS
BASH