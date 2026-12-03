import { buildLaunchSpec, type PiLaunchSpec } from "../environment/pi-launch-spec.ts";
import type { NativeCliSourceAdapter } from "../native-cli/contract.ts";
import { registeredNativeCliSources, type NativeCliRegistration } from "../native-cli/registry.ts";
import { fail } from "../ops/errors.ts";
import { PiTerminalHost } from "../pi-host/interactive-client.ts";
import { sessionSourceKind, type SessionSourceKind, type SourceSelection } from "./source-kind.ts";

interface PiSessionRoute {
  readonly kind: "pi";
  launchSpec: typeof buildLaunchSpec;
  createHost(spec: PiLaunchSpec): PiTerminalHost;
}

export type SessionSourceRoute = PiSessionRoute | NativeCliSourceAdapter;

const piRoute: PiSessionRoute = Object.freeze({
  kind: "pi",
  launchSpec: buildLaunchSpec,
  createHost: (spec: PiLaunchSpec) => new PiTerminalHost(spec),
});

export class SessionSourceRouter {
  private readonly routes = new Map<SessionSourceKind, SessionSourceRoute>([[piRoute.kind, piRoute]]);

  constructor(options?: NativeCliRegistration) {
    for (const route of registeredNativeCliSources(options).values()) this.routes.set(route.kind, route);
  }

  resolve(selection: SourceSelection | null | undefined): SessionSourceRoute {
    const kind = sessionSourceKind(selection);
    const route = kind === undefined ? undefined : this.routes.get(kind);
    return route ?? fail("BACKEND_UNAVAILABLE");
  }

  requirePi(selection: SourceSelection | null | undefined): PiSessionRoute {
    const route = this.resolve(selection);
    if (route.kind !== "pi") return fail("BACKEND_UNAVAILABLE");
    return route;
  }
}
