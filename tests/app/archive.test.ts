import { describe, expect, it } from "vitest";
import { createWorkspaceArchive, importWorkspaceArchive } from "../../app/archive.js";
import {
  addAsset,
  addCard,
  createDefaultWorkspace,
  getBoardColumns,
  updateCard,
} from "../../shared/plan.js";

describe("workspace archives", () => {
  it("round-trips workspace assets through a ZIP archive", async () => {
    let workspace = createDefaultWorkspace({ now: "2026-05-14T10:00:00.000Z" });
    const [todo] = getBoardColumns(workspace, workspace.activeBoardId);
    workspace = addCard(workspace, {
      boardId: workspace.activeBoardId,
      columnId: todo.id,
      now: "2026-05-14T10:01:00.000Z",
      title: "Visual task",
    });
    workspace = addAsset(workspace, {
      dataUrl: "data:image/png;base64,aGVsbG8=",
      mimeType: "image/png",
      name: "cover.png",
      now: "2026-05-14T10:02:00.000Z",
      size: 5,
      thumbnailDataUrl: "data:image/jpeg;base64,dGh1bWI=",
      thumbnailMimeType: "image/jpeg",
      thumbnailSize: 5,
    });

    workspace = updateCard(workspace, workspace.cards[0].id, {
      coverAssetId: workspace.assets[0].id,
      now: "2026-05-14T10:03:00.000Z",
    });

    const archive = await createWorkspaceArchive(workspace);
    const imported = await importWorkspaceArchive(
      new File([archive], "mikroplan-archive.zip", { type: "application/zip" }),
    );

    expect(imported.assets[0].dataUrl).toBe("data:image/png;base64,aGVsbG8=");
    expect(imported.assets[0].thumbnailDataUrl).toBe("data:image/jpeg;base64,dGh1bWI=");
    expect(imported.cards[0].coverAssetId).toBe(imported.assets[0].id);
  });
});
