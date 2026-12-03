import { z } from "zod";
import { dispatchFields, dispatchLimitsSchema, dispatchReferenceSchema } from "../dispatch/envelope.ts";
import { dispatchOperation, operationDefs, operationSchema } from "./catalog.ts";

// These validators and their field order are used only to match historical request digests.
const ref = dispatchReferenceSchema(/^[A-Za-z0-9_-]+(?:@\d{1,15})?$/);
const retiredDispatchFields = {
  user_mandates: dispatchFields.user_mandates,
  refs: z.array(ref).max(12).optional(),
  done_when: z.array(z.string().refine(value => Array.from(value).length <= 160)).max(6).optional(),
  limits: dispatchLimitsSchema(ref).optional(),
};

export function parseRetiredDispatch(name: string, params: unknown) {
  const def = operationDefs.find(row => row.name === name);
  if (!def || !dispatchOperation(name)) return;
  const schema = Object.fromEntries(Object.entries(def.schema).flatMap(([key, value]) =>
    key === "user_mandates" ? Object.entries(retiredDispatchFields) : key === "refs" || key === "limits" ? [] : [[key, value]]));
  const parsed = operationSchema({ name, schema }).safeParse(params);
  if (parsed.success) return parsed.data as Record<string, unknown>;
}
