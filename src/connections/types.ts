export type Actor = "agent" | "human";
export type ConnectionStatus = "active" | "expired";
export type LoginMethod = "oauth" | "api_key";

export interface ConnectionMeta {
  connection_id: string;
  label: string;
  provider: string;
  method: LoginMethod;
  protocol?: "openai" | "anthropic" | "google";
  base_url?: string;
  model_id?: string;
  model_candidates?: string[];
  status: ConnectionStatus;
  generation: number;
  created_at: number;
  updated_at: number;
  last_check?: { result: "ready" | "not_ready" | "invalid"; at: number; detail?: string };
}

export interface LoginPrompt {
  id: string;
  type: "text" | "secret" | "select" | "manual_code";
  message: string;
  placeholder?: string;
  options?: Array<{ id: string; label: string; description?: string }>;
}

export interface LoginFlowView {
  flow_id: string;
  kind: "create" | "relogin";
  connection_id?: string;
  provider: string;
  method: LoginMethod;
  protocol?: "openai" | "anthropic" | "google";
  base_url?: string;
  model_id?: string;
  model_candidates?: string[];
  label: string;
  status: "running" | "succeeded" | "failed" | "cancelled" | "timed_out";
  events: Array<{ at: number; type: string; [key: string]: unknown }>;
  prompts: LoginPrompt[];
  error?: string;
  error_code?: string;
  error_port?: number;
  retryable?: boolean;
  created_at: number;
}
