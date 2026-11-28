import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import type { Socket } from "node:net";
import { platform } from "./index.ts";

const digest = /^[a-f0-9]{64}$/;
export function ipcProof(token: string, nonce: unknown) {
  if (typeof nonce !== "string" || !digest.test(nonce)) return undefined;
  return createHmac("sha256", token).update("jaxon-ipc-server-v1\0").update(nonce).digest("hex");
}

// A deterministic Windows pipe name can be claimed while the daemon is down.
// Require proof of the private token before transmitting it or any request.
export function ipcHeader<T extends object>(socket: Socket, state: string, header: T): T | Promise<T & { ipc_token: string }> {
  if (!platform.readIpcToken) return header;
  const token = platform.readIpcToken(state);
  const nonce = randomBytes(32).toString("hex");
  const expected = ipcProof(token, nonce)!;
  return new Promise((resolve, reject) => {
    let input = "";
    const finish = (error?: Error) => {
      clearTimeout(timeout);
      socket.off("data", read);
      socket.off("close", closed);
      if (error) reject(error);
      else resolve({ ...header, ipc_token: token });
    };
    const closed = () => finish(Object.assign(new Error("IPC_AUTH_FAILED: pipe closed before server authentication"), { code: "ECONNRESET" }));
    const read = (chunk: Buffer | string) => {
      input += chunk.toString();
      if (input.length > 1024) { finish(new Error("IPC_AUTH_FAILED: invalid server reply")); return; }
      const line = input.indexOf("\n");
      if (line < 0) return;
      try {
        const { proof } = JSON.parse(input.slice(0, line));
        if (line !== input.length - 1 || typeof proof !== "string" || !digest.test(proof) ||
            !timingSafeEqual(Buffer.from(proof), Buffer.from(expected))) throw new Error();
      } catch { finish(new Error("IPC_AUTH_FAILED: invalid server proof")); return; }
      finish();
    };
    const timeout = setTimeout(() => finish(Object.assign(new Error("IPC_AUTH_FAILED: server authentication timed out"), { code: "ETIMEDOUT" })), 3_000);
    socket.on("data", read);
    socket.once("close", closed);
    socket.write(JSON.stringify({ type: "ipc_challenge", nonce }) + "\n");
  });
}
