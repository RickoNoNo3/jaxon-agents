import { createHash, randomUUID } from 'node:crypto';

export const OBSERVATION_DAY_MS = 86_400_000;
export const OBSERVATION_TRANSPORT_KEY = 'jaxon/observation';
export const observationRequestDay = (id: string) => Number(/^(\d+)-(?:[\da-f-]{36}|[\da-f]{64})$/.exec(id)?.[1]);
export const newObservationRequest = () => `${Math.floor(Date.now() / OBSERVATION_DAY_MS)}-${randomUUID()}`;

export function observationTransportRequests() {
  const ids = new Map<string | number, string>();
  return (id: string | number) => {
    let request = ids.get(id);
    if (!request) ids.set(id, request = newObservationRequest());
    return request;
  };
}

export function bridgedObservationRequest(caller: string, token: unknown) {
  if (typeof token !== 'string') return undefined;
  const day = observationRequestDay(token);
  if (Number.isSafeInteger(day) && day >= 0 && day <= Math.floor(Date.now() / OBSERVATION_DAY_MS))
    return `${day}-${createHash('sha256').update(JSON.stringify([caller, token])).digest('hex')}`;
}
