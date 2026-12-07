import * as fs from "node:fs";
import * as path from "node:path";
import { X509Certificate } from "node:crypto";
import { isIP, type Socket } from "node:net";
import { checkServerIdentity, connect, createServer, type Server, type TLSSocket } from "node:tls";
import { z } from "zod";
import { readConfig } from "../dispatch/settings.ts";
import { platform } from "../platform/index.ts";
import { RELEASE } from "../root.ts";
import { backendAddress, backendNetworks } from "./tcp-address.ts";

export const TCP_RELAY_PROTOCOL = RELEASE?.runtime.protocol ?? 1;
const matchRole = z.strictObject({ subject: z.string().min(1), identity_id: z.string().min(1) });
const tlsServer = z.strictObject({
  enabled: z.literal(true), listen: z.string(), allowed_cidrs: z.array(z.string()),
  server_cert: z.string(), server_key: z.string(), client_ca: z.string(), identity_map: z.array(matchRole).min(1),
});
const tlsClient = z.strictObject({
  cert: z.string(), key: z.string(), ca: z.string(), server_name: z.string().optional(),
});
export class BackendTrustError extends Error {
  readonly code: string;
  constructor(code: string) { super(code); this.code = code; }
}
const blocked = (code: string) => new BackendTrustError(code);

