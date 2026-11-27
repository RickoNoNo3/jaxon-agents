export class OpError extends Error {
  code: string;
  details: Record<string, unknown>;
  constructor(code: string, message = code, details: Record<string, unknown> = {}) {
    super(message);
    this.name = "OpError";
    this.code = code;
    this.details = details;
  }
  toJSON() {
    return { code: this.code, message: this.message, ...this.details };
  }
}

export const fail = (code: string, detail = "", details: Record<string, unknown> = {}): never => {
  throw new OpError(code, detail ? `${code}: ${detail}` : code, details);
};

export const errorData = (e: unknown) =>
  e instanceof OpError ? e.toJSON() : { code: "INTERNAL_ERROR", message: e instanceof Error ? e.message : String(e) };
