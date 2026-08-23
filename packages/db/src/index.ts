export * from "./schema.js";
export { openDatabase, nowIso, type DB, type DbHandle } from "./client.js";
export { createStateMachineStore } from "./state-machine-store.js";
export { TaskRepository, type TaskRow, type NewTask } from "./task-repo.js";
export { ObservabilityRepo } from "./observability.js";
export { UserRepo, OAuthConnectionRepo, type UserRow } from "./users.js";
export { CampaignRepository, type CampaignRow, type NewCampaignInput } from "./campaigns.js";

/** Convenience container wiring all repositories to one database handle. */
import type { DbHandle } from "./client.js";
import { TaskRepository } from "./task-repo.js";
import { ObservabilityRepo } from "./observability.js";
import { UserRepo, OAuthConnectionRepo } from "./users.js";
import { CampaignRepository } from "./campaigns.js";
import { StateMachineService } from "@amolos/core";
import { createStateMachineStore } from "./state-machine-store.js";

export interface Repos {
  handle: DbHandle;
  tasks: TaskRepository;
  events: ObservabilityRepo;
  users: UserRepo;
  oauth: OAuthConnectionRepo;
  campaigns: CampaignRepository;
  stateMachine: StateMachineService;
}

export function createRepos(handle: DbHandle): Repos {
  const events = new ObservabilityRepo(handle.db);
  const tasks = new TaskRepository(handle);
  return {
    handle,
    tasks,
    events,
    users: new UserRepo(handle.db),
    oauth: new OAuthConnectionRepo(handle.db),
    campaigns: new CampaignRepository(handle.db, tasks, events),
    stateMachine: new StateMachineService(createStateMachineStore(handle.db)),
  };
}