function material(filename: string) {
  if (!path.isAbsolute(filename) || filename.includes("\0")) throw blocked("BACKEND_TLS_MATERIAL_INVALID");
  // Fail closed where the current platform cannot verify the credential file ACL.
  if (platform.tag === "win32") throw blocked("BACKEND_TLS_MATERIAL_PERMISSIONS_UNSUPPORTED");
  let fd: number | undefined;
  try {
    fd = fs.openSync(filename, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
    const stat = fs.fstatSync(fd);
    if (!platform.isOwnedNonWritableFile(stat) || (stat.mode & 0o077) !== 0 || stat.size > 1024 * 1024)
      throw blocked("BACKEND_TLS_MATERIAL_PERMISSIONS");
    return fs.readFileSync(fd);
  } catch (error) {
    if (error instanceof BackendTrustError) throw error;
    throw blocked("BACKEND_TLS_MATERIAL_INVALID");
  } finally { if (fd !== undefined) fs.closeSync(fd); }
}

export function readHandshake(socket: Socket, signal?: AbortSignal): Promise<unknown> {
  signal?.throwIfAborted();
  return new Promise((resolve, reject) => {
    let input = Buffer.alloc(0);
    const cleanup = () => {
      socket.off("data", data).off("error", fail).off("close", closed);
      signal?.removeEventListener("abort", abort);
    };
    const fail = (error: unknown) => { cleanup(); reject(error); };
    const closed = () => fail(Object.assign(new Error("Connection closed"), { code: "ECONNRESET" }));
    const abort = () => fail(signal?.reason);
    const data = (chunk: Buffer) => {
      input = Buffer.concat([input, chunk]);
      const end = input.indexOf(0x0a);
      if ((end < 0 ? input.length : end) > 16 * 1024) { fail(blocked("BACKEND_PROTOCOL_INCOMPATIBLE")); return; }
      if (end < 0) return;
      socket.pause();
      cleanup();
      if (end + 1 < input.length) socket.unshift(input.subarray(end + 1));
      try { resolve(JSON.parse(input.subarray(0, end).toString("utf8"))); }
      catch { reject(blocked("BACKEND_PROTOCOL_INCOMPATIBLE")); }
    };
    socket.on("data", data).once("error", fail).once("close", closed);
    signal?.addEventListener("abort", abort, { once: true });
    socket.resume();
  });
}

const trustAlerts = /^(?:CERT_|ERR_TLS_|DEPTH_ZERO_SELF_SIGNED_CERT|SELF_SIGNED_CERT_IN_CHAIN|UNABLE_TO_VERIFY_LEAF_SIGNATURE|UNABLE_TO_GET_ISSUER_CERT|INVALID_CA|ERR_SSL_)/;
function tlsFailure(error: unknown) {
  const code = (error as NodeJS.ErrnoException)?.code ?? "";
  if (code === "ERR_TLS_CERT_ALTNAME_INVALID") return blocked("BACKEND_TLS_NAME_MISMATCH");
  if (code.includes("CERTIFICATE_REQUIRED") || code.includes("BAD_CERTIFICATE") || code.includes("ALERT_UNKNOWN_CA"))
    return blocked("BACKEND_TLS_CLIENT_CERT_REJECTED");
  return trustAlerts.test(code) ? blocked("BACKEND_TLS_TRUST_FAILED") : error;
}

export async function probeTcpBackend(address: NonNullable<ReturnType<typeof backendAddress>>,
  header: { bridge_instance: string; attachment_key: string }, signal: AbortSignal) {
  let config: z.infer<typeof tlsClient>;
  try { config = tlsClient.parse(readConfig().backend_client); }
  catch { throw blocked("BACKEND_TLS_CLIENT_CONFIG_INVALID"); }
  const name = config.server_name ?? address.host;
  if (!name || !backendAddress(isIP(name) === 6 ? `[${name}]:1` : `${name}:1`))
    throw blocked("BACKEND_TLS_CLIENT_CONFIG_INVALID");
  const credentials = { cert: material(config.cert), key: material(config.key), ca: material(config.ca) };
  signal.throwIfAborted();
  let socket: TLSSocket;
  try {
    const ip = isIP(name);
    socket = connect({ host: address.host, port: address.port, ...credentials,
      ...(ip ? {} : { servername: name }), minVersion: "TLSv1.2", rejectUnauthorized: true,
      checkServerIdentity: (_host, cert) => {
        if (!ip) return checkServerIdentity(name, cert);
        // Check IP SAN bytes directly; TLS's DNS identity callback can reject
        // equivalent compressed and expanded IPv6 spellings.
        if (!new X509Certificate(cert.raw).checkIP(name)) return blocked("BACKEND_TLS_NAME_MISMATCH");
      } });
  } catch { throw blocked("BACKEND_TLS_MATERIAL_INVALID"); }
  // Cover the handover from readHandshake to BackendWire.
  socket.on("error", () => {});
  socket.once("secureConnect", () => socket.write(JSON.stringify({ ...header, type: "mcp", relay_protocol: TCP_RELAY_PROTOCOL }) + "\n"));
  try {
    const result = admissionSchema.parse(await readHandshake(socket, signal));
    if (result.type === "backend_rejected") throw blocked(result.code);
    if (result.relay_protocol !== TCP_RELAY_PROTOCOL) throw blocked("BACKEND_PROTOCOL_INCOMPATIBLE");
    return { socket, release: result.release, daemon: result.daemon };
  } catch (error) {
    socket.destroy();
    if (error instanceof z.ZodError) throw blocked("BACKEND_PROTOCOL_INCOMPATIBLE");
    throw tlsFailure(error);
  }
}

const handshakeSchema = z.strictObject({
  type: z.literal("mcp"), relay_protocol: z.number().int(),
  bridge_instance: z.string().uuid(), attachment_key: z.string().regex(/^[0-9a-f]{64}$/),
});
const admissionSchema = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("backend_admitted"), relay_protocol: z.number().int(), release: z.string(), daemon: z.string().uuid() }),
  z.strictObject({ type: z.literal("backend_rejected"), code: z.enum(["BACKEND_IDENTITY_REJECTED", "BACKEND_PROTOCOL_INCOMPATIBLE"]) }),
]);

