import * as http from "node:http";
import type { AddressInfo, Socket } from "node:net";

/**
 * §10.1 source-capability verification, endpoint half.
 *
 * The product never decides on its own whether the harness behind a source retries
 * transient transport failures (§10.1 "来源能力准入"): that behaviour belongs to the
 * harness and is only accepted after an isolated two-phase verification. This module
 * is the controlled endpoint of that verification. It speaks the wire protocol the
 * configured source speaks, so a real harness run can be pointed at it with no code
 * path of its own, and it can produce exactly the two failures §10.1 admits.
 *
 * The endpoint reserves a loopback port but does **not** listen until it is told to.
 * A client that connects while nothing listens gets a real connection refusal from the
 * operating system — that is the connection-establishment failure of phase one, and the
 * failed connection never reaches this process at all. Phase two needs the opposite: the
 * endpoint accepts the stream, sends real model data, and then interrupts it.
 */

/** Wire protocols this endpoint can produce, and therefore the only ones a probe can verify. */
export type ProbeProtocol = "openai-completions" | "openai-responses" | "anthropic-messages" | "google-generative-ai";

const PROBE_PROTOCOLS: readonly ProbeProtocol[] = ["openai-completions", "openai-responses", "anthropic-messages", "google-generative-ai"];

export function isProbeProtocol(api: string): api is ProbeProtocol {
  return PROBE_PROTOCOLS.some((candidate) => candidate === api);
}

/** The two failures §10.1 verifies separately. */
export type ProbeFault = "establishment" | "mid_stream";

/**
 * Model data this endpoint streams before an interruption. It is ordinary generated
 * text, so the client has to parse a real model-data event for the phase to count —
 * headers, handshakes, `start`, empty events and heartbeats are not model data.
 */
export const PROBE_MODEL_DATA = "READY";

/**
 * Time between the first real model-data event and the interruption. A break in the
 * same tick as the write can reset the connection before the client reads the event,
 * which would verify the wrong failure: the endpoint gives the event time to land.
 */
const HOLD_MS = 150;

export interface ProbeEndpoint {
  /** Loopback base URL to declare as the provider endpoint for one probe run. */
  readonly baseUrl: string;
  /**
   * Starts accepting connections. Until this is called the port is closed and every
   * connection is refused by the operating system, which is how the probe produces a
   * real connection-establishment failure rather than a broken HTTP exchange.
   */
  listen(): Promise<void>;
  /** Requests the client actually reached; a refused connection is never counted. */
  requests(): number;
  /** Releases the port and every socket; safe to call more than once. */
  close(): Promise<void>;
}

const sseHeaders = () => ({
  "content-type": "text/event-stream",
  "cache-control": "no-cache",
  connection: "keep-alive",
});

const chunk = (res: http.ServerResponse, data: unknown) => res.write(`data: ${JSON.stringify(data)}\n\n`);
const event = (res: http.ServerResponse, name: string, data: unknown) =>
  res.write(`event: ${name}\ndata: ${JSON.stringify(data)}\n\n`);

const openAiCompletions = (model: string) => {
  const base = { id: "chatcmpl-jaxon-probe", object: "chat.completion.chunk", created: Math.floor(Date.now() / 1000), model };
  return {
    start(res: http.ServerResponse) {
      res.writeHead(200, sseHeaders());
      chunk(res, { ...base, choices: [{ index: 0, delta: { role: "assistant", content: "" }, finish_reason: null }] });
      chunk(res, { ...base, choices: [{ index: 0, delta: { content: PROBE_MODEL_DATA }, finish_reason: null }] });
    },
    finish(res: http.ServerResponse) {
      chunk(res, { ...base, choices: [{ index: 0, delta: { content: "." }, finish_reason: null }] });
      chunk(res, { ...base, choices: [{ index: 0, delta: {}, finish_reason: "stop" }] });
      res.write("data: [DONE]\n\n");
      res.end();
    },
  };
};

const openAiResponses = (model: string) => {
  const response = { id: "resp_jaxon_probe", object: "response", model };
  const item = { id: "msg_jaxon_probe", type: "message", role: "assistant" };
  const delta = (res: http.ServerResponse, value: string) => event(res, "response.output_text.delta", {
    type: "response.output_text.delta", item_id: item.id, output_index: 0, content_index: 0, delta: value,
  });
  return {
    start(res: http.ServerResponse) {
      res.writeHead(200, sseHeaders());
      event(res, "response.created", { type: "response.created", response: { ...response, status: "in_progress", output: [] } });
      event(res, "response.output_item.added", { type: "response.output_item.added", output_index: 0,
        item: { ...item, status: "in_progress", content: [] } });
      delta(res, PROBE_MODEL_DATA);
    },
    finish(res: http.ServerResponse) {
      delta(res, ".");
      const completed = { ...item, status: "completed", content: [{ type: "output_text", text: `${PROBE_MODEL_DATA}.`, annotations: [] }] };
      event(res, "response.output_item.done", { type: "response.output_item.done", output_index: 0, item: completed });
      event(res, "response.completed", { type: "response.completed", response: { ...response, status: "completed", output: [completed],
        usage: { input_tokens: 1, output_tokens: 2, total_tokens: 3 } } });
      res.end();
    },
  };
};

