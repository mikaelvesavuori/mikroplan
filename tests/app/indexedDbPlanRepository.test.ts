import "fake-indexeddb/auto";
import { describe, expect, it } from "vitest";
import { IndexedDbPlanRepository } from "../../app/repositories/IndexedDbPlanRepository.js";
import { addCard, createDefaultWorkspace, getBoardColumns } from "../../shared/plan.js";

describe("IndexedDbPlanRepository", () => {
  it("saves and loads the workspace", async () => {
    const repository = new IndexedDbPlanRepository();
    let workspace = createDefaultWorkspace({ now: "2026-05-14T10:00:00.000Z" });
    const column = getBoardColumns(workspace, workspace.activeBoardId)[0];
    workspace = addCard(workspace, {
      boardId: workspace.activeBoardId,
      columnId: column.id,
      title: "Keep it local",
    });

    await repository.save(workspace);
    const loaded = await repository.load();

    expect(loaded?.cards.map((card) => card.title)).toEqual(["Keep it local"]);
  });
});
