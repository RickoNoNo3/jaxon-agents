import { createServer } from "node:http";
import { fail } from "../ops/errors.ts";

const CALLBACK_PORT = 1455;

export class OpenAIBrowserCallback {
  private state: string | null = null;
  private readonly server;

  constructor(resultUrl: string, deliver: (redirectUrl: string | null) => boolean) {
    this.server = createServer((request, response) => {
      const headers = { "Cache-Control": "no-store", "Referrer-Policy": "no-referrer", Connection: "close" };
      const end = (status: number, message: string) => response.writeHead(status, {
        ...headers, "Content-Type": "text/plain; charset=utf-8",
      }).end(message);
      const host = request.headers.host;
      if (request.method !== "GET" || (host !== `localhost:${CALLBACK_PORT}` && host !== `127.0.0.1:${CALLBACK_PORT}`)) {
        end(400, "Invalid OpenAI callback request.");
        return;
      }
      const origin = `http://${host}`;
      const url = URL.parse(request.url ?? "/", origin);
      if (url?.origin !== origin || url.pathname !== "/auth/callback") {
        end(404, "OpenAI callback route not found.");
        return;
      }
      if (!this.state || url.searchParams.get("state") !== this.state) {
        end(400, "This callback does not match the active OpenAI sign-in.");
        return;
      }
      const denied = url.searchParams.has("error");
      const code = url.searchParams.get("code");
      if (!denied && !code) {
        end(400, "OpenAI did not return an authorization code.");
        return;
      }
      if (!deliver(denied ? null : url.href)) {
        end(409, "This OpenAI sign-in is no longer waiting for a callback.");
        return;
      }
      this.state = null;
      response.writeHead(303, { ...headers, Location: resultUrl }).end();
    });
  }

  setAuthorizationUrl(url: string) {
    this.state = new URL(url).searchParams.get("state");
  }

  async listen(signal: AbortSignal) {
    signal.throwIfAborted();
    try {
      await new Promise<void>((resolve, reject) => {
        this.server.once("error", reject);
        this.server.listen(CALLBACK_PORT, "127.0.0.1", () => {
          this.server.off("error", reject);
          resolve();
        });
      });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "EADDRINUSE") {
        fail("LOGIN_CALLBACK_PORT_BUSY", `Port ${CALLBACK_PORT} is in use. Close the other sign-in or application using it, then try again.`,
          { port: CALLBACK_PORT, retryable: true });
      }
      throw error;
    }
    signal.throwIfAborted();
  }

  close() {
    this.server.close();
  }
}
