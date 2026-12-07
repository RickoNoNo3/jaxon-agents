import { readFile, appendFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fixture, fixtureSource } from './acquire-fixture.mjs';

const [reportsDir] = process.argv.slice(2);
const cells = [];
for (const os of ['ubuntu-latest', 'macos-latest', 'macos-15-intel', 'windows-latest']) {
  for (const node of ['22.x', '24.x']) {
    const dir = join(reportsDir, `xp-report-${os}-${node}`);
    const cell = { os, node, gate: os === 'windows-latest' ? 'report_only' : 'blocking' };
    try {
      const report = JSON.parse(await readFile(join(dir, 'fixture-acquire.json'), 'utf8'));
      if (report.stage === 'fixture_acquire' && report.fixture_id === fixture.fixture_id
        && Object.entries(fixtureSource).every(([key, value]) => report[key] === value)) {
        if (report.status === 'verified' && report.sha256 === fixture.sha256 && report.bytes === fixture.bytes && report.commit === fixture.commit) {
          cell.fixture_acquire = 'verified';
        } else if (report.status === 'failed' && report.probe_ran === false) {
          cell.fixture_acquire = 'failed';
          cell.reason = report.reason;
          cell.probe_report = 'not_run';
        }
      }
    } catch { /* the expected report was not available */ }
    cell.fixture_acquire ??= 'unreported';
    if (cell.fixture_acquire === 'verified') {
      const file = os === 'windows-latest' ? 'report-only.json' : 'result.json';
      try {
        JSON.parse(await readFile(join(dir, file), 'utf8'));
        cell.probe_report = 'present';
      } catch { /* the expected product report was not available */ }
    }
    cell.probe_report ??= 'unreported';
    cells.push(cell);
  }
}

const complete = cells.every((cell) => cell.fixture_acquire === 'verified' && cell.probe_report === 'present');
const result = { matrix: complete ? 'complete' : 'incomplete', fixture_id: fixture.fixture_id, cells };
const json = JSON.stringify(result, null, 2);
console.log(json);
if (process.env.GITHUB_STEP_SUMMARY) {
  await appendFile(process.env.GITHUB_STEP_SUMMARY, `\`\`\`json\n${json}\n\`\`\`\n`);
}
