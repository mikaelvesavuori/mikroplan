export const planSchemaVersion = 1;
export const standardColumnTitles = ["Do", "Doing", "Done"] as const;

export type StandardColumnTitle = (typeof standardColumnTitles)[number];

export interface PlanWorkspace {
  schemaVersion: typeof planSchemaVersion;
  activeBoardId: string;
  assets: PlanAsset[];
  boards: PlanBoard[];
  columns: PlanColumn[];
  cards: PlanCard[];
  labels: PlanLabel[];
  members: PlanMember[];
  updatedAt: string;
}

export interface PlanBoard {
  id: string;
  name: string;
  description: string;
  accent: string;
  archived: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface PlanColumn {
  id: string;
  boardId: string;
  title: string;
  orderIndex: number;
  wipLimit: number | null;
  archived: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface PlanCard {
  id: string;
  boardId: string;
  columnId: string;
  title: string;
  description: string;
  orderIndex: number;
  labelIds: string[];
  checklist: PlanChecklistItem[];
  comments: PlanCardComment[];
  coverAssetId: string | null;
  dueDate: string | null;
  assigneeIds: string[];
  archived: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface PlanChecklistItem {
  id: string;
  text: string;
  done: boolean;
  orderIndex: number;
}

export interface PlanCardComment {
  id: string;
  authorName: string;
  createdAt: string;
  text: string;
}

export interface PlanAsset {
  id: string;
  createdAt: string;
  dataUrl: string;
  mimeType: string;
  name: string;
  size: number;
  thumbnailDataUrl: string;
  thumbnailMimeType: string;
  thumbnailSize: number;
}

export interface PlanLabel {
  id: string;
  boardId: string;
  name: string;
  color: string;
}

export interface PlanMember {
  id: string;
  email: string;
  name: string;
}

export interface CreateBoardInput {
  name?: string;
  description?: string;
  accent?: string;
  now?: string;
}

export interface AddCardInput {
  boardId: string;
  columnId: string;
  title: string;
  description?: string;
  now?: string;
}

export interface UpdateCardInput {
  title?: string;
  description?: string;
  labelIds?: string[];
  dueDate?: string | null;
  assigneeIds?: string[];
  checklist?: PlanChecklistItem[];
  archived?: boolean;
  coverAssetId?: string | null;
  now?: string;
}

export interface AddColumnInput {
  boardId: string;
  title: string;
  now?: string;
}

export interface ArchiveColumnInput {
  columnId: string;
  now?: string;
}

export interface AddChecklistItemInput {
  cardId: string;
  text: string;
  now?: string;
}

export interface RemoveChecklistItemInput {
  cardId: string;
  itemId: string;
  now?: string;
}

export interface AddCardCommentInput {
  cardId: string;
  authorName?: string;
  now?: string;
  text: string;
}

export interface AddAssetInput {
  dataUrl: string;
  mimeType: string;
  name: string;
  now?: string;
  size: number;
  thumbnailDataUrl: string;
  thumbnailMimeType: string;
  thumbnailSize: number;
}

export interface AddLabelInput {
  boardId: string;
  name: string;
  color?: string;
}

export interface AddMemberInput {
  email?: string;
  name: string;
}

export interface RenameBoardInput {
  boardId: string;
  name: string;
  description?: string;
  accent?: string;
  now?: string;
}

export function createDefaultWorkspace(input: CreateBoardInput = {}): PlanWorkspace {
  const now = input.now ?? nowIso();
  const boardId = createId("board");
  const board = createBoardRecord({
    accent: input.accent,
    description: input.description,
    id: boardId,
    name: input.name ?? "MikroPlan",
    now,
  });

  return {
    activeBoardId: boardId,
    assets: [],
    boards: [board],
    cards: [],
    columns: standardColumnTitles.map((title, orderIndex) =>
      createColumnRecord({
        boardId,
        id: createId("column"),
        now,
        orderIndex,
        title,
      }),
    ),
    labels: createDefaultLabels(boardId),
    members: [],
    schemaVersion: planSchemaVersion,
    updatedAt: now,
  };
}

export function addBoard(workspace: PlanWorkspace, input: CreateBoardInput = {}): PlanWorkspace {
  const now = input.now ?? nowIso();
  const boardId = createId("board");
  const board = createBoardRecord({
    accent: input.accent,
    description: input.description,
    id: boardId,
    name: input.name ?? "Untitled board",
    now,
  });
  const columns = standardColumnTitles.map((title, orderIndex) =>
    createColumnRecord({
      boardId,
      id: createId("column"),
      now,
      orderIndex,
      title,
    }),
  );

  return touchWorkspace(
    {
      ...cloneWorkspace(workspace),
      activeBoardId: boardId,
      boards: [...workspace.boards, board],
      columns: [...workspace.columns, ...columns],
      labels: [...workspace.labels, ...createDefaultLabels(boardId)],
    },
    now,
  );
}

export function renameBoard(workspace: PlanWorkspace, input: RenameBoardInput): PlanWorkspace {
  const now = input.now ?? nowIso();
  const name = requireText(input.name, "Board name is required.");

  return touchWorkspace(
    {
      ...cloneWorkspace(workspace),
      boards: workspace.boards.map((board) =>
        board.id === input.boardId
          ? {
              ...board,
              accent: normalizeText(input.accent, board.accent),
              description: normalizeText(input.description, board.description),
              name,
              updatedAt: now,
            }
          : board,
      ),
    },
    now,
  );
}

export function addColumn(workspace: PlanWorkspace, input: AddColumnInput): PlanWorkspace {
  const now = input.now ?? nowIso();
  const title = requireText(input.title, "Column title is required.");
  const boardColumns = getBoardColumns(workspace, input.boardId, { includeArchived: true });
  const column = createColumnRecord({
    boardId: input.boardId,
    id: createId("column"),
    now,
    orderIndex: boardColumns.length,
    title,
  });

  return touchWorkspace(
    {
      ...cloneWorkspace(workspace),
      columns: [...workspace.columns, column],
    },
    now,
  );
}

export function updateColumn(
  workspace: PlanWorkspace,
  columnId: string,
  input: Partial<Pick<PlanColumn, "archived" | "title" | "wipLimit">> & { now?: string },
): PlanWorkspace {
  const now = input.now ?? nowIso();

  return touchWorkspace(
    {
      ...cloneWorkspace(workspace),
      columns: workspace.columns.map((column) =>
        column.id === columnId
          ? {
              ...column,
              archived: input.archived ?? column.archived,
              title:
                input.title === undefined
                  ? column.title
                  : requireText(input.title, "Column title is required."),
              updatedAt: now,
              wipLimit: input.wipLimit === undefined ? column.wipLimit : input.wipLimit,
            }
          : column,
      ),
    },
    now,
  );
}

export function archiveColumn(workspace: PlanWorkspace, input: ArchiveColumnInput): PlanWorkspace {
  const now = input.now ?? nowIso();
  const column = workspace.columns.find((entry) => entry.id === input.columnId);

  if (!column) {
    throw new WorkspaceDataError(`Column not found: ${input.columnId}`);
  }

  return touchWorkspace(
    {
      ...cloneWorkspace(workspace),
      cards: workspace.cards.map((card) =>
        card.columnId === input.columnId ? { ...card, archived: true, updatedAt: now } : card,
      ),
      columns: workspace.columns.map((entry) =>
        entry.id === input.columnId ? { ...entry, archived: true, updatedAt: now } : entry,
      ),
    },
    now,
  );
}

export function moveColumn(
  workspace: PlanWorkspace,
  columnId: string,
  targetIndex: number,
  now = nowIso(),
): PlanWorkspace {
  const column = workspace.columns.find((entry) => entry.id === columnId);

  if (!column) {
    throw new WorkspaceDataError(`Column not found: ${columnId}`);
  }

  const boardColumns = getBoardColumns(workspace, column.boardId, { includeArchived: false });
  const moving = boardColumns.find((entry) => entry.id === columnId);

  if (!moving) {
    throw new WorkspaceDataError(`Column is archived: ${columnId}`);
  }

  const reordered = withoutId(boardColumns, columnId);
  reordered.splice(clamp(targetIndex, 0, reordered.length), 0, moving);
  const orderById = new Map(reordered.map((entry, index) => [entry.id, index]));

  return touchWorkspace(
    {
      ...cloneWorkspace(workspace),
      columns: workspace.columns.map((entry) =>
        orderById.has(entry.id)
          ? { ...entry, orderIndex: orderById.get(entry.id)!, updatedAt: now }
          : entry,
      ),
    },
    now,
  );
}

export function addCard(workspace: PlanWorkspace, input: AddCardInput): PlanWorkspace {
  const now = input.now ?? nowIso();
  const title = requireText(input.title, "Card title is required.");
  const column = workspace.columns.find((entry) => entry.id === input.columnId);

  if (!column || column.boardId !== input.boardId) {
    throw new WorkspaceDataError("Card column does not belong to the selected board.");
  }

  const card: PlanCard = {
    archived: false,
    assigneeIds: [],
    boardId: input.boardId,
    checklist: [],
    comments: [],
    columnId: input.columnId,
    coverAssetId: null,
    createdAt: now,
    description: input.description?.trim() ?? "",
    dueDate: null,
    id: createId("card"),
    labelIds: [],
    orderIndex: getColumnCards(workspace, input.columnId, { includeArchived: true }).length,
    title,
    updatedAt: now,
  };

  return touchWorkspace(
    {
      ...cloneWorkspace(workspace),
      cards: [...workspace.cards, card],
    },
    now,
  );
}

export function updateCard(
  workspace: PlanWorkspace,
  cardId: string,
  input: UpdateCardInput,
): PlanWorkspace {
  const now = input.now ?? nowIso();

  return touchWorkspace(
    {
      ...cloneWorkspace(workspace),
      cards: workspace.cards.map((card) =>
        card.id === cardId
          ? {
              ...card,
              archived: input.archived ?? card.archived,
              assigneeIds: input.assigneeIds ? [...new Set(input.assigneeIds)] : card.assigneeIds,
              checklist: input.checklist ? normalizeChecklist(input.checklist) : card.checklist,
              coverAssetId:
                input.coverAssetId === undefined ? card.coverAssetId : input.coverAssetId,
              description:
                input.description === undefined ? card.description : input.description.trim(),
              dueDate: normalizeNullableDate(input.dueDate, card.dueDate),
              labelIds: input.labelIds ? [...new Set(input.labelIds)] : card.labelIds,
              title:
                input.title === undefined
                  ? card.title
                  : requireText(input.title, "Card title is required."),
              updatedAt: now,
            }
          : card,
      ),
    },
    now,
  );
}

export function addCardComment(
  workspace: PlanWorkspace,
  input: AddCardCommentInput,
): PlanWorkspace {
  const now = input.now ?? nowIso();
  const card = workspace.cards.find((entry) => entry.id === input.cardId);

  if (!card) {
    throw new WorkspaceDataError(`Card not found: ${input.cardId}`);
  }

  const comment: PlanCardComment = {
    authorName: input.authorName?.trim() || "You",
    createdAt: now,
    id: createId("comment"),
    text: requireText(input.text, "Comment is required."),
  };

  return touchWorkspace(
    {
      ...cloneWorkspace(workspace),
      cards: workspace.cards.map((entry) =>
        entry.id === input.cardId
          ? {
              ...entry,
              comments: [...entry.comments, comment],
              updatedAt: now,
            }
          : entry,
      ),
    },
    now,
  );
}

export function addAsset(workspace: PlanWorkspace, input: AddAssetInput): PlanWorkspace {
  const now = input.now ?? nowIso();
  const asset: PlanAsset = {
    createdAt: now,
    dataUrl: requireText(input.dataUrl, "Asset data is required."),
    id: createId("asset"),
    mimeType: requireText(input.mimeType, "Asset MIME type is required."),
    name: requireText(input.name, "Asset name is required."),
    size: Math.max(0, Math.floor(input.size)),
    thumbnailDataUrl: requireText(input.thumbnailDataUrl, "Asset thumbnail is required."),
    thumbnailMimeType: requireText(
      input.thumbnailMimeType,
      "Asset thumbnail MIME type is required.",
    ),
    thumbnailSize: Math.max(0, Math.floor(input.thumbnailSize)),
  };

  return touchWorkspace(
    {
      ...cloneWorkspace(workspace),
      assets: [...workspace.assets, asset],
    },
    now,
  );
}

export function moveCard(
  workspace: PlanWorkspace,
  cardId: string,
  targetColumnId: string,
  targetIndex: number,
  now = nowIso(),
): PlanWorkspace {
  const card = workspace.cards.find((entry) => entry.id === cardId);
  const targetColumn = workspace.columns.find((entry) => entry.id === targetColumnId);

  if (!card) {
    throw new WorkspaceDataError(`Card not found: ${cardId}`);
  }

  if (!targetColumn || targetColumn.boardId !== card.boardId) {
    throw new WorkspaceDataError("Target column does not belong to the card board.");
  }

  const sourceColumnId = card.columnId;
  const sourceCards = getColumnCards(workspace, sourceColumnId, { includeArchived: false }).filter(
    (entry) => entry.id !== cardId,
  );
  const targetCards =
    sourceColumnId === targetColumnId
      ? sourceCards
      : getColumnCards(workspace, targetColumnId, { includeArchived: false }).filter(
          (entry) => entry.id !== cardId,
        );
  const moving = { ...card, columnId: targetColumnId, updatedAt: now };

  targetCards.splice(clamp(targetIndex, 0, targetCards.length), 0, moving);

  const orderById = new Map<string, { columnId: string; orderIndex: number }>();
  for (const [index, entry] of sourceCards.entries()) {
    orderById.set(entry.id, { columnId: sourceColumnId, orderIndex: index });
  }
  for (const [index, entry] of targetCards.entries()) {
    orderById.set(entry.id, { columnId: targetColumnId, orderIndex: index });
  }
  orderById.set(cardId, {
    columnId: targetColumnId,
    orderIndex: targetCards.findIndex((entry) => entry.id === cardId),
  });

  return touchWorkspace(
    {
      ...cloneWorkspace(workspace),
      cards: workspace.cards.map((entry) => {
        const order = orderById.get(entry.id);
        return order
          ? {
              ...entry,
              columnId: order.columnId,
              orderIndex: order.orderIndex,
              updatedAt: entry.id === cardId ? now : entry.updatedAt,
            }
          : entry;
      }),
    },
    now,
  );
}

export function addChecklistItem(
  workspace: PlanWorkspace,
  input: AddChecklistItemInput,
): PlanWorkspace {
  const card = workspace.cards.find((entry) => entry.id === input.cardId);

  if (!card) {
    throw new WorkspaceDataError(`Card not found: ${input.cardId}`);
  }

  const item: PlanChecklistItem = {
    done: false,
    id: createId("check"),
    orderIndex: card.checklist.length,
    text: requireText(input.text, "Checklist item text is required."),
  };

  return updateCard(workspace, input.cardId, {
    checklist: [...card.checklist, item],
    now: input.now,
  });
}

export function removeChecklistItem(
  workspace: PlanWorkspace,
  input: RemoveChecklistItemInput,
): PlanWorkspace {
  const card = workspace.cards.find((entry) => entry.id === input.cardId);

  if (!card) {
    throw new WorkspaceDataError(`Card not found: ${input.cardId}`);
  }

  return updateCard(workspace, input.cardId, {
    checklist: card.checklist
      .filter((item) => item.id !== input.itemId)
      .map((item, orderIndex) => ({ ...item, orderIndex })),
    now: input.now,
  });
}

export function toggleChecklistItem(
  workspace: PlanWorkspace,
  cardId: string,
  itemId: string,
  now = nowIso(),
): PlanWorkspace {
  const card = workspace.cards.find((entry) => entry.id === cardId);

  if (!card) {
    throw new WorkspaceDataError(`Card not found: ${cardId}`);
  }

  return updateCard(workspace, cardId, {
    checklist: card.checklist.map((item) =>
      item.id === itemId ? { ...item, done: !item.done } : item,
    ),
    now,
  });
}

export function addLabel(workspace: PlanWorkspace, input: AddLabelInput): PlanWorkspace {
  const label: PlanLabel = {
    boardId: input.boardId,
    color: input.color?.trim() || "#1665d8",
    id: createId("label"),
    name: requireText(input.name, "Label name is required."),
  };

  return touchWorkspace(
    {
      ...cloneWorkspace(workspace),
      labels: [...workspace.labels, label],
    },
    nowIso(),
  );
}

export function removeLabel(
  workspace: PlanWorkspace,
  labelId: string,
  now = nowIso(),
): PlanWorkspace {
  return touchWorkspace(
    {
      ...cloneWorkspace(workspace),
      cards: workspace.cards.map((card) =>
        card.labelIds.includes(labelId)
          ? { ...card, labelIds: card.labelIds.filter((id) => id !== labelId), updatedAt: now }
          : card,
      ),
      labels: workspace.labels.filter((label) => label.id !== labelId),
    },
    now,
  );
}

export function addMember(workspace: PlanWorkspace, input: AddMemberInput): PlanWorkspace {
  const now = nowIso();
  const name = requireText(input.name, "Person name is required.");
  const member: PlanMember = {
    email: input.email?.trim() ?? "",
    id: createId("member"),
    name,
  };

  return touchWorkspace(
    {
      ...cloneWorkspace(workspace),
      members: [...workspace.members, member],
    },
    now,
  );
}

export function removeMember(
  workspace: PlanWorkspace,
  memberId: string,
  now = nowIso(),
): PlanWorkspace {
  return touchWorkspace(
    {
      ...cloneWorkspace(workspace),
      cards: workspace.cards.map((card) =>
        card.assigneeIds.includes(memberId)
          ? {
              ...card,
              assigneeIds: card.assigneeIds.filter((id) => id !== memberId),
              updatedAt: now,
            }
          : card,
      ),
      members: workspace.members.filter((member) => member.id !== memberId),
    },
    now,
  );
}

export function normalizeWorkspace(value: unknown): PlanWorkspace {
  if (!isObject(value)) {
    throw new WorkspaceDataError("Workspace data must be an object.");
  }

  const source = value as Partial<PlanWorkspace>;
  const workspace: PlanWorkspace = {
    activeBoardId: typeof source.activeBoardId === "string" ? source.activeBoardId : "",
    assets: Array.isArray(source.assets) ? normalizeAssets(source.assets) : [],
    boards: Array.isArray(source.boards) ? normalizeBoards(source.boards) : [],
    cards: Array.isArray(source.cards) ? normalizeCards(source.cards) : [],
    columns: Array.isArray(source.columns) ? normalizeColumns(source.columns) : [],
    labels: Array.isArray(source.labels) ? normalizeLabels(source.labels) : [],
    members: Array.isArray(source.members) ? normalizeMembers(source.members) : [],
    schemaVersion: planSchemaVersion,
    updatedAt: typeof source.updatedAt === "string" ? source.updatedAt : nowIso(),
  };

  if (workspace.boards.length === 0) {
    throw new WorkspaceDataError("Workspace data must include at least one board.");
  }

  if (!workspace.boards.some((board) => board.id === workspace.activeBoardId)) {
    workspace.activeBoardId = workspace.boards[0].id;
  }

  for (const board of workspace.boards) {
    const columns = getBoardColumns(workspace, board.id, { includeArchived: true });
    if (columns.length === 0) {
      workspace.columns.push(
        ...standardColumnTitles.map((title, orderIndex) =>
          createColumnRecord({
            boardId: board.id,
            id: createId("column"),
            now: workspace.updatedAt,
            orderIndex,
            title,
          }),
        ),
      );
    }
  }

  const assetIds = new Set(workspace.assets.map((asset) => asset.id));
  workspace.cards = workspace.cards.map((card) =>
    card.coverAssetId && !assetIds.has(card.coverAssetId) ? { ...card, coverAssetId: null } : card,
  );

  return reindexWorkspace(workspace);
}

export class WorkspaceDataError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "WorkspaceDataError";
  }
}

export function exportWorkspace(workspace: PlanWorkspace): string {
  return `${JSON.stringify(createDataExportWorkspace(workspace), null, 2)}\n`;
}

export function importWorkspace(source: string): PlanWorkspace {
  return normalizeWorkspace(JSON.parse(source));
}

export function addImportedWorkspace(
  workspace: PlanWorkspace,
  importedWorkspace: PlanWorkspace,
  input: { now?: string } = {},
): PlanWorkspace {
  const now = input.now ?? nowIso();
  const current = cloneWorkspace(workspace);
  const imported = normalizeWorkspace(importedWorkspace);
  const boardIdMap = new Map<string, string>();
  const columnIdMap = new Map<string, string>();
  const cardIdMap = new Map<string, string>();
  const labelIdMap = new Map<string, string>();
  const assetIdMap = new Map<string, string>();
  const memberIdMap = new Map<string, string>();
  const currentMemberKeys = new Map(
    current.members.flatMap((member) => {
      const keys = [memberKey(member.name)];
      if (member.email) {
        keys.push(memberKey(member.email));
      }
      return keys.map((key) => [key, member.id] as const);
    }),
  );
  const importedBoards = imported.boards.filter((board) => !board.archived);

  for (const board of importedBoards) {
    boardIdMap.set(board.id, createId("board"));
  }

  for (const member of imported.members) {
    const existingId =
      (member.email ? currentMemberKeys.get(memberKey(member.email)) : undefined) ??
      currentMemberKeys.get(memberKey(member.name));
    memberIdMap.set(member.id, existingId ?? createId("member"));
  }

  for (const column of imported.columns) {
    if (boardIdMap.has(column.boardId)) {
      columnIdMap.set(column.id, createId("column"));
    }
  }

  for (const label of imported.labels) {
    if (boardIdMap.has(label.boardId)) {
      labelIdMap.set(label.id, createId("label"));
    }
  }

  for (const asset of imported.assets) {
    assetIdMap.set(asset.id, createId("asset"));
  }

  for (const card of imported.cards) {
    if (boardIdMap.has(card.boardId) && columnIdMap.has(card.columnId)) {
      cardIdMap.set(card.id, createId("card"));
    }
  }

  if (boardIdMap.size === 0) {
    return current;
  }

  const existingBoardNames = new Set(current.boards.map((board) => board.name.toLowerCase()));
  const boards = importedBoards.map((board) => {
    const name = uniqueBoardName(board.name, existingBoardNames);
    existingBoardNames.add(name.toLowerCase());
    return {
      ...board,
      archived: false,
      createdAt: now,
      id: boardIdMap.get(board.id)!,
      name,
      updatedAt: now,
    };
  });
  const columns = imported.columns.flatMap((column) => {
    const boardId = boardIdMap.get(column.boardId);
    const id = columnIdMap.get(column.id);
    return boardId && id ? [{ ...column, boardId, createdAt: now, id, updatedAt: now }] : [];
  });
  const labels = imported.labels.flatMap((label) => {
    const boardId = boardIdMap.get(label.boardId);
    const id = labelIdMap.get(label.id);
    return boardId && id ? [{ ...label, boardId, id }] : [];
  });
  const assets = imported.assets.map((asset) => ({
    ...asset,
    createdAt: now,
    id: assetIdMap.get(asset.id)!,
  }));
  const members = imported.members.flatMap((member) => {
    const id = memberIdMap.get(member.id);
    return id && !current.members.some((entry) => entry.id === id) ? [{ ...member, id }] : [];
  });
  const cards = imported.cards.flatMap((card) => {
    const boardId = boardIdMap.get(card.boardId);
    const columnId = columnIdMap.get(card.columnId);
    const id = cardIdMap.get(card.id);

    if (!boardId || !columnId || !id) {
      return [];
    }

    return [
      {
        ...card,
        assigneeIds: card.assigneeIds.flatMap((assigneeId) => {
          const nextId = memberIdMap.get(assigneeId);
          return nextId ? [nextId] : [];
        }),
        boardId,
        checklist: card.checklist.map((item) => ({ ...item, id: createId("check") })),
        columnId,
        comments: card.comments.map((comment) => ({ ...comment, id: createId("comment") })),
        coverAssetId: card.coverAssetId ? (assetIdMap.get(card.coverAssetId) ?? null) : null,
        createdAt: now,
        id,
        labelIds: card.labelIds.flatMap((labelId) => {
          const nextId = labelIdMap.get(labelId);
          return nextId ? [nextId] : [];
        }),
        updatedAt: now,
      },
    ];
  });
  const activeBoardId =
    boardIdMap.get(imported.activeBoardId) ?? boardIdMap.get(importedBoards[0]?.id ?? "");

  return touchWorkspace(
    {
      ...current,
      activeBoardId: activeBoardId ?? current.activeBoardId,
      assets: [...current.assets, ...assets],
      boards: [...current.boards, ...boards],
      cards: [...current.cards, ...cards],
      columns: [...current.columns, ...columns],
      labels: [...current.labels, ...labels],
      members: [...current.members, ...members],
    },
    now,
  );
}

export function getActiveBoard(workspace: PlanWorkspace): PlanBoard {
  return (
    workspace.boards.find((board) => board.id === workspace.activeBoardId) ?? workspace.boards[0]
  );
}

export function getBoardColumns(
  workspace: PlanWorkspace,
  boardId: string,
  options: { includeArchived?: boolean } = {},
): PlanColumn[] {
  return workspace.columns
    .filter((column) => column.boardId === boardId && (options.includeArchived || !column.archived))
    .sort(byOrderThenCreated);
}

export function getColumnCards(
  workspace: PlanWorkspace,
  columnId: string,
  options: { includeArchived?: boolean } = {},
): PlanCard[] {
  return workspace.cards
    .filter((card) => card.columnId === columnId && (options.includeArchived || !card.archived))
    .sort(byOrderThenCreated);
}

export function createId(prefix: string): string {
  const random =
    typeof globalThis.crypto?.randomUUID === "function"
      ? globalThis.crypto.randomUUID()
      : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
  return `${prefix}_${random.replaceAll("-", "").slice(0, 18)}`;
}

export function nowIso(): string {
  return new Date().toISOString();
}

function createBoardRecord(input: {
  accent?: string;
  description?: string;
  id: string;
  name: string;
  now: string;
}): PlanBoard {
  const name = requireText(input.name, "Board name is required.");

  return {
    accent: input.accent?.trim() || "#1665d8",
    archived: false,
    createdAt: input.now,
    description: input.description?.trim() || "",
    id: input.id,
    name,
    updatedAt: input.now,
  };
}

function createColumnRecord(input: {
  boardId: string;
  id: string;
  now: string;
  orderIndex: number;
  title: string;
}): PlanColumn {
  return {
    archived: false,
    boardId: input.boardId,
    createdAt: input.now,
    id: input.id,
    orderIndex: input.orderIndex,
    title: requireText(input.title, "Column title is required."),
    updatedAt: input.now,
    wipLimit: null,
  };
}

function createDefaultLabels(boardId: string): PlanLabel[] {
  return [
    { boardId, color: "#1665d8", id: createId("label"), name: "Plan" },
    { boardId, color: "#1f8b57", id: createId("label"), name: "Build" },
    { boardId, color: "#b47111", id: createId("label"), name: "Review" },
  ];
}

function normalizeBoards(records: unknown[]): PlanBoard[] {
  return records.filter(isObject).map((record, index) => {
    const value = record as Partial<PlanBoard>;
    const now = normalizeText(value.updatedAt, nowIso());
    return {
      accent: normalizeText(value.accent, "#1665d8"),
      archived: Boolean(value.archived),
      createdAt: normalizeText(value.createdAt, now),
      description: normalizeText(value.description, ""),
      id: normalizeText(value.id, createId("board")),
      name: normalizeText(value.name, index === 0 ? "MikroPlan" : "Untitled board"),
      updatedAt: now,
    };
  });
}

function normalizeColumns(records: unknown[]): PlanColumn[] {
  return records.filter(isObject).map((record, index) => {
    const value = record as Partial<PlanColumn>;
    const now = normalizeText(value.updatedAt, nowIso());
    return {
      archived: Boolean(value.archived),
      boardId: normalizeText(value.boardId, ""),
      createdAt: normalizeText(value.createdAt, now),
      id: normalizeText(value.id, createId("column")),
      orderIndex: typeof value.orderIndex === "number" ? value.orderIndex : index,
      title: normalizeText(value.title, standardColumnTitles[index % standardColumnTitles.length]),
      updatedAt: now,
      wipLimit: typeof value.wipLimit === "number" ? value.wipLimit : null,
    };
  });
}

function normalizeCards(records: unknown[]): PlanCard[] {
  return records.filter(isObject).map((record, index) => {
    const value = record as Partial<PlanCard>;
    const now = normalizeText(value.updatedAt, nowIso());
    return {
      archived: Boolean(value.archived),
      assigneeIds: Array.isArray(value.assigneeIds) ? value.assigneeIds.filter(isString) : [],
      boardId: normalizeText(value.boardId, ""),
      checklist: Array.isArray(value.checklist) ? normalizeChecklist(value.checklist) : [],
      comments: Array.isArray(value.comments) ? normalizeCardComments(value.comments) : [],
      columnId: normalizeText(value.columnId, ""),
      coverAssetId: typeof value.coverAssetId === "string" ? value.coverAssetId : null,
      createdAt: normalizeText(value.createdAt, now),
      description: normalizeText(value.description, ""),
      dueDate: normalizeNullableDate(value.dueDate, null),
      id: normalizeText(value.id, createId("card")),
      labelIds: Array.isArray(value.labelIds) ? value.labelIds.filter(isString) : [],
      orderIndex: typeof value.orderIndex === "number" ? value.orderIndex : index,
      title: normalizeText(value.title, "Untitled card"),
      updatedAt: now,
    };
  });
}

function normalizeAssets(records: unknown[]): PlanAsset[] {
  return records.filter(isObject).flatMap((record) => {
    const value = record as Partial<PlanAsset>;
    const dataUrl = typeof value.dataUrl === "string" ? value.dataUrl : "";
    const mimeType = normalizeText(value.mimeType, "application/octet-stream");
    const thumbnailDataUrl =
      typeof value.thumbnailDataUrl === "string" && value.thumbnailDataUrl
        ? value.thumbnailDataUrl
        : dataUrl;
    const thumbnailMimeType = normalizeText(value.thumbnailMimeType, mimeType);

    if (!dataUrl) {
      return [];
    }

    return [
      {
        createdAt: normalizeText(value.createdAt, nowIso()),
        dataUrl,
        id: normalizeText(value.id, createId("asset")),
        mimeType,
        name: normalizeText(value.name, "asset"),
        size: typeof value.size === "number" ? Math.max(0, Math.floor(value.size)) : 0,
        thumbnailDataUrl,
        thumbnailMimeType,
        thumbnailSize:
          typeof value.thumbnailSize === "number"
            ? Math.max(0, Math.floor(value.thumbnailSize))
            : 0,
      },
    ];
  });
}

function normalizeChecklist(records: unknown[]): PlanChecklistItem[] {
  return records.filter(isObject).map((record, index) => {
    const value = record as Partial<PlanChecklistItem>;
    return {
      done: Boolean(value.done),
      id: normalizeText(value.id, createId("check")),
      orderIndex: typeof value.orderIndex === "number" ? value.orderIndex : index,
      text: normalizeText(value.text, "Checklist item"),
    };
  });
}

function normalizeCardComments(records: unknown[]): PlanCardComment[] {
  return records.filter(isObject).map((record) => {
    const value = record as Partial<PlanCardComment>;
    return {
      authorName: normalizeText(value.authorName, "You"),
      createdAt: normalizeText(value.createdAt, nowIso()),
      id: normalizeText(value.id, createId("comment")),
      text: normalizeText(value.text, "Comment"),
    };
  });
}

function normalizeLabels(records: unknown[]): PlanLabel[] {
  return records.filter(isObject).map((record) => {
    const value = record as Partial<PlanLabel>;
    return {
      boardId: normalizeText(value.boardId, ""),
      color: normalizeColor(value.color, "#1665d8"),
      id: normalizeText(value.id, createId("label")),
      name: normalizeText(value.name, "Label"),
    };
  });
}

function createDataExportWorkspace(workspace: PlanWorkspace): PlanWorkspace {
  const normalized = normalizeWorkspace(workspace);
  return {
    ...normalized,
    assets: [],
    cards: normalized.cards.map((card) => ({ ...card, coverAssetId: null })),
  };
}

function normalizeMembers(records: unknown[]): PlanMember[] {
  return records.filter(isObject).map((record) => {
    const value = record as Partial<PlanMember>;
    const email = normalizeText(value.email, "");
    return {
      email,
      id: normalizeText(value.id, createId("member")),
      name: normalizeText(value.name, email || "Member"),
    };
  });
}

function normalizeColor(value: unknown, fallback: string): string {
  const color = typeof value === "string" ? value.trim() : "";
  return /^#(?:[0-9a-fA-F]{3,4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/.test(color) ? color : fallback;
}

function reindexWorkspace(workspace: PlanWorkspace): PlanWorkspace {
  let columns = workspace.columns;

  for (const board of workspace.boards) {
    const columnOrder = getBoardColumns(workspace, board.id, { includeArchived: false }).map(
      (column, index) => [column.id, index] as const,
    );
    const columnIndex = new Map(columnOrder);
    columns = columns.map((column) =>
      columnIndex.has(column.id) && column.orderIndex !== columnIndex.get(column.id)
        ? { ...column, orderIndex: columnIndex.get(column.id)! }
        : column,
    );
  }

  let cards = workspace.cards;

  for (const column of columns) {
    const cardOrder = getColumnCards(workspace, column.id, { includeArchived: false }).map(
      (card, index) => [card.id, index] as const,
    );
    const cardIndex = new Map(cardOrder);
    cards = cards.map((card) =>
      cardIndex.has(card.id) && card.orderIndex !== cardIndex.get(card.id)
        ? { ...card, orderIndex: cardIndex.get(card.id)! }
        : card,
    );
  }

  return { ...workspace, cards, columns };
}

function touchWorkspace(workspace: PlanWorkspace, updatedAt: string): PlanWorkspace {
  return {
    ...reindexWorkspace(workspace),
    updatedAt,
  };
}

function cloneWorkspace(workspace: PlanWorkspace): PlanWorkspace {
  return {
    ...workspace,
    assets: [...workspace.assets],
    boards: [...workspace.boards],
    cards: [...workspace.cards],
    columns: [...workspace.columns],
    labels: [...workspace.labels],
    members: [...workspace.members],
  };
}

function withoutId<T extends { id: string }>(records: T[], id: string): T[] {
  return records.filter((record) => record.id !== id);
}

function byOrderThenCreated<T extends { createdAt: string; orderIndex: number }>(
  left: T,
  right: T,
) {
  return left.orderIndex - right.orderIndex || left.createdAt.localeCompare(right.createdAt);
}

function normalizeText(value: unknown, fallback: string): string {
  return typeof value === "string" && value.trim() ? value.trim() : fallback;
}

function memberKey(value: string): string {
  return value.trim().toLowerCase();
}

function uniqueBoardName(name: string, existingNames: Set<string>): string {
  const baseName = name.trim() || "Imported board";

  if (!existingNames.has(baseName.toLowerCase())) {
    return baseName;
  }

  let index = 2;
  let nextName = `${baseName} ${index}`;

  while (existingNames.has(nextName.toLowerCase())) {
    index += 1;
    nextName = `${baseName} ${index}`;
  }

  return nextName;
}

function normalizeNullableDate(value: unknown, fallback: string | null): string | null {
  if (value === undefined) {
    return fallback;
  }

  if (value === null || value === "") {
    return null;
  }

  return typeof value === "string" ? value.slice(0, 10) : fallback;
}

function requireText(value: string, message: string): string {
  const trimmed = value.trim();

  if (!trimmed) {
    throw new WorkspaceDataError(message);
  }

  return trimmed;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), max);
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function isString(value: unknown): value is string {
  return typeof value === "string";
}