const anthropicMessages = (model: string) => ({
  start(res: http.ServerResponse) {
    res.writeHead(200, { ...sseHeaders(), "request-id": "req_jaxon_probe" });
    event(res, "message_start", { type: "message_start", message: { id: "msg_jaxon_probe", type: "message",
      role: "assistant", model, content: [], stop_reason: null, stop_sequence: null,
      usage: { input_tokens: 1, output_tokens: 1 } } });
    event(res, "content_block_start", { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } });
    event(res, "content_block_delta", { type: "content_block_delta", index: 0,
      delta: { type: "text_delta", text: PROBE_MODEL_DATA } });
  },
  finish(res: http.ServerResponse) {
    event(res, "content_block_delta", { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "." } });
    event(res, "content_block_stop", { type: "content_block_stop", index: 0 });
    event(res, "message_delta", { type: "message_delta", delta: { stop_reason: "end_turn", stop_sequence: null },
      usage: { output_tokens: 2 } });
    event(res, "message_stop", { type: "message_stop" });
    res.end();
  },
});

const googleGenerativeAi = () => ({
  start(res: http.ServerResponse) {
    res.writeHead(200, sseHeaders());
    chunk(res, { candidates: [{ content: { parts: [{ text: PROBE_MODEL_DATA }], role: "model" }, index: 0 }] });
  },
  finish(res: http.ServerResponse) {
    chunk(res, { candidates: [{ content: { parts: [{ text: "." }], role: "model" }, finishReason: "STOP", index: 0 }],
      usageMetadata: { promptTokenCount: 1, candidatesTokenCount: 2, totalTokenCount: 3 } });
    res.end();
  },
});

const scriptFor = (protocol: ProbeProtocol, model: string) => {
  if (protocol === "anthropic-messages") return anthropicMessages(model);
  if (protocol === "google-generative-ai") return googleGenerativeAi();
  if (protocol === "openai-responses") return openAiResponses(model);
  return openAiCompletions(model);
};

/**
 * Reserves an ephemeral loopback port with nothing listening on it. The caller decides
 * when the endpoint starts accepting: phase two listens immediately, phase one listens
 * only after the harness has reported the refused connection.
 */
export async function reserveProbeEndpoint(options: {
  protocol: ProbeProtocol;
  fault: ProbeFault;
  model: string;
}): Promise<ProbeEndpoint> {
  const script = scriptFor(options.protocol, options.model);
  let requests = 0;
  let accepting = false;
  const sockets = new Set<Socket>();
  const timers = new Set<NodeJS.Timeout>();

  const route = {
    "openai-completions": /\/chat\/completions$/,
    "openai-responses": /\/responses$/,
    "anthropic-messages": /\/messages$/,
    "google-generative-ai": /\/models\/[^/]+:streamGenerateContent$/,
  }[options.protocol];
  const server = http.createServer((req, res) => {
    // The request body is never read or logged: a probe must not retain provider input.
    req.resume();
    const pathname = req.url?.split("?", 1)[0] ?? "";
    if (req.method !== "POST" || !route.test(pathname)) {
      res.writeHead(404).end();
      return;
    }
    const served = ++requests;
    // A response whose socket the client already dropped must not surface as a probe error.
    res.on("error", () => {});
    let timer: NodeJS.Timeout | undefined;
    res.on("close", () => {
      if (timer === undefined) return;
      timers.delete(timer);
      clearTimeout(timer);
    });
    script.start(res);
    if (options.fault === "mid_stream" && served === 1) {
      timer = setTimeout(() => { timers.delete(timer!); timer = undefined; res.destroy(); }, HOLD_MS);
      timers.add(timer);
      return;
    }
    // Phase one serves its only request as the recovered attempt.
    script.finish(res);
  });
  server.on("connection", (socket) => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
  });

  const port = await new Promise<number>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      server.removeListener("error", reject);
      resolve((server.address() as AddressInfo).port);
    });
  });
  // The port is reserved and immediately freed: until `listen()` is called, connections
  // to it are refused by the operating system exactly as for any closed port.
  await new Promise<void>((done) => server.close(() => done()));

  let closing: Promise<void> | undefined;
  return {
    baseUrl: `http://127.0.0.1:${port}`,
    async listen() {
      if (accepting) return;
      await new Promise<void>((done, fail) => {
        server.once("error", fail);
        server.listen(port, "127.0.0.1", () => {
          server.removeListener("error", fail);
          accepting = true;
          done();
        });
      });
    },
    requests: () => requests,
    close: () => closing ??= new Promise<void>((done) => {
      for (const timer of timers) clearTimeout(timer);
      timers.clear();
      for (const socket of sockets) socket.destroy();
      sockets.clear();
      if (!accepting) return done();
      accepting = false;
      server.close(() => done());
    }),
  };
}
