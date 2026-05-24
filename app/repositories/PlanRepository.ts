import type { PlanWorkspace } from "../../shared/plan.js";

export interface PlanRepository {
  load(): Promise<PlanWorkspace | null>;
  save(workspace: PlanWorkspace): Promise<void>;
}
