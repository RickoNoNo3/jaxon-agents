import { platform } from "../platform/index.ts";
import { ipcHeader } from "../platform/ipc.ts";

const [endpoint, state, nonce] = process.argv.slice(2);
if (!endpoint || !state || !nonce || !/^[a-f0-9]{64}$/.test(nonce)) process.exit(2);
process.exitCode = 2;
const socket = platform.connectIpc(endpoint);
let input = "";
let sent = false;
const preflightTimeout = setTimeout(() => socket.destroy(), 5_000);
socket.once("close", () => clearTimeout(preflightTimeout));
socket.on("error", () => { process.exitCode = 2; socket.destroy(); });
socket.on("end", () => { process.exitCode = input === "1\n" ? 0 : input === "0\n" ? 1 : 2; });
socket.once("connect", async () => {
  try {
    const header = await ipcHeader(socket, state, { type: "pi_history_handoff", nonce });
    clearTimeout(preflightTimeout);
    if (socket.destroyed) return;
    sent = true;
    socket.write(JSON.stringify(header) + "\n");
  } catch { process.exitCode = 2; socket.destroy(); }
});
socket.on("data", chunk => {
  if (!sent) return;
  input += chunk.toString();
  if (input.length > 2) { process.exitCode = 2; socket.destroy(); }
});
