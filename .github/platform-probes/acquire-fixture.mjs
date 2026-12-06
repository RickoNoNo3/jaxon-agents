import { createHash } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';

const sha256 = '95d8eaebbb5324b4abb2f0ed69f080452b7951085c4a85312aa7d9475f932c61';
const commit = 'ee3802a4dd4bad6fdf7e7c15813097e030120338';
export const fixture = Object.freeze({
  fixture_id: `sha256-${sha256}`,
  filename: 'jaxon-agents-0.3.0.tgz',
  bytes: 356343,
  sha256,
  commit,
  provenance: Object.freeze({ version: '0.3.0', kind: 'candidate', commit, tag: null, tree_dirty: false }),
});

const fixtureCommit = 'e5a01301651ac2929b49b320b5dccbb753969d2d';
const origin = 'https://raw.githubusercontent.com';
const directory = `.github/platform-fixtures/${fixture.sha256}`;
const root = `${origin}/RickoNoNo3/jaxon-agents/${fixtureCommit}`;
export const sourceUrl = `${root}/${directory}/${fixture.filename}`;
export const metadataUrl = `${root}/${directory}/fixture.json`;
export const fixtureSource = Object.freeze({
  fixture_commit: fixtureCommit,
  source_origin: origin,
  source_path: `${directory}/${fixture.filename}`,
  source_url: sourceUrl,
});

class FixtureError extends Error {
  constructor(reason, retryable = false) {
    super(reason);
    this.reason = reason;
    this.retryable = retryable;
  }
}

function matches(actual, expected) {
  if (expected === null || typeof expected !== 'object') return actual === expected;
  return actual !== null && typeof actual === 'object' && !Array.isArray(actual)
    && Object.keys(expected).every((key) => Object.hasOwn(actual, key) && matches(actual[key], expected[key]));
}

async function download(fetchAsset, source, limit, tooLarge) {
  const signal = AbortSignal.timeout(15_000);
  const response = await fetchAsset(new URL(source), { redirect: 'manual', credentials: 'omit', signal });
  if (response.status !== 200) {
    await response.body?.cancel();
    if ([301, 302, 303, 307, 308].includes(response.status)) throw new FixtureError('redirect_denied');
    if ([404, 410].includes(response.status)) throw new FixtureError('missing');
    throw new FixtureError('http_error', response.status === 429 || response.status >= 500);
  }

  const chunks = [];
  let length = 0;
  for await (const chunk of response.body ?? []) {
    length += chunk.byteLength;
    if (length > limit) throw new FixtureError(tooLarge);
    chunks.push(chunk);
  }
  return Buffer.concat(chunks, length);
}

async function get(fetchAsset, url, limit, tooLarge) {
  for (let attempt = 0; ; attempt++) {
    try {
      return await download(fetchAsset, url, limit, tooLarge);
    } catch (error) {
      const failure = error instanceof FixtureError ? error : new FixtureError('download_error', true);
      if (!failure.retryable || attempt === 2) throw failure;
      await sleep(250 * (attempt + 1));
    }
  }
}

export async function acquireFixture(out, fetchAsset = globalThis.fetch) {
  const sidecar = await get(fetchAsset, metadataUrl, 16_384, 'metadata_mismatch');
  let metadata;
  try { metadata = JSON.parse(sidecar.toString('utf8')); } catch { throw new FixtureError('metadata_mismatch'); }
  if (!matches(metadata, fixture)) throw new FixtureError('metadata_mismatch');

  const asset = await get(fetchAsset, sourceUrl, fixture.bytes, 'size_mismatch');
  if (asset.length !== fixture.bytes) throw new FixtureError('size_mismatch');
  const actualSha = createHash('sha256').update(asset).digest('hex');
  if (actualSha !== fixture.sha256) throw new FixtureError('sha256_mismatch');

  const destination = join(out, fixture.filename);
  await mkdir(dirname(destination), { recursive: true });
  await writeFile(destination, asset, { flag: 'wx', mode: 0o600 });
  return { ...fixture, ...fixtureSource };
}

async function main() {
  const [out, reportPath] = process.argv.slice(2);
  await mkdir(dirname(reportPath), { recursive: true });
  let report = { stage: 'fixture_acquire', fixture_id: fixture.fixture_id, ...fixtureSource };
  try {
    report = { ...report, ...await acquireFixture(out), status: 'verified' };
  } catch (error) {
    report = { ...report, status: 'failed', reason: error instanceof FixtureError ? error.reason : 'output_error', probe_ran: false };
    process.exitCode = 1;
  }
  const json = JSON.stringify(report);
  await writeFile(reportPath, `${json}\n`);
  console.log(json);
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) await main();
