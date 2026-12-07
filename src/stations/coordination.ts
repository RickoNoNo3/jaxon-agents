import { z } from 'zod';

export const stationModes = ['command', 'supervision', 'advice'] as const;
export const cuePermissions = ['active_only', 'wake_existing', 'wake_or_create'] as const;
export const coordinationPriorities = ['master_first', 'equal'] as const;
export const dispatchBoundaries = ['enforce', 'warn', 'off'] as const;
export const agentActivities = ['proactive', 'responsive', 'reserved'] as const;
export const stationMode = z.enum(stationModes);
export const creationMode = z.enum([...stationModes, 'custom']);
export const coordination = z.strictObject({
  cue_hop_limit: z.number().int().min(0).max(32),
  cue_permission: z.enum(cuePermissions),
  coordination_priority: z.enum(coordinationPriorities),
  dispatch_boundary: z.enum(dispatchBoundaries),
  agent_activity: z.enum(agentActivities),
});
export const coordinationPatch = coordination.partial();
export const coordinationFields = {
  coordination,
  creation_mode: creationMode,
  coordination_version: z.number().int().positive(),
  coordination_source: z.enum(['explicit', 'migrated_default']),
};
export type StationMode = z.infer<typeof stationMode>;
export type Coordination = z.infer<typeof coordination>;
export type CoordinationSettings = z.infer<z.ZodObject<typeof coordinationFields>>;
export type CoordinationReservation = { version: number; settings: Coordination };
export const modeDefaults: Record<StationMode, Readonly<Coordination>> = {
  command: { cue_hop_limit: 2, cue_permission: 'active_only', coordination_priority: 'master_first', dispatch_boundary: 'off', agent_activity: 'responsive' },
  supervision: { cue_hop_limit: 5, cue_permission: 'wake_or_create', coordination_priority: 'master_first', dispatch_boundary: 'enforce', agent_activity: 'proactive' },
  advice: { cue_hop_limit: 8, cue_permission: 'wake_or_create', coordination_priority: 'equal', dispatch_boundary: 'warn', agent_activity: 'proactive' },
};
