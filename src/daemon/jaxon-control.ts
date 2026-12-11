import type { OperationsCore } from "../ops/core.ts";
import { fail } from "../ops/errors.ts";

export function jaxonControl(
  ops: OperationsCore,
  surface: ReturnType<OperationsCore["promiseSurface"]>,
  credentials: Parameters<OperationsCore["supervisor"]["jaxonIdentity"]>[0],
  name: string,
  params: unknown,
) {
  const identity = ops.supervisor.jaxonIdentity(credentials);
  if (params != null && (typeof params !== "object" || Array.isArray(params))) return fail("INVALID_ARGUMENT");
  const args = (params ?? {}) as Record<string, unknown>;
  return surface.executeJaXon(identity, name, args);
}
