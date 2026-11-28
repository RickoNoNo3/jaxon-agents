export const sessionSwitchKey = "jaxonSessionSwitch";
export const sessionSwitchValues = ["strictly_eager", "eager", "balanced", "conservative"] as const;
export type SessionSwitch = typeof sessionSwitchValues[number];
export const defaultSessionSwitch: SessionSwitch = "balanced";

export function isSessionSwitch(value: unknown): value is SessionSwitch {
  return sessionSwitchValues.some(choice => choice === value);
}
