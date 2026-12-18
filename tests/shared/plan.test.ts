import { describe, expect, it } from "vitest";
import {
  addAsset,
  addBoard,
  addCard,
  addCardComment,
  addChecklistItem,
  addColumn,
  addImportedWorkspace,
  addLabel,
  addMember,
  archiveColumn,
  createDefaultWorkspace,
  exportWorkspace,
  getBoardColumns,
  getColumnCards,
  importWorkspace,
  moveCard,
  moveColumn,
  removeChecklistItem,
  removeLabel,
  removeMember,
  standardColumnTitles,
  updateCard,
} from "../../shared/plan.js";

describe("MikroPlan board model", () => {
  it("creates a default board with Do, Doing, and Done", () => {
    const workspace = createDefaultWorkspace({ now: "2026-05-14T10:00:00.000Z" });
    const columns = getBoardColumns(workspace, workspace.activeBoardId);

    expect(columns.map((column) => column.title)).toEqual([...standardColumnTitles]);
  });

  it("moves cards across columns and keeps stable order", () => {
    let workspace = createDefaultWorkspace({ now: "2026-05-14T10:00:00.000Z" });
    const [todo, doing] = getBoardColumns(workspace, workspace.activeBoardId);
    workspace = addCard(workspace, {
      boardId: workspace.activeBoardId,
      columnId: todo.id,
      now: "2026-05-14T10:01:00.000Z",
      title: "Write spec",
    });
    workspace = addCard(workspace, {
      boardId: workspace.activeBoardId,
      columnId: todo.id,
      now: "2026-05-14T10:02:00.000Z",
      title: "Build board",
    });

    const [firstCard] = getColumnCards(workspace, todo.id);
    workspace = moveCard(workspace, firstCard.id, doing.id, 0, "2026-05-14T10:03:00.000Z");

    expect(getColumnCards(workspace, todo.id).map((card) => card.title)).toEqual(["Build board"]);
    expect(getColumnCards(workspace, doing.id).map((card) => card.title)).toEqual(["Write spec"]);
  });

  it("reorders columns inside a board", () => {
    let workspace = createDefaultWorkspace({ now: "2026-05-14T10:00:00.000Z" });
    const done = getBoardColumns(workspace, workspace.activeBoardId)[2];

    workspace = moveColumn(workspace, done.id, 0, "2026-05-14T10:03:00.000Z");

    expect(
      getBoardColumns(workspace, workspace.activeBoardId).map((column) => column.title),
    ).toEqual(["Done", "Do", "Doing"]);
  });

  it("imports exported workspaces", () => {
    let workspace = createDefaultWorkspace({ now: "2026-05-14T10:00:00.000Z" });
    workspace = addBoard(workspace, { name: "Launch", now: "2026-05-14T10:01:00.000Z" });
    workspace = addColumn(workspace, {
      boardId: workspace.activeBoardId,
      now: "2026-05-14T10:02:00.000Z",
      title: "Review",
    });

    const imported = importWorkspace(exportWorkspace(workspace));

    expect(imported.boards.map((board) => board.name)).toContain("Launch");
    expect(
      getBoardColumns(imported, imported.activeBoardId).map((column) => column.title),
    ).toContain("Review");
  });

  it("rejects imports that are not workspace backups", () => {
    expect(() => importWorkspace(JSON.stringify({ foo: 1 }))).toThrow(
      "Workspace data must include at least one board.",
    );
    expect(() => importWorkspace(JSON.stringify(42))).toThrow("Workspace data must be an object.");
  });

  it("falls back to a safe color for invalid label colors", () => {
    const workspace = createDefaultWorkspace({ now: "2026-05-14T10:00:00.000Z" });
    const [board] = workspace.boards;
    const malicious = {
      ...workspace,
      labels: [
        {
          boardId: board.id,
          color: "red;position:fixed;inset:0;background:url(https://evil.example)",
          id: "label_test",
          name: "Injected",
        },
      ],
    };

    const normalized = importWorkspace(JSON.stringify(malicious));

    expect(normalized.labels[0]?.color).toBe("#1665d8");
  });

  it("adds imported workspaces as new boards", () => {
    const workspace = createDefaultWorkspace({
      name: "Current",
      now: "2026-05-14T10:00:00.000Z",
    });
    let imported = createDefaultWorkspace({
      name: "Product Launch",
      now: "2026-05-14T11:00:00.000Z",
    });
    const [importColumn] = getBoardColumns(imported, imported.activeBoardId);
    imported = addMember(imported, { email: "mikael@example.com", name: "Mikael" });
    imported = addLabel(imported, { boardId: imported.activeBoardId, name: "Launch" });
    imported = addCard(imported, {
      boardId: imported.activeBoardId,
      columnId: importColumn.id,
      now: "2026-05-14T11:01:00.000Z",
      title: "Ship demo",
    });
    imported = updateCard(imported, imported.cards[0].id, {
      assigneeIds: [imported.members[0].id],
      labelIds: [imported.labels.at(-1)!.id],
      now: "2026-05-14T11:02:00.000Z",
    });

    const merged = addImportedWorkspace(workspace, imported, {
      now: "2026-05-14T12:00:00.000Z",
    });

    expect(merged.boards.map((board) => board.name)).toEqual(["Current", "Product Launch"]);
    expect(merged.activeBoardId).not.toBe(workspace.activeBoardId);
    expect(getBoardColumns(merged, workspace.activeBoardId).map((column) => column.title)).toEqual([
      ...standardColumnTitles,
    ]);
    expect(merged.cards.map((card) => card.title)).toEqual(["Ship demo"]);
    expect(merged.cards[0].boardId).toBe(merged.activeBoardId);
    expect(merged.cards[0].id).not.toBe(imported.cards[0].id);
    expect(merged.cards[0].assigneeIds).toEqual([merged.members[0].id]);
    expect(merged.cards[0].labelIds[0]).not.toBe(imported.labels.at(-1)!.id);
  });

  it("keeps JSON data exports free of image payloads", () => {
    let workspace = createDefaultWorkspace({ now: "2026-05-14T10:00:00.000Z" });
    const [todo] = getBoardColumns(workspace, workspace.activeBoardId);
    workspace = addCard(workspace, {
      boardId: workspace.activeBoardId,
      columnId: todo.id,
      now: "2026-05-14T10:01:00.000Z",
      title: "Image task",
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
    });

    const exported = importWorkspace(exportWorkspace(workspace));

    expect(exported.assets).toEqual([]);
    expect(exported.cards[0].coverAssetId).toBeNull();
  });

  it("adds comments to cards", () => {
    let workspace = createDefaultWorkspace({ now: "2026-05-14T10:00:00.000Z" });
    const [todo] = getBoardColumns(workspace, workspace.activeBoardId);
    workspace = addCard(workspace, {
      boardId: workspace.activeBoardId,
      columnId: todo.id,
      now: "2026-05-14T10:01:00.000Z",
      title: "Discuss",
    });

    workspace = addCardComment(workspace, {
      cardId: workspace.cards[0].id,
      now: "2026-05-14T10:02:00.000Z",
      text: "Looks good.",
    });

    expect(workspace.cards[0].comments).toHaveLength(1);
    expect(workspace.cards[0].comments[0].text).toBe("Looks good.");
  });

  it("keeps assigned people on cards", () => {
    let workspace = createDefaultWorkspace({ now: "2026-05-14T10:00:00.000Z" });
    const [todo] = getBoardColumns(workspace, workspace.activeBoardId);
    workspace = addCard(workspace, {
      boardId: workspace.activeBoardId,
      columnId: todo.id,
      now: "2026-05-14T10:01:00.000Z",
      title: "Invite reviewer",
    });
    workspace = addMember(workspace, { name: "Mikael" });

    const [card] = getColumnCards(workspace, todo.id);
    const [member] = workspace.members;
    workspace = updateCard(workspace, card.id, { assigneeIds: [member.id] });

    expect(getColumnCards(workspace, todo.id)[0].assigneeIds).toEqual([member.id]);
  });

  it("removes labels from the workspace and assigned cards", () => {
    let workspace = createDefaultWorkspace({ now: "2026-05-14T10:00:00.000Z" });
    const [todo] = getBoardColumns(workspace, workspace.activeBoardId);
    workspace = addCard(workspace, {
      boardId: workspace.activeBoardId,
      columnId: todo.id,
      now: "2026-05-14T10:01:00.000Z",
      title: "Labelled",
    });
    workspace = addLabel(workspace, { boardId: workspace.activeBoardId, name: "Blocked" });

    const label = workspace.labels.find((entry) => entry.name === "Blocked");
    expect(label).toBeDefined();

    workspace = updateCard(workspace, workspace.cards[0].id, { labelIds: [label!.id] });
    workspace = removeLabel(workspace, label!.id, "2026-05-14T10:02:00.000Z");

    expect(workspace.labels.map((entry) => entry.id)).not.toContain(label!.id);
    expect(workspace.cards[0].labelIds).toEqual([]);
  });

  it("removes people from the workspace and assigned cards", () => {
    let workspace = createDefaultWorkspace({ now: "2026-05-14T10:00:00.000Z" });
    const [todo] = getBoardColumns(workspace, workspace.activeBoardId);
    workspace = addCard(workspace, {
      boardId: workspace.activeBoardId,
      columnId: todo.id,
      now: "2026-05-14T10:01:00.000Z",
      title: "Assigned",
    });
    workspace = addMember(workspace, { name: "Sam" });

    const [member] = workspace.members;
    workspace = updateCard(workspace, workspace.cards[0].id, { assigneeIds: [member.id] });
    workspace = removeMember(workspace, member.id, "2026-05-14T10:02:00.000Z");

    expect(workspace.members).toEqual([]);
    expect(workspace.cards[0].assigneeIds).toEqual([]);
  });

  it("removes checklist items from cards", () => {
    let workspace = createDefaultWorkspace({ now: "2026-05-14T10:00:00.000Z" });
    const [todo] = getBoardColumns(workspace, workspace.activeBoardId);
    workspace = addCard(workspace, {
      boardId: workspace.activeBoardId,
      columnId: todo.id,
      now: "2026-05-14T10:01:00.000Z",
      title: "Checklist",
    });
    workspace = addChecklistItem(workspace, {
      cardId: workspace.cards[0].id,
      now: "2026-05-14T10:02:00.000Z",
      text: "First",
    });
    workspace = addChecklistItem(workspace, {
      cardId: workspace.cards[0].id,
      now: "2026-05-14T10:03:00.000Z",
      text: "Second",
    });

    workspace = removeChecklistItem(workspace, {
      cardId: workspace.cards[0].id,
      itemId: workspace.cards[0].checklist[0].id,
      now: "2026-05-14T10:04:00.000Z",
    });

    expect(workspace.cards[0].checklist.map((item) => item.text)).toEqual(["Second"]);
    expect(workspace.cards[0].checklist[0].orderIndex).toBe(0);
  });

  it("archives cards when a column is archived", () => {
    let workspace = createDefaultWorkspace({ now: "2026-05-14T10:00:00.000Z" });
    const [todo] = getBoardColumns(workspace, workspace.activeBoardId);
    workspace = addCard(workspace, {
      boardId: workspace.activeBoardId,
      columnId: todo.id,
      now: "2026-05-14T10:01:00.000Z",
      title: "First",
    });
    workspace = addCard(workspace, {
      boardId: workspace.activeBoardId,
      columnId: todo.id,
      now: "2026-05-14T10:02:00.000Z",
      title: "Second",
    });

    workspace = archiveColumn(workspace, {
      columnId: todo.id,
      now: "2026-05-14T10:03:00.000Z",
    });

    expect(
      getBoardColumns(workspace, workspace.activeBoardId).map((column) => column.id),
    ).not.toContain(todo.id);
    expect(getColumnCards(workspace, todo.id)).toEqual([]);
    expect(
      getColumnCards(workspace, todo.id, { includeArchived: true }).every((card) => card.archived),
    ).toBe(true);
  });
});
