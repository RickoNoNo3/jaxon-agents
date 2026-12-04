/** Fixed English console copy supplied for the 0.7.2 Clerk settings contract. */
export const CLERK_COPY = {
  intro: "JaXon's clerk is a built-in helper model that checks instructions sent to member agents and writes short session activity labels.",
  model: {
    inherited: "Uses JaXon's active connection and model.",
    connection: "Credentials used when Clerk runs separately from JaXon.",
    model: "Lightweight model used to check agent instructions and write activity labels.",
  },
  dispatch: {
    on: "Checks dispatches before delivery and rejects instructions that tell a member how to do its work.",
    off: "Skips work-style checks on files, methods, structure, or length; blocked terms, schemas, auth, and capacity gates still reject invalid dispatches.",
    banner: "Instructions dictating how members work (files, methods, structure, or length) are no longer blocked; blocked terms and other gates still apply.",
  },
  continuity: {
    on: "Flags when a session's context is full or off-topic without blocking dispatches.",
    off: "Disables session-fit checks and warnings for long or off-topic conversations.",
    banner: "You will not be warned when a session's history may be a poor fit for a new goal.",
  },
  topics: {
    on: "Generates short activity labels (topics) for active and recent sessions.",
    off: "Stops generating activity labels; activity views show raw status text instead.",
    backgroundOn: "Pre-generates activity labels on a schedule even when no one has the console open.",
    backgroundOff: "Generates activity labels only when an activity view is opened.",
    backgroundDisabled: "Disabled while Topics is off; your preference is saved and resumes when turned back on.",
  },
  redundancyTolerance: "Advisory only. Controls how early you are warned to start a fresh session as context grows; never blocks or closes sessions.",
  loosenedAfterAdvice: "You relaxed how soon this role starts a fresh session within ten minutes of a replace advice.",
} as const;