function sanUris(text: string) {
  // Node quotes SAN values containing delimiters using JSON string syntax.
  return (text.match(/(?:[^",]|"(?:[^"\\]|\\.)*")+/g) ?? []).flatMap(part => {
    const entry = part.trimStart();
    if (!entry.startsWith("URI:")) return [];
    const value = entry.slice(4);
    return [value.startsWith('"') ? JSON.parse(value) as string : value];
  });
}

export async function listenTcpBackend(options: {
  version: string; daemonInstance: string;
  canAdmit: (identity: string) => boolean;
  accept: (socket: TLSSocket, identity: string, header: z.infer<typeof handshakeSchema>) => Promise<void>;
  diagnostic: (code: string) => void;
}): Promise<Server | undefined> {
  let server: Server | undefined;
  try {
    const settings = readConfig().backend?.tcp;
    if (settings === undefined || settings?.enabled === false) return;
    const config = tlsServer.parse(settings);
    const address = backendAddress(config.listen);
    const network = backendNetworks(config.allowed_cidrs);
    if (!address?.family || !network || !network(address.host) ||
        ["http://[::]/", "http://[::ffff:0:0]/", "http://0.0.0.0/"]
          .includes(new URL(`http://${address.family === 6 ? `[${address.host}]` : address.host}/`).href))
      throw blocked("BACKEND_TCP_NETWORK_INVALID");
    const identities = new Map<string, string>();
    const mapped = new Set<string>();
    for (const { subject, identity_id } of config.identity_map) {
      if (!/^[A-Za-z][A-Za-z0-9+.-]*:\S+$/.test(subject) || identities.has(subject) ||
          mapped.has(identity_id) || !options.canAdmit(identity_id)) throw blocked("BACKEND_TCP_IDENTITY_MAP_INVALID");
      identities.set(subject, identity_id);
      mapped.add(identity_id);
    }
    server = createServer({ minVersion: "TLSv1.2", requestCert: true, rejectUnauthorized: true,
      cert: material(config.server_cert), key: material(config.server_key), ca: material(config.client_ca),
      handshakeTimeout: 5_000 });
    server.prependListener("connection", (socket: Socket) => {
      if (!network(socket.remoteAddress ?? "")) {
        options.diagnostic("BACKEND_TCP_PEER_OUTSIDE_NETWORK");
        socket.destroy();
      }
    });
    server.on("tlsClientError", () => options.diagnostic("BACKEND_TLS_CLIENT_REJECTED"));
    server.on("secureConnection", socket => {
      socket.on("error", () => {});
      const refuse = (code: "BACKEND_IDENTITY_REJECTED" | "BACKEND_PROTOCOL_INCOMPATIBLE") => {
        options.diagnostic(code);
        socket.end(JSON.stringify({ type: "backend_rejected", code }) + "\n");
      };
      void (async () => {
        const matches = sanUris(socket.getPeerCertificate().subjectaltname ?? "").flatMap(uri => {
          const identity = identities.get(uri);
          return identity ? [identity] : [];
        });
        if (!socket.authorized || matches.length !== 1 || !options.canAdmit(matches[0])) return refuse("BACKEND_IDENTITY_REJECTED");
        const header = handshakeSchema.safeParse(await readHandshake(socket, AbortSignal.timeout(5_000)));
        if (!header.success || header.data.relay_protocol !== TCP_RELAY_PROTOCOL) return refuse("BACKEND_PROTOCOL_INCOMPATIBLE");
        socket.write(JSON.stringify({ type: "backend_admitted", relay_protocol: TCP_RELAY_PROTOCOL,
          release: options.version, daemon: options.daemonInstance }) + "\n");
        await options.accept(socket, matches[0], header.data);
      })().catch(() => socket.destroy());
    });
    const listener = server;
    await new Promise<void>((resolve, reject) => {
      listener.once("error", reject);
      listener.listen(address.port, address.host, () => { listener.off("error", reject); resolve(); });
    });
    listener.on("error", () => options.diagnostic("BACKEND_TCP_LISTENER_FAILED"));
    return listener;
  } catch (error) {
    if (server?.listening) server.close();
    options.diagnostic(error instanceof BackendTrustError ? error.code :
      error instanceof z.ZodError ? "BACKEND_TCP_CONFIG_INVALID" : "BACKEND_TCP_LISTENER_FAILED");
  }
}
