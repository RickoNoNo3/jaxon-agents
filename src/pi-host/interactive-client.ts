import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { runtimeBin, runtimeNode } from "../environment/runtime-binaries.ts";
import type { PiLaunchSpec } from "../environment/pi-launch-spec.ts";
import { APP_VERSION, STATE } from "../root.ts";
import { forgetExitedChild, registerChild, type ChildRegistration } from "../platform/children.ts";

class RegisteredTransport extends StdioClientTransport {
  registration?: ChildRegistration;
  private readonly instanceId: string;
  constructor(options: ConstructorParameters<typeof StdioClientTransport>[0], instanceId: string) {
    super(options);
    this.instanceId = instanceId;
  }
  override start() {
    const started = super.start();
    this.registration = registerChild(STATE, this.pid, { kind: "interactive-cli-mcp", instance_id: this.instanceId });
    return started;
  }
}

/** One private interactive-cli-mcp process (started with the sanitized env) driving one PTY running Pi. */
export class PiTerminalHost {
  client = new Client({ name: "jaxon-agents", version: APP_VERSION });
  transport: RegisteredTransport;
  ptyId = "";

  constructor(spec: PiLaunchSpec) {
    this.transport = new RegisteredTransport({ command: runtimeNode(), args: [runtimeBin("interactive-cli-mcp", "interactive-cli-mcp")],
      env: spec.mcpServerEnv, cwd: spec.cwd, stderr: "ignore" }, spec.mcpServerEnv.MCP_INSTANCE_ID);
  }

  async call(name: string, args: Record<string, unknown>): Promise<any> {
    const r: any = await this.client.callTool({ name, arguments: args });
    const data = JSON.parse(r.content?.[0]?.text ?? "{}");
    if (r.isError) throw new Error(data.error ?? "INTERACTIVE_CLI_ERROR");
    return data;
  }

  /** Set when the stdio pipe to interactive-cli-mcp is gone, i.e. that process exited. */
  closed = false;

  async launch(spec: PiLaunchSpec) {
    runtimeNode();
    this.client.onclose = () => {
      this.closed = true;
      forgetExitedChild(STATE, this.transport.registration);
    };
    await this.client.connect(this.transport);
    runtimeNode();
    this.ptyId = (await this.call("spawn", { command: spec.piCommand, cwd: spec.cwd, waitMs: 500 })).sessionId;
  }

  get pid() {
    return this.transport.pid;
  }

  submit = (turnId: string) => this.call("send_input", { sessionId: this.ptyId, text: `/jaxon-submit ${turnId}`, waitMs: 200 });
  type = (text: string) => this.call("send_input", { sessionId: this.ptyId, text, waitMs: 200 });
  keys = (keys: string[]) => this.call("send_keys", { sessionId: this.ptyId, keys, waitMs: 200 });
  screen = () => this.call("get_screen", { sessionId: this.ptyId, waitMs: 0 });

  /** Lets Pi flush OAuth writes before the PTY is forcibly closed. */
  async gracefulTerminate(timeoutMs = 5_000) {
    await this.type("/quit").catch(() => {});
    for (const end = Date.now() + timeoutMs; Date.now() < end; ) {
      const screen = await this.screen().catch(() => null);
      if (screen && !screen.alive) break;
      if (this.closed) break;
      await new Promise((r) => setTimeout(r, 100));
    }
    await this.terminate();
  }

  /** Closes the PTY, then the stdio pipe, so both Pi and interactive-cli-mcp exit. */
  async terminate() {
    await this.call("close", { sessionId: this.ptyId }).catch(() => {});
    await this.client.close().catch(() => {});
    forgetExitedChild(STATE, this.transport.registration);
  }
}
