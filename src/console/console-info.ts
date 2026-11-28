// The console address projection shared by the MCP resource `jaxon://console` and the
// `jaxon-agents console --json` CLI output (PLAN §20.2). It never contains credentials.

export interface ConsoleInfo {
  console_url: string;
  port: number;
  bind: string;
  pages: { overview: string; stations: string; station: string; connections: string };
  mode: string;
  version: string;
  daemon_instance: string | null;
}

export const consolePages: ConsoleInfo["pages"] = {
  overview: "/", stations: "/stations", station: "/stations/{station_id}", connections: "/connections",
};

export function consoleInfoFrom(status: any, fallbackUrl = "http://127.0.0.1:7391"): ConsoleInfo {
  const raw = typeof status?.console_url === "string" && status.console_url ? status.console_url : fallbackUrl;
  const base = raw.replace(/\/+$/, "");
  let parsed: URL;
  try { parsed = new URL(base); } catch { parsed = new URL("http://127.0.0.1:7391"); }
  const port = Number.isInteger(status?.port) ? status.port : Number(parsed.port || 80);
  const bind = typeof status?.bind === "string" && status.bind ? status.bind : (parsed.hostname || "127.0.0.1");
  return {
    console_url: base + "/",
    port,
    bind,
    pages: consolePages,
    mode: typeof status?.mode === "string" ? status.mode : "source",
    version: String(status?.version ?? ""),
    daemon_instance: typeof status?.daemon_instance === "string" ? status.daemon_instance : null,
  };
}

export function consoleUrl(info: ConsoleInfo, page: string) {
  return info.console_url.replace(/\/$/, "") + page;
}
