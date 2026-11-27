import { createHash } from "node:crypto";
import { createServer } from "node:http";
import { createServer as createProbe } from "node:net";
import { fail } from "../ops/errors.ts";

const CALLBACK_PORT = 1455;
const portBusy = () => fail("LOGIN_CALLBACK_PORT_BUSY", "Finish or cancel the other instance’s sign-in first.",
  { port: CALLBACK_PORT, retryable: true });

async function checkCallbackPort() {
  const probe = createProbe();
  try {
    await new Promise<void>((resolve, reject) => {
      probe.once("error", reject);
      probe.listen(CALLBACK_PORT, "127.0.0.1", () => probe.close((error) => error ? reject(error) : resolve()));
    });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EADDRINUSE") portBusy();
    throw error;
  }
}

/** Pi owns the active OpenAI callback. Between sign-ins this listener only routes
 * browser visits to a console result, without handling codes or exchanging tokens. */
export class CallbackLanding {
  private readonly routes = new Map<string, string>();
  private lastFlow?: string;
  private server?: ReturnType<typeof createServer>;
  private ready?: Promise<void>;
  private retry?: NodeJS.Timeout;
  private authenticating = false;
  private readonly consoleUrl: () => string;

  constructor(consoleUrl: () => string) { this.consoleUrl = consoleUrl; }

  remember(authorizationUrl: string, flowId: string) {
    let url: URL;
    try { url = new URL(authorizationUrl); } catch { return; }
    const state = url.searchParams.get("state");
    if (state) {
      this.routes.set(this.key(state), flowId);
      this.lastFlow = flowId;
    }
  }

  private key(state: string) { return createHash("sha256").update(state).digest("hex"); }

  listen() {
    if (this.server || this.authenticating) return;
    const server = createServer((req, res) => {
      const host = req.headers.host;
      const headers = { "Cache-Control": "no-store", "Referrer-Policy": "no-referrer", Connection: "close" };
      if (req.method !== "GET" || (host !== "localhost:1455" && host !== "127.0.0.1:1455")) {
        res.writeHead(400, headers).end(); return;
      }
      let url: URL;
      try { url = new URL(req.url || "/", "http://" + host); }
      catch { res.writeHead(400, headers).end(); return; }
      if (url.host !== host || !["/", "/auth/callback"].includes(url.pathname)) {
        res.writeHead(404, headers).end(); return;
      }
      const state = url.searchParams.get("state");
      const flow = state ? this.routes.get(this.key(state)) : url.pathname === "/" && !url.search ? this.lastFlow : undefined;
      const destination = flow ? "/flows/" + encodeURIComponent(flow) : "/connections?callback=1";
      res.writeHead(303, { ...headers, Location: this.consoleUrl() + destination }).end();
    });
    this.server = server;
    this.ready = new Promise<void>(resolve => {
      server.once("error", () => {
        this.server = undefined;
        resolve();
        if (!this.authenticating) {
          this.retry = setTimeout(() => this.listen(), 5_000);
          this.retry.unref();
        }
      });
      server.listen(CALLBACK_PORT, "127.0.0.1", resolve);
    });
    server.unref();
  }

  async duringLogin<T>(login: () => Promise<T>, checkPort = false): Promise<T> {
    if (this.authenticating) throw new Error("Another OpenAI sign-in is in progress. Finish it before starting another.");
    this.authenticating = true;
    try {
      if (this.retry) clearTimeout(this.retry);
      await this.ready;
      const listener = this.server;
      if (listener) {
        await new Promise<void>(resolve => {
          listener.close(() => resolve());
          listener.closeAllConnections();
        });
        this.server = undefined;
      }
      if (checkPort) await checkCallbackPort();
      return await login();
    } catch (error) {
      if (checkPort && (error as NodeJS.ErrnoException).code === "EADDRINUSE") portBusy();
      throw error;
    } finally {
      this.authenticating = false;
      this.listen();
    }
  }
}
