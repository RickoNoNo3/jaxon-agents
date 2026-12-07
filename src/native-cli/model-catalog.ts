import * as fs from "node:fs";
import * as path from "node:path";
import { z } from "zod";
import { STATE, writeJson } from "../agents/directory-store.ts";
import { platform } from "../platform/index.ts";
import { NATIVE_CLI_KINDS, type NativeCliKind } from "./contract.ts";

export const NATIVE_MODEL_CATALOG_URL = "https://rickonono3.github.io/jaxon-agents/.well-known/jaxon/native-models-v1.json";
const DAY = 24 * 60 * 60 * 1000;
const BYTE_LIMIT = 1024 * 1024;
const model = z.object({
  id: z.string().trim().min(1),
  name: z.string().trim().min(1),
  selectability: z.enum(["executable", "catalog_only"]),
});
export type NativeModel = z.infer<typeof model>;
const modelList = z.array(model).min(1).refine(items => new Set(items.map(item => item.id)).size === items.length);
const catalogSchema = z.object({
  schema: z.literal(1),
  revision: z.string().trim().min(1),
  generated_at: z.iso.datetime({ offset: true }),
  harnesses: z.record(z.enum(NATIVE_CLI_KINDS), modelList),
});
type Catalog = z.infer<typeof catalogSchema>;
const fallback = catalogSchema.parse(JSON.parse(fs.readFileSync(new URL("./native-models-v1.json", import.meta.url), "utf8")));
const cacheRecord = z.object({ fetched_at: z.number().int().positive(), catalog: catalogSchema });
type Cache = z.infer<typeof cacheRecord>;
type RefreshError = "network" | "timeout" | "tls" | "http" | "size" | "schema" | "storage";

function qualify(catalog: Catalog): Catalog {
  // Only entries qualified on the shipped adapter's execution path may be promoted.
  const harnesses = { ...catalog.harnesses };
  for (const kind of NATIVE_CLI_KINDS) {
    const qualified = new Set(fallback.harnesses[kind].filter(row => row.selectability === "executable").map(row => row.id));
    harnesses[kind] = catalog.harnesses[kind].map(row =>
      qualified.has(row.id) ? row : { ...row, selectability: "catalog_only" });
  }
  return { ...catalog, harnesses };
}

async function readLimited(response: Response) {
  const reader = response.body?.getReader();
  if (!reader) return undefined;
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return Buffer.concat(chunks, size);
      size += value.byteLength;
      if (size > BYTE_LIMIT) return undefined;
      chunks.push(value);
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
}

class NativeModelCatalog {
  private cache: Cache | null | undefined;
  private pending?: Promise<boolean>;
  private recentError: RefreshError | null = null;
  private lastAttempt = 0;
  private timer?: NodeJS.Timeout;

  private cacheFile() { return path.join(STATE, "native-models-v1.json"); }

  private cached() {
    if (this.cache === undefined) {
      this.cache = null;
      try {
        const file = this.cacheFile();
        // The on-disk writer formats the validated data with indentation.
        if (fs.statSync(file).size > 3 * BYTE_LIMIT) return this.cache;
        const value = cacheRecord.parse(JSON.parse(fs.readFileSync(file, "utf8")));
        this.cache = { ...value, catalog: qualify(value.catalog) };
      } catch { /* The bundled catalog remains available. */ }
    }
    return this.cache;
  }

  status() {
    const cache = this.cached();
    return { source: cache ? "remote_cache" as const : "bundled" as const,
      revision: cache?.catalog.revision ?? fallback.revision, fetched_at: cache?.fetched_at ?? null,
      last_error: this.recentError };
  }

  models() { return this.cached()?.catalog.harnesses ?? fallback.harnesses; }

  selectable(kind: NativeCliKind, id: string) {
    return this.models()[kind].some(row => row.id === id && row.selectability === "executable");
  }

  start() {
    if (this.timer) return;
    const schedule = (delay: number) => {
      this.timer = setTimeout(() => { void this.refresh().finally(() => schedule(DAY)); }, delay);
      this.timer.unref();
    };
    schedule(60_000 + Math.floor(Math.random() * 240_001));
  }

  pageCheck() {
    if (this.pending) return this.pending;
    if (Date.now() - Math.max(this.cached()?.fetched_at ?? 0, this.lastAttempt) >= DAY) return this.refresh();
  }

  refresh() {
    if (this.pending) return this.pending;
    this.lastAttempt = Date.now();
    this.pending = this.fetchCatalog().finally(() => { this.pending = undefined; });
    return this.pending;
  }

  private async fetchCatalog() {
    const fail = (reason: RefreshError) => { this.recentError = reason; return false; };
    const signal = AbortSignal.timeout(10_000);
    let bytes: Buffer | undefined;
    try {
      const response = await fetch(NATIVE_MODEL_CATALOG_URL, { signal, redirect: "error" });
      if (!response.ok) {
        await response.body?.cancel();
        return fail("http");
      }
      bytes = await readLimited(response);
    } catch (error) {
      const code = (error as { cause?: { code?: string } })?.cause?.code ?? "";
      return fail(signal.aborted ? "timeout" : /CERT|TLS|SELF_SIGNED|UNABLE_TO_VERIFY/.test(code) ? "tls" : "network");
    }
    if (!bytes) return fail("size");
    let parsed: Catalog;
    try { parsed = catalogSchema.parse(JSON.parse(bytes.toString("utf8"))); }
    catch { return fail("schema"); }
    const next = { fetched_at: Date.now(), catalog: qualify(parsed) };
    try {
      platform.createPrivateDirectory(STATE);
      writeJson(this.cacheFile(), next, platform.privateFileMode);
    } catch { return fail("storage"); }
    this.cache = next;
    this.recentError = null;
    return true;
  }
}

export const nativeModelCatalog = new NativeModelCatalog();
