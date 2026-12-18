import {
  addAsset,
  addBoard,
  addCard,
  addCardComment,
  addChecklistItem,
  addColumn,
  addLabel,
  addMember,
  archiveColumn,
  createDefaultWorkspace,
  exportWorkspace,
  addImportedWorkspace,
  getActiveBoard,
  getBoardColumns,
  getColumnCards,
  importWorkspace,
  moveCard,
  moveColumn,
  type PlanAsset,
  type PlanCard,
  type PlanColumn,
  type PlanLabel,
  type PlanMember,
  type PlanWorkspace,
  removeChecklistItem,
  removeLabel,
  removeMember,
  renameBoard,
  toggleChecklistItem,
  updateCard,
  updateColumn,
} from "../shared/plan.js";
import { createWorkspaceArchive, importWorkspaceArchive, isWorkspaceArchive } from "./archive.js";
import { loadRuntimeConfig, type RuntimeConfig } from "./config.js";
import { prepareImageAsset } from "./images.js";
import {
  AuthenticationRequiredError,
  type AuthSession,
  HttpPlanRepository,
  WorkspaceConflictError,
  type WorkspaceEvent,
} from "./repositories/HttpPlanRepository.js";
import { IndexedDbPlanRepository } from "./repositories/IndexedDbPlanRepository.js";
import type { PlanRepository } from "./repositories/PlanRepository.js";

type DragState = { kind: "card"; cardId: string } | { kind: "column"; columnId: string } | null;
type SyncStatus = "conflict" | "connecting" | "live" | "local" | "offline" | "syncing";

interface CommandAction {
  detail: string;
  id: string;
  keywords?: string;
  run: () => Promise<void> | void;
  shortcut?: string;
  title: string;
}

interface UiState {
  auth: AuthUiState;
  authRequired: boolean;
  boardMenuOpen: boolean;
  commandIndex: number;
  commandOpen: boolean;
  commandQuery: string;
  config: RuntimeConfig;
  detailFields: DetailFieldState;
  drag: DragState;
  filterMenuOpen: "" | "filters";
  filters: BoardFilters;
  currentUserEmail: string;
  repository: PlanRepository;
  remoteReloadPending: boolean;
  search: string;
  selectedCardId: string;
  syncStatus: SyncStatus;
  theme: "light" | "dark";
  workspace: PlanWorkspace;
}

interface AuthUiState {
  email: string;
  error: boolean;
  message: string;
  pending: boolean;
  sent: boolean;
}

interface AuthNotice {
  error: boolean;
  message: string;
}

interface DetailFieldState {
  assignees: boolean;
  checklist: boolean;
  dueDate: boolean;
  labels: boolean;
}

interface BoardFilters {
  assigneeId: string;
  dueEnd: string;
  dueStart: string;
  labelId: string;
}

const app = queryElement<HTMLElement>("#app");
const toastRoot = queryElement<HTMLElement>("#toast-root");

let ui: UiState;
let unsubscribeWorkspaceEvents: (() => void) | null = null;

void boot().catch((error: unknown) => {
  console.error("Failed to start MikroPlan:", error);
  renderBootFailure();
});

function renderBootFailure() {
  app.innerHTML = `
    <main class="auth-screen">
      <div class="auth-card" role="alert">
        <div class="auth-brand">MikroPlan</div>
        <div class="auth-copy">
          <h1>MikroPlan could not start</h1>
          <p>Something went wrong while loading your boards. Check the console for details, then reload to try again.</p>
        </div>
        <button class="auth-secondary" id="boot-retry" type="button">Reload</button>
      </div>
    </main>
  `;
  document.getElementById("boot-retry")?.addEventListener("click", () => window.location.reload());
}

async function boot() {
  const config = await loadRuntimeConfig();
  const repository =
    config.mode === "api" ? new HttpPlanRepository(config) : new IndexedDbPlanRepository();
  let authNotice: AuthNotice | null = null;
  let authSession: AuthSession | null = null;

  if (repository instanceof HttpPlanRepository) {
    authNotice = await completeMagicLinkIfPresent(repository);

    if (config.authEnabled) {
      try {
        authSession = await repository.getSession();
      } catch {
        authSession = { authEnabled: true, authenticated: false };
      }
    }
  }

  let authenticationRequired =
    repository instanceof HttpPlanRepository && config.authEnabled
      ? !authSession?.authenticated
      : false;
  let loadedWorkspace: PlanWorkspace | null = null;

  if (!authenticationRequired) {
    try {
      loadedWorkspace = await repository.load();
    } catch (error) {
      if (error instanceof AuthenticationRequiredError) {
        authenticationRequired = true;
      } else {
        throw error;
      }
    }
  }

  const workspace = restoreActiveBoard(loadedWorkspace ?? createDefaultWorkspace());

  if (!loadedWorkspace && !authenticationRequired) {
    await repository.save(workspace);
  }

  ui = {
    auth: createAuthState({
      error: authNotice?.error ?? false,
      message: authNotice?.message ?? "",
      sent: Boolean(authNotice?.error),
    }),
    authRequired: authenticationRequired,
    boardMenuOpen: false,
    commandIndex: 0,
    commandOpen: false,
    commandQuery: "",
    config,
    detailFields: createDetailFieldState(),
    drag: null,
    filterMenuOpen: "",
    filters: createBoardFilters(),
    currentUserEmail: authSession?.user?.email ?? "",
    repository,
    remoteReloadPending: false,
    search: "",
    selectedCardId: "",
    syncStatus: authenticationRequired ? "offline" : config.mode === "api" ? "connecting" : "local",
    theme: restoreTheme(),
    workspace,
  };

  applyTheme();
  bindEvents();
  render();
  startCollaboration();

  if (authNotice && !authNotice.error && !authenticationRequired) {
    showToast(authNotice.message);
  }
}

function bindEvents() {
  window.addEventListener("unhandledrejection", (event) => {
    console.error("Unexpected error:", event.reason);
    showToast(event.reason instanceof Error ? event.reason.message : "Something went wrong");
  });
  document.addEventListener("click", handleClick);
  document.addEventListener("submit", handleSubmit);
  document.addEventListener("change", handleChange);
  document.addEventListener("input", handleInput);
  document.addEventListener("keydown", handleKeyboard);
  document.addEventListener("dragstart", handleDragStart);
  document.addEventListener("dragover", handleDragOver);
  document.addEventListener("drop", handleDrop);
  document.addEventListener("dragend", clearDragState);
}

function startCollaboration() {
  if (!(ui.repository instanceof HttpPlanRepository) || isAuthRequired()) {
    return;
  }

  unsubscribeWorkspaceEvents?.();
  unsubscribeWorkspaceEvents = ui.repository.subscribeToWorkspaceEvents((event) => {
    void handleWorkspaceEvent(event, ui.repository as HttpPlanRepository);
  });
}

async function handleWorkspaceEvent(event: WorkspaceEvent, repository: HttpPlanRepository) {
  if (event.type === "CONNECTED") {
    ui.syncStatus = "live";
    render();
    return;
  }

  if (event.type === "DISCONNECTED") {
    ui.syncStatus = "offline";
    render();
    return;
  }

  if (event.type !== "WORKSPACE_UPDATED") {
    return;
  }

  if (event.payload.sourceClientId === repository.getClientId()) {
    ui.syncStatus = "live";
    return;
  }

  if (isEditingDetailForm()) {
    ui.remoteReloadPending = true;
    showToast("Board changed elsewhere");
    return;
  }

  await reloadWorkspaceFromServer("Board updated");
}

function render() {
  app.classList.toggle("is-auth-required", isAuthRequired());

  if (isAuthRequired()) {
    renderAuthRequiredApp();
    return;
  }

  const board = getActiveBoard(ui.workspace);
  const columns = getBoardColumns(ui.workspace, board.id);
  const visibleCardsCount = columns.reduce(
    (count, column) => count + getVisibleCards(column.id).length,
    0,
  );
  const totalCardsCount = columns.reduce(
    (count, column) => count + getColumnCards(ui.workspace, column.id).length,
    0,
  );
  const filtersActive = hasActiveFilters();
  const cardCountLabel = formatCardCount(visibleCardsCount, totalCardsCount, filtersActive);
  const selectedCard =
    ui.workspace.cards.find((card) => card.id === ui.selectedCardId && !card.archived) ?? null;

  app.innerHTML = `
    <section class="topbar">
      <div class="brand-block">
        <strong class="brand-name">MikroPlan</strong>
        <input
          id="board-title-input"
          class="board-title-input"
          value="${escapeHtml(board.name)}"
          size="${Math.max(12, Math.min(board.name.length + 1, 36))}"
          aria-label="Board name"
        />
      </div>
      <div class="topbar-actions">
        <div class="toolbar-group toolbar-search">
          <input
            id="board-search"
            class="control search-input"
            value="${escapeHtml(ui.search)}"
            placeholder="Search"
            aria-label="Search cards"
          />
        </div>
        <div class="toolbar-group">
          <button class="icon-btn" type="button" data-action="new-board" title="New board" aria-label="New board">
            <svg class="icon" aria-hidden="true"><use href="#icon-plus"></use></svg>
          </button>
          <div class="board-menu-anchor" data-board-menu-root="true">
            <button
              class="icon-btn board-menu-trigger"
              type="button"
              data-action="toggle-board-menu"
              title="Open boards"
              aria-label="Open boards"
              aria-expanded="${ui.boardMenuOpen ? "true" : "false"}"
            >
              <svg class="icon" aria-hidden="true"><use href="#icon-folder"></use></svg>
            </button>
            ${ui.boardMenuOpen ? renderBoardMenu(board.id) : ""}
          </div>
        </div>
        <div class="toolbar-group">
          <button class="icon-btn" type="button" data-action="export-data" title="Export data" aria-label="Export data">
            <svg class="icon" aria-hidden="true"><use href="#icon-download"></use></svg>
          </button>
          <button class="icon-btn" type="button" data-action="export-archive" title="Export archive" aria-label="Export archive">
            <svg class="icon" aria-hidden="true"><use href="#icon-archive"></use></svg>
          </button>
          <button class="icon-btn" type="button" data-action="import" title="Import data or archive" aria-label="Import data or archive">
            <svg class="icon" aria-hidden="true"><use href="#icon-upload"></use></svg>
          </button>
          ${renderSessionControl()}
          <button class="icon-btn" type="button" data-action="toggle-theme" title="Toggle theme" aria-label="Toggle theme">
            <svg class="icon" aria-hidden="true"><use href="${ui.theme === "dark" ? "#icon-sun" : "#icon-moon"}"></use></svg>
          </button>
        </div>
      </div>
    </section>
    <main class="board-shell">
      <section class="board" data-board-id="${escapeHtml(board.id)}">
        ${columns.map((column, index) => renderColumn(column, index)).join("")}
        <button class="board-add-column" type="button" data-action="new-column" title="Add column" aria-label="Add column">
          <svg class="icon" aria-hidden="true"><use href="#icon-plus"></use></svg>
        </button>
      </section>
      <section class="board-floating-controls" aria-label="Board view">
        ${renderFilterControl(board.id)}
        <span class="viewbar-count">${cardCountLabel}</span>
        ${renderSyncStatus()}
      </section>
    </main>
    ${selectedCard ? renderCardPanel(selectedCard) : ""}
    ${renderCommandPalette()}
    <input id="import-file" type="file" accept="application/json,.json,application/zip,.zip" hidden />
    ${renderIconSprite()}
  `;
}

function renderSessionControl(): string {
  if (ui.config.mode !== "api" || !ui.config.authEnabled) {
    return "";
  }

  const label = ui.currentUserEmail || "Shared workspace";

  return `
    <div class="session-control" title="${escapeHtml(label)}">
      <span>${escapeHtml(label)}</span>
      <button class="icon-btn" type="button" data-action="logout" title="Sign out" aria-label="Sign out">
        <svg class="icon" aria-hidden="true"><use href="#icon-log-out"></use></svg>
      </button>
    </div>
  `;
}

function renderAuthRequiredApp() {
  const statusClass = ui.auth.error ? "auth-status is-error" : "auth-status";

  app.innerHTML = `
    <main class="auth-screen">
      <button class="auth-theme" type="button" data-action="toggle-theme" title="Toggle theme" aria-label="Toggle theme">
        <svg class="icon" aria-hidden="true"><use href="${ui.theme === "dark" ? "#icon-sun" : "#icon-moon"}"></use></svg>
      </button>
      <form id="auth-form" class="auth-card" aria-label="Sign in">
        <div class="auth-brand">MikroPlan</div>
        <div class="auth-copy">
          <h1>Sign in</h1>
          <p>Enter your email to request a sign-in link.</p>
        </div>
        ${
          ui.auth.sent
            ? `
              <div class="auth-result">
                <p class="${statusClass}" aria-live="polite">${escapeHtml(ui.auth.message)}</p>
                <button class="auth-secondary" type="button" data-action="auth-back">Back</button>
              </div>
            `
            : `
              <div class="auth-fields">
                <label class="auth-field">
                  <span>Email</span>
                  <input
                    class="control"
                    name="email"
                    type="email"
                    value="${escapeHtml(ui.auth.email)}"
                    placeholder="you@example.com"
                    autocomplete="email"
                    ${ui.auth.pending ? "disabled" : ""}
                  />
                </label>
                <button class="auth-submit" type="submit" ${ui.auth.pending ? "disabled" : ""} aria-busy="${ui.auth.pending ? "true" : "false"}">
                  <svg class="icon" aria-hidden="true"><use href="#icon-mail"></use></svg>
                  <span>${ui.auth.pending ? "Sending..." : "Request sign-in link"}</span>
                </button>
              </div>
              <p class="${statusClass}" aria-live="polite">${escapeHtml(ui.auth.message)}</p>
            `
        }
      </form>
    </main>
    ${renderIconSprite()}
  `;
}

function renderFilterControl(boardId: string) {
  const activeFilters = getActiveFilterSummaries(boardId);
  const filterCount = activeFilters.length;

  return `
    <div class="viewbar-filters" data-filter-root="true">
      <button
        class="filter-trigger ${filterCount ? "is-active" : ""}"
        type="button"
        data-action="toggle-filters"
        aria-expanded="${ui.filterMenuOpen === "filters" ? "true" : "false"}"
      >
        <svg class="icon" aria-hidden="true"><use href="#icon-sliders"></use></svg>
        <span>Filters</span>
        ${filterCount ? `<strong>${filterCount}</strong>` : ""}
      </button>
      ${
        activeFilters.length
          ? `
            <div class="active-filters">
              ${activeFilters
                .map(
                  (filter) => `
                    <button
                      class="active-filter"
                      type="button"
                      data-action="clear-filter"
                      data-filter-key="${escapeHtml(filter.key)}"
                      title="Clear ${escapeHtml(filter.label)}"
                    >
                      <span>${escapeHtml(filter.label)}</span>
                      <svg class="icon" aria-hidden="true"><use href="#icon-close"></use></svg>
                    </button>
                  `,
                )
                .join("")}
            </div>
          `
          : ""
      }
      ${ui.filterMenuOpen === "filters" ? renderFilterPopover(boardId) : ""}
    </div>
  `;
}

function renderFilterPopover(boardId: string) {
  const fallbackDate = getTodayDateInputValue();

  return `
    <div class="filter-popover">
      <div class="filter-popover-grid">
        <label class="filter-popover-field">
          <span>From</span>
          <input id="filter-due-start" class="control" type="date" value="${escapeHtml(ui.filters.dueStart || fallbackDate)}" />
        </label>
        <label class="filter-popover-field">
          <span>Until</span>
          <input id="filter-due-end" class="control" type="date" value="${escapeHtml(ui.filters.dueEnd || fallbackDate)}" />
        </label>
      </div>
      <label class="filter-popover-field">
        <span>Person</span>
        <select id="filter-assignee" class="control" aria-label="Person">
          <option value="">Anyone</option>
          <option value="assigned" ${ui.filters.assigneeId === "assigned" ? "selected" : ""}>Assigned</option>
          <option value="unassigned" ${ui.filters.assigneeId === "unassigned" ? "selected" : ""}>Unassigned</option>
          ${ui.workspace.members
            .map(
              (member) => `
                <option value="${escapeHtml(member.id)}" ${ui.filters.assigneeId === member.id ? "selected" : ""}>
                  ${escapeHtml(member.name)}
                </option>
              `,
            )
            .join("")}
        </select>
      </label>
      <label class="filter-popover-field">
        <span>Label</span>
        <select id="filter-label" class="control" aria-label="Label">
          <option value="">Any label</option>
          <option value="unlabeled" ${ui.filters.labelId === "unlabeled" ? "selected" : ""}>Unlabeled</option>
          ${ui.workspace.labels
            .filter((label) => label.boardId === boardId)
            .map(
              (label) => `
                <option value="${escapeHtml(label.id)}" ${ui.filters.labelId === label.id ? "selected" : ""}>
                  ${escapeHtml(label.name)}
                </option>
              `,
            )
            .join("")}
        </select>
      </label>
      <div class="filter-popover-actions">
        <button class="filter-clear" type="button" data-action="clear-filters">Clear</button>
        <button class="filter-popover-done" type="button" data-action="close-filter-menu">Done</button>
      </div>
    </div>
  `;
}

function renderColumn(column: PlanColumn, columnIndex: number) {
  const cards = getVisibleCards(column.id);
  const totalCards = getColumnCards(ui.workspace, column.id).length;
  const overLimit = column.wipLimit !== null && totalCards > column.wipLimit;
  const columnAccentStyle = renderColumnAccentStyle(columnIndex);

  return `
    <section
      class="kanban-column ${cards.length === 0 ? "is-empty" : ""}"
      draggable="true"
      data-column-id="${escapeHtml(column.id)}"
      data-column-index="${columnIndex}"
      data-drop-column-id="${escapeHtml(column.id)}"
      style="${columnAccentStyle}"
    >
      <header class="column-header ${overLimit ? "is-over-limit" : ""}">
        <input
          class="column-title-input"
          value="${escapeHtml(column.title)}"
          data-column-title="${escapeHtml(column.id)}"
          aria-label="Column title"
        />
        <span class="count-pill">${cards.length}</span>
        <button
          class="icon-btn icon-btn-subtle"
          type="button"
          data-action="archive-column"
          data-column-id="${escapeHtml(column.id)}"
          title="Archive column"
          aria-label="Archive column"
        >
          <svg class="icon" aria-hidden="true"><use href="#icon-archive"></use></svg>
        </button>
      </header>
      <div class="card-list" data-card-list="${escapeHtml(column.id)}">
        ${cards.map(renderCard).join("")}
      </div>
      <form class="quick-card-form" data-column-id="${escapeHtml(column.id)}">
        <input class="control" name="title" placeholder="Add card" autocomplete="off" />
        <button class="icon-btn" type="submit" title="Add card" aria-label="Add card">
          <svg class="icon" aria-hidden="true"><use href="#icon-plus"></use></svg>
        </button>
      </form>
    </section>
  `;
}

function renderCard(card: PlanCard) {
  const labels = getCardLabels(card);
  const assignees = getCardAssignees(card);
  const cover = getCardCoverAsset(card);
  const checklistDone = card.checklist.filter((item) => item.done).length;
  const checklistTotal = card.checklist.length;
  const meta = [
    card.dueDate ? formatDate(card.dueDate) : "",
    assignees.length ? formatMemberNames(assignees) : "",
    checklistTotal ? `${checklistDone}/${checklistTotal}` : "",
  ].filter(Boolean);
  const titleOnly = !cover && labels.length === 0 && meta.length === 0;

  return `
    <article
      class="kanban-card ${titleOnly ? "is-title-only" : ""}"
      draggable="true"
      data-card-id="${escapeHtml(card.id)}"
      data-select-card="${escapeHtml(card.id)}"
    >
      ${cover ? `<img class="card-cover" src="${escapeHtml(cover.thumbnailDataUrl)}" alt="" />` : ""}
      ${
        labels.length
          ? `<div class="label-row">${labels.map((label) => renderLabelDot(label)).join("")}</div>`
          : ""
      }
      <h3>${escapeHtml(card.title)}</h3>
      ${meta.length ? `<div class="card-meta">${meta.map((item) => `<span>${escapeHtml(item)}</span>`).join("")}</div>` : ""}
    </article>
  `;
}

function renderColumnAccentStyle(columnIndex: number): string {
  const accent = getColumnAccent(columnIndex);
  return `--column-accent:${accent.color};--column-accent-soft:${accent.soft}`;
}

function getColumnAccent(columnIndex: number): { color: string; soft: string } {
  const accents = [
    { color: "#1f8b57", soft: "rgba(31, 139, 87, 0.13)" },
    { color: "#1665d8", soft: "rgba(22, 101, 216, 0.14)" },
    { color: "#7c3aed", soft: "rgba(124, 58, 237, 0.13)" },
    { color: "#b47111", soft: "rgba(180, 113, 17, 0.13)" },
    { color: "#0f766e", soft: "rgba(15, 118, 110, 0.13)" },
  ];
  return accents[columnIndex % accents.length];
}

function renderCardPanel(card: PlanCard) {
  const cover = getCardCoverAsset(card);
  const labels = ui.workspace.labels.filter((label) => label.boardId === card.boardId);
  const members = ui.workspace.members;
  const selectedLabels = labels.filter((label) => card.labelIds.includes(label.id));
  const selectedMembers = getCardAssignees(card);
  const showDueDate = Boolean(card.dueDate) || ui.detailFields.dueDate;
  const showLabels = selectedLabels.length > 0 || ui.detailFields.labels;
  const showAssignees = selectedMembers.length > 0 || ui.detailFields.assignees;
  const showChecklist = card.checklist.length > 0 || ui.detailFields.checklist;

  return `
    <aside class="detail-panel" aria-label="Card details">
      <form
        id="card-form"
        class="detail-surface"
        data-card-id="${escapeHtml(card.id)}"
        data-due-date-visible="${showDueDate ? "true" : "false"}"
        data-assignee-picker-visible="${showAssignees ? "true" : "false"}"
      >
        <div class="detail-header">
          <input class="detail-title" name="title" value="${escapeHtml(card.title)}" aria-label="Card title" />
          <button class="icon-btn panel-close-btn" type="button" data-action="close-card" title="Close work item" aria-label="Close work item">
            <svg class="icon" aria-hidden="true"><use href="#icon-close"></use></svg>
          </button>
        </div>
        ${
          cover
            ? `
              <section class="field">
                <div class="field-row">
                  <span>Image</span>
                  <button class="icon-btn" type="button" data-action="clear-cover-image" title="Remove image" aria-label="Remove image">
                    <svg class="icon" aria-hidden="true"><use href="#icon-trash"></use></svg>
                  </button>
                </div>
                <img class="detail-cover" src="${escapeHtml(cover.dataUrl)}" alt="" />
              </section>
            `
            : ""
        }
        <label class="field">
          <span>Description</span>
          <textarea name="description" class="textarea">${escapeHtml(card.description)}</textarea>
        </label>
        ${
          showDueDate
            ? `
              <section class="field">
                <span>Due date</span>
                <div class="choice-row">
                  <input class="control" name="dueDate" type="date" aria-label="Due date" value="${escapeHtml(card.dueDate ?? "")}" />
                  <button class="icon-btn" type="button" data-action="clear-due-date" title="Clear due date" aria-label="Clear due date">
                    <svg class="icon" aria-hidden="true"><use href="#icon-calendar-x"></use></svg>
                  </button>
                </div>
              </section>
            `
            : ""
        }
        ${
          showLabels
            ? `
              <section class="field">
                <div class="field-row">
                  <span>Labels</span>
                </div>
                ${
                  labels.length > 0
                    ? `
                      <div class="label-picker">
                        ${labels
                          .map(
                            (label) => `
                              <div class="choice-row">
                                <label class="label-choice">
                                  <input
                                    type="checkbox"
                                    name="labelIds"
                                    value="${escapeHtml(label.id)}"
                                    data-card-id="${escapeHtml(card.id)}"
                                    data-label-choice="${escapeHtml(label.id)}"
                                    ${card.labelIds.includes(label.id) ? "checked" : ""}
                                  />
                                  <span class="label-swatch" style="--label-color:${escapeHtml(label.color)}"></span>
                                  <span>${escapeHtml(label.name)}</span>
                                </label>
                                <button class="icon-btn row-remove" type="button" data-action="remove-label" data-label-id="${escapeHtml(label.id)}" title="Delete label" aria-label="Delete label ${escapeHtml(label.name)}">
                                  <svg class="icon" aria-hidden="true"><use href="#icon-trash"></use></svg>
                                </button>
                              </div>
                            `,
                          )
                          .join("")}
                      </div>
                    `
                    : ""
                }
                <div class="label-create" data-card-id="${escapeHtml(card.id)}">
                  <input
                    id="label-input"
                    class="control"
                    placeholder="Add label"
                    autocomplete="off"
                    data-card-id="${escapeHtml(card.id)}"
                  />
                  <button class="icon-btn" type="button" data-action="add-label" title="Add label" aria-label="Add label">
                    <svg class="icon" aria-hidden="true"><use href="#icon-plus"></use></svg>
                  </button>
                </div>
              </section>
            `
            : ""
        }
        ${
          showAssignees
            ? `
              <section class="field">
                <div class="field-row">
                  <span>People</span>
                </div>
                <div class="member-picker">
                  ${members
                    .map(
                      (member) => `
                        <div class="choice-row">
                          <label class="member-choice">
                            <input
                              type="checkbox"
                              name="assigneeIds"
                              value="${escapeHtml(member.id)}"
                              data-card-id="${escapeHtml(card.id)}"
                              data-member-choice="${escapeHtml(member.id)}"
                              ${card.assigneeIds.includes(member.id) ? "checked" : ""}
                            />
                            <span>${escapeHtml(member.name)}</span>
                          </label>
                          <button class="icon-btn row-remove" type="button" data-action="remove-member" data-member-id="${escapeHtml(member.id)}" title="Remove person" aria-label="Remove person ${escapeHtml(member.name)}">
                            <svg class="icon" aria-hidden="true"><use href="#icon-trash"></use></svg>
                          </button>
                        </div>
                      `,
                    )
                    .join("")}
                </div>
                <div class="member-create" data-card-id="${escapeHtml(card.id)}">
                  <input
                    id="member-input"
                    class="control"
                    placeholder="Add person"
                    autocomplete="off"
                    data-card-id="${escapeHtml(card.id)}"
                  />
                  <button class="icon-btn" type="button" data-action="add-member" title="Add person" aria-label="Add person">
                    <svg class="icon" aria-hidden="true"><use href="#icon-plus"></use></svg>
                  </button>
                </div>
              </section>
            `
            : ""
        }
        ${
          showChecklist
            ? `
              <section class="field">
                <span>Checklist</span>
                ${
                  card.checklist.length > 0
                    ? `
                      <div class="checklist">
                        ${card.checklist
                          .map(
                            (item) => `
                              <div class="choice-row">
                                <label class="check-item">
                                  <input
                                    type="checkbox"
                                    data-check-item="${escapeHtml(item.id)}"
                                    data-card-id="${escapeHtml(card.id)}"
                                    ${item.done ? "checked" : ""}
                                  />
                                  <span>${escapeHtml(item.text)}</span>
                                </label>
                                <button class="icon-btn row-remove" type="button" data-action="remove-checklist-item" data-card-id="${escapeHtml(card.id)}" data-check-item-id="${escapeHtml(item.id)}" title="Remove checklist item" aria-label="Remove checklist item ${escapeHtml(item.text)}">
                                  <svg class="icon" aria-hidden="true"><use href="#icon-trash"></use></svg>
                                </button>
                              </div>
                            `,
                          )
                          .join("")}
                      </div>
                    `
                    : ""
                }
                <div class="checklist-create" data-card-id="${escapeHtml(card.id)}">
                  <input
                    id="checklist-input"
                    class="control"
                    placeholder="Add checklist item"
                    autocomplete="off"
                    data-card-id="${escapeHtml(card.id)}"
                  />
                  <button class="icon-btn" type="button" data-action="add-checklist-item" title="Add checklist item" aria-label="Add checklist item">
                    <svg class="icon" aria-hidden="true"><use href="#icon-plus"></use></svg>
                  </button>
                </div>
              </section>
            `
            : ""
        }
        <div class="optional-actions">
          ${
            cover
              ? ""
              : renderWorkItemAction({
                  action: "choose-cover-image",
                  icon: "icon-image",
                  label: "Image",
                  title: "Add image",
                })
          }
          ${
            showDueDate
              ? ""
              : renderWorkItemAction({
                  action: "show-due-date",
                  icon: "icon-calendar",
                  label: "Date",
                  title: "Add due date",
                })
          }
          ${
            showLabels
              ? ""
              : renderWorkItemAction({
                  action: "show-labels",
                  icon: "icon-tag",
                  label: "Labels",
                  title: "Add labels",
                })
          }
          ${
            showAssignees
              ? ""
              : renderWorkItemAction({
                  action: "show-assignees",
                  icon: "icon-user",
                  label: "People",
                  title: "Add people",
                })
          }
          ${
            showChecklist
              ? ""
              : renderWorkItemAction({
                  action: "show-checklist",
                  icon: "icon-list-check",
                  label: "List",
                  title: "Add checklist",
                })
          }
        </div>
        <input id="cover-image-file" type="file" accept="image/jpeg,image/png,image/webp" data-card-id="${escapeHtml(card.id)}" hidden />
        ${renderComments(card)}
        <div class="detail-actions">
          <button class="button button-secondary" type="button" data-action="archive-card">Archive</button>
          <button class="button button-primary" type="submit">Save</button>
        </div>
      </form>
    </aside>
  `;
}

function renderComments(card: PlanCard) {
  return `
    <section class="field">
      <span>Comments</span>
      <div class="comment-list">
        ${
          card.comments.length
            ? card.comments
                .map(
                  (comment) => `
                    <article class="comment-item">
                      <div>
                        <strong>${escapeHtml(comment.authorName)}</strong>
                        <time>${escapeHtml(formatRelativeDate(comment.createdAt))}</time>
                      </div>
                      <p>${escapeHtml(comment.text)}</p>
                    </article>
                  `,
                )
                .join("")
            : '<p class="muted-text">No comments yet.</p>'
        }
      </div>
      <div class="comment-form" data-card-id="${escapeHtml(card.id)}">
        <input id="comment-input" class="control" name="text" placeholder="Add comment" autocomplete="off" />
        <button class="button button-secondary" type="button" data-action="post-comment">Post</button>
      </div>
    </section>
  `;
}

function renderSyncStatus() {
  if (ui.config.mode !== "api") {
    return "";
  }

  const labels: Record<SyncStatus, string> = {
    conflict: "Reloaded",
    connecting: "Connecting",
    live: "Live",
    local: "Local",
    offline: "Offline",
    syncing: "Syncing",
  };

  return `<span class="sync-pill is-${ui.syncStatus}">${labels[ui.syncStatus]}</span>`;
}

function renderCommandPalette() {
  if (!ui.commandOpen) {
    return "";
  }

  const commands = getFilteredCommandActions();
  ui.commandIndex = Math.min(ui.commandIndex, Math.max(0, commands.length - 1));

  return `
    <div class="command-backdrop" data-command-backdrop="true">
      <section class="command-menu" role="dialog" aria-modal="true" aria-label="Command palette">
        <div class="command-head">
          <label for="command-input">Actions</label>
          <input
            id="command-input"
            class="command-input"
            value="${escapeHtml(ui.commandQuery)}"
            autocomplete="off"
            placeholder="Type to filter actions..."
          />
        </div>
        <div class="command-list" role="listbox" data-size="${commands.length === 0 ? "empty" : commands.length === 1 ? "single" : "many"}">
          ${
            commands.length
              ? commands
                  .map(
                    (command, index) => `
                      <button
                        class="command-item ${index === ui.commandIndex ? "is-active" : ""}"
                        type="button"
                        data-command-index="${index}"
                        role="option"
                        aria-selected="${index === ui.commandIndex ? "true" : "false"}"
                      >
                        <span class="command-item-text">
                          <strong>${escapeHtml(command.title)}</strong>
                          <small>${escapeHtml(command.detail)}</small>
                        </span>
                        ${command.shortcut ? `<kbd>${escapeHtml(command.shortcut)}</kbd>` : ""}
                      </button>
                    `,
                  )
                  .join("")
              : '<div class="command-empty">No matching actions.</div>'
          }
        </div>
        <p class="command-foot">↑↓ navigate · Enter run · Esc close</p>
      </section>
    </div>
  `;
}

function renderBoardMenu(activeBoardId: string) {
  return `
    <div class="board-menu" role="menu" aria-label="Boards">
      <div class="board-menu-list">
        ${ui.workspace.boards
          .filter((entry) => !entry.archived)
          .map((entry) => {
            const boardColumns = getBoardColumns(ui.workspace, entry.id);
            const cardCount = boardColumns.reduce(
              (count, column) => count + getColumnCards(ui.workspace, column.id).length,
              0,
            );
            return `
              <button
                class="board-menu-item ${entry.id === activeBoardId ? "is-active" : ""}"
                type="button"
                data-action="switch-board"
                data-board-id="${escapeHtml(entry.id)}"
                role="menuitem"
              >
                <span>${escapeHtml(entry.name)}</span>
                <small>${cardCount} ${cardCount === 1 ? "card" : "cards"}</small>
              </button>
            `;
          })
          .join("")}
      </div>
    </div>
  `;
}

function renderWorkItemAction(input: {
  action: string;
  icon: string;
  label: string;
  title: string;
}) {
  return `
    <button
      class="mini-btn work-item-action"
      type="button"
      data-action="${escapeHtml(input.action)}"
      title="${escapeHtml(input.title)}"
      aria-label="${escapeHtml(input.title)}"
    >
      <svg class="icon" aria-hidden="true"><use href="#${escapeHtml(input.icon)}"></use></svg>
      <span>${escapeHtml(input.label)}</span>
    </button>
  `;
}

function renderIconSprite() {
  return `
    <svg class="icon-sprite" aria-hidden="true">
      <symbol id="icon-archive" viewBox="0 0 24 24">
        <path d="M4 7h16M6 7v12h12V7M9 11h6M5 4h14v3H5z" />
      </symbol>
      <symbol id="icon-calendar" viewBox="0 0 24 24">
        <path d="M8 4v3M16 4v3M4 10h16M6 6h12a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2z" />
      </symbol>
      <symbol id="icon-calendar-x" viewBox="0 0 24 24">
        <path d="M8 4v3M16 4v3M4 10h16M6 6h12a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2zM9 14l4 4M13 14l-4 4" />
      </symbol>
      <symbol id="icon-chevron-down" viewBox="0 0 24 24">
        <path d="m6 9 6 6 6-6" />
      </symbol>
      <symbol id="icon-list-check" viewBox="0 0 24 24">
        <path d="M9 6h11M9 12h11M9 18h11M4 6l1.2 1.2L7.5 5M4 12l1.2 1.2 2.3-2.3M4 18l1.2 1.2 2.3-2.3" />
      </symbol>
      <symbol id="icon-log-out" viewBox="0 0 24 24">
        <path d="M10 5H6a2 2 0 0 0-2 2v10a2 2 0 0 0 2 2h4M15 7l5 5-5 5M20 12H9" />
      </symbol>
      <symbol id="icon-mail" viewBox="0 0 24 24">
        <path d="M4 6h16v12H4zM5 7l7 5 7-5" />
      </symbol>
      <symbol id="icon-close" viewBox="0 0 24 24">
        <path d="M6 6l12 12M18 6 6 18" />
      </symbol>
      <symbol id="icon-download" viewBox="0 0 24 24">
        <path d="M12 4v11M7 10l5 5 5-5M5 20h14" />
      </symbol>
      <symbol id="icon-folder" viewBox="0 0 24 24">
        <path d="M3.5 7.5A2.5 2.5 0 0 1 6 5h4l2 2.5h6A2.5 2.5 0 0 1 20.5 10v6A2.5 2.5 0 0 1 18 18.5H6A2.5 2.5 0 0 1 3.5 16z" />
      </symbol>
      <symbol id="icon-image" viewBox="0 0 24 24">
        <path d="M5 5h14a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2zM8 10a1.5 1.5 0 1 0 0-3 1.5 1.5 0 0 0 0 3zM21 15l-4.5-4.5L9 18" />
      </symbol>
      <symbol id="icon-moon" viewBox="0 0 24 24">
        <path fill="currentColor" stroke="none" d="M12 20.5a8.5 8.5 0 0 0 8.5-8.5c0-.7-.1-1.05-.43-1.05-.2 0-.36.12-.56.22a5.8 5.8 0 0 1-2.58.58 4.68 4.68 0 0 1-4.68-4.68c0-.94.2-1.8.58-2.58.1-.2.22-.36.22-.56 0-.33-.35-.43-1.05-.43a8.5 8.5 0 1 0 0 17Z" />
      </symbol>
      <symbol id="icon-plus" viewBox="0 0 24 24">
        <path d="M12 5v14M5 12h14" />
      </symbol>
      <symbol id="icon-sun" viewBox="0 0 24 24">
        <path d="M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8ZM12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M4.93 19.07l1.41-1.41M17.66 6.34l1.41-1.41" />
      </symbol>
      <symbol id="icon-sliders" viewBox="0 0 24 24">
        <path d="M4 7h10M18 7h2M16 5v4M4 17h2M10 17h10M8 15v4" />
      </symbol>
      <symbol id="icon-tag" viewBox="0 0 24 24">
        <path d="M7 7h.01M4 11.2V6a2 2 0 0 1 2-2h5.2a2 2 0 0 1 1.4.6l7 7a2 2 0 0 1 0 2.8l-5.2 5.2a2 2 0 0 1-2.8 0l-7-7A2 2 0 0 1 4 11.2z" />
      </symbol>
      <symbol id="icon-trash" viewBox="0 0 24 24">
        <path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3" />
      </symbol>
      <symbol id="icon-user" viewBox="0 0 24 24">
        <path d="M16 19v-1a4 4 0 0 0-8 0v1M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8ZM20 19v-1a3 3 0 0 0-2.2-2.9M17 4.4a3 3 0 0 1 0 5.2" />
      </symbol>
      <symbol id="icon-upload" viewBox="0 0 24 24">
        <path d="M12 20V9M7 14l5-5 5 5M5 4h14" />
      </symbol>
    </svg>
  `;
}

async function handleClick(event: MouseEvent) {
  const target = event.target instanceof Element ? event.target : null;
  const actionTarget = target?.closest("[data-action]");
  const commandTarget = target?.closest("[data-command-index]");
  const cardTarget = target?.closest("[data-select-card]");

  if (target instanceof HTMLElement && target.dataset.commandBackdrop === "true") {
    closeCommandPalette();
    return;
  }

  if (commandTarget instanceof HTMLElement) {
    await runCommandPaletteSelection(Number.parseInt(commandTarget.dataset.commandIndex ?? "", 10));
    return;
  }

  if (actionTarget instanceof HTMLElement) {
    await runAction(actionTarget.dataset.action ?? "", actionTarget);
    return;
  }

  if (cardTarget instanceof HTMLElement) {
    const cardId = cardTarget.dataset.selectCard ?? "";
    if (cardId !== ui.selectedCardId) {
      ui.detailFields = createDetailFieldState();
    }
    ui.selectedCardId = cardId;
    render();
  }
}

async function runAction(action: string, target: HTMLElement) {
  if (action === "new-board") {
    ui.boardMenuOpen = false;
    if (await mutate(addBoard(ui.workspace, { name: "Untitled board" }))) {
      showToast("Board created");
    }
  }

  if (action === "toggle-board-menu") {
    ui.boardMenuOpen = !ui.boardMenuOpen;
    ui.filterMenuOpen = "";
    render();
  }

  if (action === "switch-board") {
    const boardId = target.dataset.boardId ?? "";
    await switchActiveBoard(boardId);
  }

  if (action === "toggle-filters") {
    ui.filterMenuOpen = ui.filterMenuOpen === "filters" ? "" : "filters";
    render();
  }

  if (action === "close-filter-menu") {
    ui.filterMenuOpen = "";
    render();
  }

  if (action === "new-column") {
    if (
      await mutate(
        addColumn(ui.workspace, { boardId: getActiveBoard(ui.workspace).id, title: "New column" }),
      )
    ) {
      showToast("Column created");
    }
  }

  if (action === "archive-column") {
    const columnId = target.dataset.columnId ?? "";
    const column = ui.workspace.columns.find((entry) => entry.id === columnId);
    const cardCount = getColumnCards(ui.workspace, columnId).length;

    if (!column) {
      return;
    }

    if (!confirmColumnArchive(column.title, cardCount)) {
      return;
    }

    const selectedCard = ui.workspace.cards.find((card) => card.id === ui.selectedCardId);
    if (selectedCard?.columnId === columnId) {
      ui.selectedCardId = "";
      ui.detailFields = createDetailFieldState();
    }

    if (await mutate(archiveColumn(ui.workspace, { columnId }))) {
      showToast("Column archived");
    }
  }

  if (action === "close-card") {
    ui.selectedCardId = "";
    ui.detailFields = createDetailFieldState();
    await applyPendingRemoteReload();
    render();
  }

  if (action === "archive-card") {
    const cardId = ui.selectedCardId;
    const card = ui.workspace.cards.find((entry) => entry.id === cardId);

    if (!card || !confirmWorkItemArchive(card)) {
      return;
    }

    ui.selectedCardId = "";
    ui.detailFields = createDetailFieldState();
    if (await mutate(updateCard(ui.workspace, cardId, { archived: true }))) {
      showToast("Card archived");
    }
  }

  if (action === "toggle-theme") {
    ui.theme = ui.theme === "dark" ? "light" : "dark";
    localStorage.setItem("mikroplan-theme", ui.theme);
    applyTheme();
    render();
  }

  if (action === "export-data") {
    downloadText("mikroplan-data.json", exportWorkspace(ui.workspace), "application/json");
  }

  if (action === "export-archive") {
    downloadBlob("mikroplan-archive.zip", await createWorkspaceArchive(ui.workspace));
  }

  if (action === "import") {
    queryElement<HTMLInputElement>("#import-file").click();
  }

  if (action === "open-command") {
    openCommandPalette();
  }

  if (action === "show-due-date") {
    ui.detailFields.dueDate = true;
    const card = ui.workspace.cards.find((entry) => entry.id === ui.selectedCardId);

    if (!card) {
      render();
    } else if (card.dueDate) {
      render();
    } else {
      await mutate(updateCard(ui.workspace, card.id, { dueDate: getTodayDateInputValue() }), {
        preserveDetailScroll: true,
      });
    }
  }

  if (action === "clear-due-date") {
    if (await mutate(updateCard(ui.workspace, ui.selectedCardId, { dueDate: null }))) {
      ui.detailFields.dueDate = false;
      showToast("Due date cleared");
    }
  }

  if (action === "choose-cover-image") {
    queryElement<HTMLInputElement>("#cover-image-file").click();
  }

  if (action === "clear-cover-image") {
    if (await mutate(updateCard(ui.workspace, ui.selectedCardId, { coverAssetId: null }))) {
      showToast("Image removed");
    }
  }

  if (action === "post-comment") {
    await postSelectedCardComment();
  }

  if (action === "show-labels") {
    ui.detailFields.labels = true;
    render();
  }

  if (action === "show-assignees") {
    ui.detailFields.assignees = true;
    render();
  }

  if (action === "add-member") {
    await addMemberFromDetailInput();
  }

  if (action === "show-checklist") {
    ui.detailFields.checklist = true;
    render();
  }

  if (action === "add-checklist-item") {
    await addChecklistFromDetailInput();
  }

  if (action === "remove-checklist-item") {
    await removeChecklistItemFromCard(
      target.dataset.cardId ?? ui.selectedCardId,
      target.dataset.checkItemId ?? "",
    );
  }

  if (action === "add-label") {
    await addLabelFromDetailInput();
  }

  if (action === "remove-label") {
    await removeLabelFromWorkspace(target.dataset.labelId ?? "");
  }

  if (action === "remove-member") {
    await removeMemberFromWorkspace(target.dataset.memberId ?? "");
  }

  if (action === "logout" && ui.repository instanceof HttpPlanRepository) {
    await ui.repository.logout();
    unsubscribeWorkspaceEvents?.();
    unsubscribeWorkspaceEvents = null;
    ui.auth = createAuthState();
    ui.authRequired = true;
    ui.currentUserEmail = "";
    ui.selectedCardId = "";
    ui.commandOpen = false;
    ui.boardMenuOpen = false;
    ui.filterMenuOpen = "";
    ui.syncStatus = "offline";
    render();
    showToast("Signed out");
  }

  if (action === "auth-back") {
    ui.auth = {
      ...ui.auth,
      error: false,
      message: "",
      pending: false,
      sent: false,
    };
    render();
  }

  if (action === "clear-filters") {
    clearBoardFilters();
  }

  if (action === "clear-filter") {
    clearBoardFilter(target.dataset.filterKey ?? "");
  }

  if (action === "close-command") {
    closeCommandPalette();
  }
}

function buildCommandActions(): CommandAction[] {
  const board = getActiveBoard(ui.workspace);
  const columns = getBoardColumns(ui.workspace, board.id);
  const firstColumn = columns[0];
  const boardLabels = ui.workspace.labels.filter((label) => label.boardId === board.id);
  const boardColumnIds = new Set(columns.map((column) => column.id));
  const boardCards = ui.workspace.cards.filter(
    (card) => boardColumnIds.has(card.columnId) && !card.archived,
  );
  const actions: CommandAction[] = [
    {
      detail: firstColumn ? `Create in ${firstColumn.title}` : "Create a work item",
      id: "new-card",
      keywords: "add work item task todo",
      run: async () => {
        if (!firstColumn) {
          return;
        }
        await mutate(
          addCard(ui.workspace, {
            boardId: board.id,
            columnId: firstColumn.id,
            title: "New card",
          }),
        );
      },
      title: "New work item",
    },
    {
      detail: "Create a board with Do, Doing, Done",
      id: "new-board",
      keywords: "add board project",
      run: () => runAction("new-board", document.body),
      title: "New board",
    },
    {
      detail: "Add a lane to the current board",
      id: "new-column",
      keywords: "lane status list",
      run: () => runAction("new-column", document.body),
      title: "New column",
    },
    {
      detail: "Focus the board search field",
      id: "focus-search",
      keywords: "find name title text",
      run: () => {
        render();
        queueMicrotask(() => queryElement<HTMLInputElement>("#board-search").focus());
      },
      shortcut: "/",
      title: "Search work items",
    },
    {
      detail: "Reset search, dates, people, and labels",
      id: "clear-filters",
      keywords: "show all reset view",
      run: () => clearBoardFilters(),
      title: "Clear filters",
    },
    {
      detail: "Only show work items with at least one person",
      id: "filter-assigned",
      keywords: "people user assignee member",
      run: () => applyBoardFilters({ assigneeId: "assigned" }),
      title: "Filter by assigned",
    },
    {
      detail: "Only show work items with no assigned people",
      id: "filter-unassigned",
      keywords: "people user assignee member none",
      run: () => applyBoardFilters({ assigneeId: "unassigned" }),
      title: "Filter by unassigned",
    },
    {
      detail: "Only show work items without labels",
      id: "filter-unlabeled",
      keywords: "label tag none",
      run: () => applyBoardFilters({ labelId: "unlabeled" }),
      title: "Filter by unlabeled",
    },
    {
      detail: "Download board and work item data as JSON",
      id: "export-data",
      keywords: "backup json download",
      run: () => runAction("export-data", document.body),
      title: "Export data",
    },
    {
      detail: "Download a complete ZIP backup with assets",
      id: "export-archive",
      keywords: "backup zip archive assets images download",
      run: () => runAction("export-archive", document.body),
      title: "Export archive",
    },
    {
      detail: "Restore a JSON data file or ZIP archive",
      id: "import",
      keywords: "backup json zip archive upload restore",
      run: () => runAction("import", document.body),
      title: "Import",
    },
    {
      detail: "Light or dark mode",
      id: "toggle-theme",
      keywords: "appearance light dark",
      run: () => runAction("toggle-theme", document.body),
      title: `Switch to ${ui.theme === "dark" ? "light" : "dark"} mode`,
    },
  ];

  actions.push(
    ...ui.workspace.members.map((member) => ({
      detail: `Show work items assigned to ${member.name}`,
      id: `filter-member-${member.id}`,
      keywords: `filter by user person people member assignee ${member.email}`,
      run: () => applyBoardFilters({ assigneeId: member.id }),
      title: `Filter by user: ${member.name}`,
    })),
  );

  actions.push(
    ...boardLabels.map((label) => ({
      detail: `Show work items labeled ${label.name}`,
      id: `filter-label-${label.id}`,
      keywords: "filter by label tag",
      run: () => applyBoardFilters({ labelId: label.id }),
      title: `Filter by label: ${label.name}`,
    })),
  );

  actions.push(
    ...ui.workspace.boards
      .filter((entry) => !entry.archived && entry.id !== board.id)
      .map((entry) => ({
        detail: "Switch active board",
        id: `switch-board-${entry.id}`,
        keywords: "board project workspace open",
        run: () => switchActiveBoard(entry.id),
        title: `Open board: ${entry.name}`,
      })),
  );

  actions.push(
    ...boardCards.slice(0, 12).map((card) => ({
      detail: "Open work item details",
      id: `open-card-${card.id}`,
      keywords: `card task todo ${card.description}`,
      run: () => {
        ui.selectedCardId = card.id;
        ui.detailFields = createDetailFieldState();
        render();
      },
      title: `Open work item: ${card.title}`,
    })),
  );

  return actions;
}

function getFilteredCommandActions(): CommandAction[] {
  const query = normalizeCommandText(ui.commandQuery);
  const actions = buildCommandActions();

  if (!query) {
    return actions;
  }

  return actions.filter((action) => commandMatchesQuery(action, query));
}

async function runCommandPaletteSelection(index: number) {
  const actions = getFilteredCommandActions();
  const command = actions[Math.max(0, Math.min(index, actions.length - 1))];

  if (!command) {
    return;
  }

  ui.commandOpen = false;
  ui.commandQuery = "";
  ui.commandIndex = 0;
  await command.run();
}

function openCommandPalette() {
  ui.commandOpen = true;
  ui.commandQuery = "";
  ui.commandIndex = 0;
  render();
  queueMicrotask(() => queryElement<HTMLInputElement>("#command-input").focus());
}

function closeCommandPalette() {
  ui.commandOpen = false;
  ui.commandQuery = "";
  ui.commandIndex = 0;
  render();
}

async function handleSubmit(event: SubmitEvent) {
  const form = event.target;
  if (!(form instanceof HTMLFormElement)) {
    return;
  }

  event.preventDefault();
  const data = new FormData(form);

  if (form.classList.contains("quick-card-form")) {
    const title = String(data.get("title") ?? "").trim();
    const columnId = form.dataset.columnId ?? "";
    const column = ui.workspace.columns.find((entry) => entry.id === columnId);

    if (title && column) {
      if (await mutate(addCard(ui.workspace, { boardId: column.boardId, columnId, title }))) {
        form.reset();
      }
    }
  }

  if (form.id === "card-form") {
    const cardId = form.dataset.cardId ?? "";
    const card = ui.workspace.cards.find((entry) => entry.id === cardId);
    const labelIds = card?.labelIds;
    const assigneeIds =
      form.dataset.assigneePickerVisible === "true"
        ? data.getAll("assigneeIds").map(String)
        : card?.assigneeIds;
    const dueDate =
      form.dataset.dueDateVisible === "true"
        ? String(data.get("dueDate") ?? "") || null
        : card?.dueDate;

    if (!card || !labelIds || !assigneeIds) {
      return;
    }

    const nextTitle = String(data.get("title") ?? "");
    const nextDescription = String(data.get("description") ?? "");

    let nextWorkspace: PlanWorkspace;
    try {
      nextWorkspace = updateCard(ui.workspace, cardId, {
        assigneeIds,
        description: nextDescription,
        dueDate,
        labelIds,
        title: nextTitle,
      });
    } catch (error) {
      showToast(error instanceof Error ? error.message : "Could not save card");
      return;
    }

    ui.selectedCardId = "";
    ui.detailFields = createDetailFieldState();
    if (await mutate(nextWorkspace)) {
      showToast("Card saved");
    }
  }

  if (form.id === "auth-form" && ui.repository instanceof HttpPlanRepository) {
    const email = String(data.get("email") ?? "").trim();

    if (!email) {
      ui.auth = {
        ...ui.auth,
        error: true,
        message: "Enter an email address.",
        pending: false,
        sent: false,
      };
      render();
      return;
    }

    ui.auth = { email, error: false, message: "", pending: true, sent: false };
    render();

    try {
      const response = await ui.repository.requestMagicLink(email);
      ui.auth = {
        email,
        error: false,
        message: response.message || "If this email can sign in, you will receive a link shortly.",
        pending: false,
        sent: true,
      };
    } catch (error) {
      ui.auth = {
        email,
        error: true,
        message: error instanceof Error ? error.message : "Could not send magic link.",
        pending: false,
        sent: true,
      };
    }
    render();
  }
}

async function handleChange(event: Event) {
  const target = event.target;

  if (target instanceof HTMLInputElement && target.id === "import-file") {
    const file = target.files?.[0];
    if (file) {
      try {
        const isArchive = isWorkspaceArchive(file);
        const importedWorkspace = isArchive
          ? await importWorkspaceArchive(file)
          : importWorkspace(await file.text());

        if (!importedWorkspace.boards.some((board) => !board.archived)) {
          showToast("Nothing to import: the backup has no boards");
        } else if (
          await mutate(addImportedWorkspace(ui.workspace, importedWorkspace), {
            resolveConflict: (latestWorkspace) =>
              addImportedWorkspace(latestWorkspace, importedWorkspace),
          })
        ) {
          localStorage.setItem("mikroplan-active-board-id", ui.workspace.activeBoardId);
          showToast(isArchive ? "Archive imported as new board" : "Data imported as new board");
        }
      } catch (error) {
        showToast(error instanceof Error ? error.message : "Could not import backup");
      }
    }
    target.value = "";
  }

  if (target instanceof HTMLInputElement && target.id === "cover-image-file") {
    const file = target.files?.[0];
    if (file) {
      await addCoverImageFromFile(target.dataset.cardId ?? "", file);
    }
    target.value = "";
  }

  if (target instanceof HTMLInputElement && target.id === "filter-due-start") {
    ui.filters.dueStart = target.value;
    render();
  }

  if (target instanceof HTMLInputElement && target.id === "filter-due-end") {
    ui.filters.dueEnd = target.value;
    render();
  }

  if (target instanceof HTMLSelectElement && target.id === "filter-assignee") {
    ui.filters.assigneeId = target.value;
    render();
  }

  if (target instanceof HTMLSelectElement && target.id === "filter-label") {
    ui.filters.labelId = target.value;
    render();
  }

  if (target instanceof HTMLInputElement && target.dataset.labelChoice) {
    await updateCardLabelChoice(
      target.dataset.cardId ?? ui.selectedCardId,
      target.dataset.labelChoice,
      target.checked,
    );
  }

  if (target instanceof HTMLInputElement && target.dataset.memberChoice) {
    await updateCardMemberChoice(
      target.dataset.cardId ?? ui.selectedCardId,
      target.dataset.memberChoice,
      target.checked,
    );
  }

  if (target instanceof HTMLInputElement && target.dataset.checkItem) {
    await mutate(
      toggleChecklistItem(ui.workspace, target.dataset.cardId ?? "", target.dataset.checkItem),
      { preserveDetailScroll: true },
    );
  }
}

function handleInput(event: Event) {
  const target = event.target;

  if (target instanceof HTMLInputElement && target.id === "command-input") {
    const selectionStart = target.selectionStart;
    const selectionEnd = target.selectionEnd;
    ui.commandQuery = target.value;
    ui.commandIndex = 0;
    render();
    restoreInputSelection("#command-input", selectionStart, selectionEnd);
  }

  if (target instanceof HTMLInputElement && target.id === "board-search") {
    const selectionStart = target.selectionStart;
    const selectionEnd = target.selectionEnd;
    ui.search = target.value;
    render();
    restoreInputSelection("#board-search", selectionStart, selectionEnd);
  }
}

function handleBoardTitleKeydown(event: KeyboardEvent, target: HTMLInputElement): boolean {
  if (event.key === "Enter") {
    event.preventDefault();
    target.blur();
    return true;
  }

  if (event.key === "Escape") {
    event.preventDefault();
    target.value = getActiveBoard(ui.workspace).name;
    target.blur();
    return true;
  }

  return false;
}

async function handleKeyboard(event: KeyboardEvent) {
  if (
    event.target instanceof HTMLInputElement &&
    event.target.id === "board-title-input" &&
    handleBoardTitleKeydown(event, event.target)
  ) {
    return;
  }

  if (
    event.target instanceof HTMLInputElement &&
    event.target.id === "comment-input" &&
    event.key === "Enter"
  ) {
    event.preventDefault();
    await postSelectedCardComment();
    return;
  }

  if (
    event.target instanceof HTMLInputElement &&
    event.target.id === "member-input" &&
    event.key === "Enter"
  ) {
    event.preventDefault();
    await addMemberFromDetailInput();
    return;
  }

  if (
    event.target instanceof HTMLInputElement &&
    event.target.id === "label-input" &&
    event.key === "Enter"
  ) {
    event.preventDefault();
    await addLabelFromDetailInput();
    return;
  }

  if (
    event.target instanceof HTMLInputElement &&
    event.target.id === "checklist-input" &&
    event.key === "Enter"
  ) {
    event.preventDefault();
    await addChecklistFromDetailInput();
    return;
  }

  if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k" && !event.altKey) {
    event.preventDefault();
    if (ui.commandOpen) {
      closeCommandPalette();
    } else {
      openCommandPalette();
    }
    return;
  }

  if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "f" && !event.altKey) {
    event.preventDefault();
    const shouldRender = ui.commandOpen;
    ui.commandOpen = false;
    ui.commandQuery = "";
    ui.commandIndex = 0;

    if (shouldRender) {
      render();
    }

    focusBoardSearch({ select: true });
    return;
  }

  if (ui.commandOpen) {
    if (event.key === "ArrowDown") {
      event.preventDefault();
      const commandCount = getFilteredCommandActions().length;
      ui.commandIndex = commandCount ? Math.min(ui.commandIndex + 1, commandCount - 1) : 0;
      render();
      queueMicrotask(() => queryElement<HTMLInputElement>("#command-input").focus());
      return;
    }

    if (event.key === "ArrowUp") {
      event.preventDefault();
      ui.commandIndex = Math.max(ui.commandIndex - 1, 0);
      render();
      queueMicrotask(() => queryElement<HTMLInputElement>("#command-input").focus());
      return;
    }

    if (event.key === "Enter") {
      event.preventDefault();
      await runCommandPaletteSelection(ui.commandIndex);
      return;
    }

    if (event.key === "Escape") {
      event.preventDefault();
      closeCommandPalette();
      return;
    }
  }

  if (event.key === "Escape") {
    if (isTextInput(event.target)) {
      return;
    }

    if (ui.boardMenuOpen) {
      ui.boardMenuOpen = false;
      render();
      return;
    }

    if (ui.filterMenuOpen) {
      ui.filterMenuOpen = "";
      render();
      return;
    }

    ui.commandOpen = false;
    ui.selectedCardId = "";
    ui.detailFields = createDetailFieldState();
    render();
    return;
  }

  if (event.key === "/" && !isTextInput(event.target)) {
    event.preventDefault();
    focusBoardSearch();
  }
}

async function handleDragStart(event: DragEvent) {
  const target = event.target instanceof Element ? event.target : null;
  const card = target?.closest("[data-card-id]");
  const column = target?.closest("[data-column-id]");

  if (card instanceof HTMLElement) {
    clearDragIndicators();
    ui.drag = { cardId: card.dataset.cardId ?? "", kind: "card" };
    card.classList.add("is-dragging");
    if (event.dataTransfer) {
      event.dataTransfer.effectAllowed = "move";
    }
    event.dataTransfer?.setData("text/plain", JSON.stringify(ui.drag));
    return;
  }

  if (column instanceof HTMLElement) {
    clearDragIndicators();
    ui.drag = { columnId: column.dataset.columnId ?? "", kind: "column" };
    column.classList.add("is-dragging");
    if (event.dataTransfer) {
      event.dataTransfer.effectAllowed = "move";
    }
    event.dataTransfer?.setData("text/plain", JSON.stringify(ui.drag));
  }
}

function handleDragOver(event: DragEvent) {
  if (!ui.drag) {
    return;
  }

  const target = event.target instanceof Element ? event.target : null;
  const dropColumn = target?.closest("[data-drop-column-id]");
  const board = target?.closest(".board");

  if (ui.drag.kind === "card" && dropColumn instanceof HTMLElement) {
    event.preventDefault();
    if (event.dataTransfer) {
      event.dataTransfer.dropEffect = "move";
    }
    clearColumnDropIndicator();
    showCardDropIndicator(dropColumn, getCardDropIndex(dropColumn, event.clientY));
    return;
  }

  if (ui.drag.kind === "card") {
    clearCardDropIndicator();
  }

  if (ui.drag.kind === "column" && board instanceof HTMLElement) {
    event.preventDefault();
    if (event.dataTransfer) {
      event.dataTransfer.dropEffect = "move";
    }
    clearCardDropIndicator();
    showColumnDropIndicator(board, getColumnDropIndex(board, event.clientX));
    return;
  }

  if (ui.drag.kind === "column") {
    clearColumnDropIndicator();
  }
}

async function handleDrop(event: DragEvent) {
  if (!ui.drag) {
    return;
  }

  event.preventDefault();
  const target = event.target instanceof Element ? event.target : null;
  const drag = ui.drag;

  if (drag.kind === "card") {
    const dropColumn = target?.closest("[data-drop-column-id]");
    if (dropColumn instanceof HTMLElement) {
      const cardId = drag.cardId;
      const columnId = dropColumn.dataset.dropColumnId ?? "";
      const index = getCardDropIndex(dropColumn, event.clientY);
      clearDragState();
      await mutate(moveCard(ui.workspace, cardId, columnId, index));
      return;
    }
  }

  if (drag.kind === "column") {
    const board = target?.closest(".board");
    if (board instanceof HTMLElement) {
      const index = getColumnDropIndex(board, event.clientX);
      clearDragState();
      await mutate(moveColumn(ui.workspace, drag.columnId, index));
      return;
    }
  }

  clearDragState();
}

async function handleColumnTitleBlur(target: HTMLInputElement) {
  const columnId = target.dataset.columnTitle ?? "";

  try {
    await mutate(updateColumn(ui.workspace, columnId, { title: target.value }));
  } catch (error) {
    showToast(error instanceof Error ? error.message : "Could not rename column");
    const column = ui.workspace.columns.find((entry) => entry.id === columnId);
    if (column) {
      target.value = column.title;
    }
  }
}

async function handleBoardTitleBlur(target: HTMLInputElement) {
  const board = getActiveBoard(ui.workspace);
  const name = target.value.trim();

  if (!name) {
    target.value = board.name;
    return;
  }

  if (name === board.name) {
    return;
  }

  await mutate(
    renameBoard(ui.workspace, {
      boardId: board.id,
      name,
    }),
  );
}

document.addEventListener(
  "focusout",
  (event) => {
    const target = event.target;
    if (target instanceof HTMLInputElement && target.dataset.columnTitle) {
      void handleColumnTitleBlur(target);
    }
    if (target instanceof HTMLInputElement && target.id === "board-title-input") {
      void handleBoardTitleBlur(target);
    }
  },
  true,
);

function getCardDropIndex(dropColumn: HTMLElement, clientY: number): number {
  const cards = [...dropColumn.querySelectorAll<HTMLElement>(".kanban-card:not(.is-dragging)")];
  const afterCard = cards.find((card) => {
    const rect = card.getBoundingClientRect();
    return clientY < rect.top + rect.height / 2;
  });
  return afterCard ? cards.indexOf(afterCard) : cards.length;
}

function getColumnDropIndex(board: HTMLElement, clientX: number): number {
  const columns = [...board.querySelectorAll<HTMLElement>(".kanban-column:not(.is-dragging)")];
  const afterColumn = columns.find((column) => {
    const rect = column.getBoundingClientRect();
    return clientX < rect.left + rect.width / 2;
  });
  return afterColumn ? columns.indexOf(afterColumn) : columns.length;
}

function getVisibleCards(columnId: string): PlanCard[] {
  const cards = getColumnCards(ui.workspace, columnId);
  const query = ui.search.trim().toLowerCase();

  return cards.filter((card) => cardMatchesFilters(card, query));
}

async function addCoverImageFromFile(cardId: string, file: File): Promise<void> {
  try {
    const image = await prepareImageAsset(file);
    const withAsset = addAsset(ui.workspace, image);
    const asset = withAsset.assets.at(-1);

    if (!asset) {
      return;
    }

    const withCover = updateCard(withAsset, cardId, { coverAssetId: asset.id });
    if (await mutate(withCover)) {
      ui.selectedCardId = cardId;
      showToast("Image added");
    }
  } catch (error) {
    showToast(error instanceof Error ? error.message : "Image could not be processed.");
  }
}

async function postSelectedCardComment(): Promise<void> {
  const input = queryElement<HTMLInputElement>("#comment-input");
  const text = input.value.trim();
  const cardId = ui.selectedCardId;

  if (!text) {
    return;
  }

  let nextWorkspace: PlanWorkspace;
  try {
    nextWorkspace = addCardComment(ui.workspace, { cardId, text });
  } catch (error) {
    showToast(error instanceof Error ? error.message : "Could not post comment");
    return;
  }

  if (await mutate(nextWorkspace)) {
    ui.selectedCardId = cardId;
    showToast("Comment posted");
  }
}

async function addMemberFromDetailInput(): Promise<void> {
  const input = queryElement<HTMLInputElement>("#member-input");
  const name = input.value.trim();
  const cardId = input.dataset.cardId ?? ui.selectedCardId;
  const card = ui.workspace.cards.find((entry) => entry.id === cardId);

  if (!name) {
    return;
  }

  ui.detailFields.assignees = true;
  const existingMember = ui.workspace.members.find(
    (member) => member.name.trim().toLowerCase() === name.toLowerCase(),
  );
  const nextWorkspace = existingMember ? ui.workspace : addMember(ui.workspace, { name });
  const member =
    existingMember ??
    nextWorkspace.members.find(
      (entry) => !ui.workspace.members.some((memberEntry) => memberEntry.id === entry.id),
    );
  const assignedWorkspace =
    card && member
      ? updateCard(nextWorkspace, cardId, {
          assigneeIds: [...new Set([...card.assigneeIds, member.id])],
        })
      : nextWorkspace;

  if (await mutate(assignedWorkspace, { preserveDetailScroll: true })) {
    ui.selectedCardId = cardId;
  }
}

async function addLabelFromDetailInput(): Promise<void> {
  const input = queryElement<HTMLInputElement>("#label-input");
  const name = input.value.trim();
  const cardId = input.dataset.cardId ?? ui.selectedCardId;
  const card = ui.workspace.cards.find((entry) => entry.id === cardId);

  if (!name || !card) {
    return;
  }

  ui.detailFields.labels = true;
  const existingLabel = ui.workspace.labels.find(
    (label) =>
      label.boardId === card.boardId && label.name.trim().toLowerCase() === name.toLowerCase(),
  );
  const nextWorkspace = existingLabel
    ? ui.workspace
    : addLabel(ui.workspace, { boardId: card.boardId, name });
  const label =
    existingLabel ??
    nextWorkspace.labels.find(
      (entry) => !ui.workspace.labels.some((labelEntry) => labelEntry.id === entry.id),
    );

  if (!label) {
    return;
  }

  if (
    await mutate(
      updateCard(nextWorkspace, cardId, {
        labelIds: [...new Set([...card.labelIds, label.id])],
      }),
      { preserveDetailScroll: true },
    )
  ) {
    ui.selectedCardId = cardId;
  }
}

async function addChecklistFromDetailInput(): Promise<void> {
  const input = queryElement<HTMLInputElement>("#checklist-input");
  const text = input.value.trim();
  const cardId = input.dataset.cardId ?? ui.selectedCardId;

  if (!text) {
    return;
  }

  ui.detailFields.checklist = true;
  if (
    await mutate(addChecklistItem(ui.workspace, { cardId, text }), { preserveDetailScroll: true })
  ) {
    ui.selectedCardId = cardId;
  }
}

async function updateCardLabelChoice(
  cardId: string,
  labelId: string,
  checked: boolean,
): Promise<void> {
  const card = ui.workspace.cards.find((entry) => entry.id === cardId);

  if (!card) {
    return;
  }

  ui.detailFields.labels = true;
  const labelIds = checked
    ? [...new Set([...card.labelIds, labelId])]
    : card.labelIds.filter((id) => id !== labelId);

  if (
    await mutate(updateCard(ui.workspace, cardId, { labelIds }), { preserveDetailScroll: true })
  ) {
    ui.selectedCardId = cardId;
  }
}

async function updateCardMemberChoice(
  cardId: string,
  memberId: string,
  checked: boolean,
): Promise<void> {
  const card = ui.workspace.cards.find((entry) => entry.id === cardId);

  if (!card) {
    return;
  }

  ui.detailFields.assignees = true;
  const assigneeIds = checked
    ? [...new Set([...card.assigneeIds, memberId])]
    : card.assigneeIds.filter((id) => id !== memberId);

  if (
    await mutate(updateCard(ui.workspace, cardId, { assigneeIds }), {
      preserveDetailScroll: true,
    })
  ) {
    ui.selectedCardId = cardId;
  }
}

async function removeLabelFromWorkspace(labelId: string): Promise<void> {
  if (!labelId) {
    return;
  }

  ui.detailFields.labels = true;
  if (await mutate(removeLabel(ui.workspace, labelId), { preserveDetailScroll: true })) {
    showToast("Label removed");
  }
}

async function removeMemberFromWorkspace(memberId: string): Promise<void> {
  if (!memberId) {
    return;
  }

  ui.detailFields.assignees = true;
  if (await mutate(removeMember(ui.workspace, memberId), { preserveDetailScroll: true })) {
    showToast("Person removed");
  }
}

async function removeChecklistItemFromCard(cardId: string, itemId: string): Promise<void> {
  if (!cardId || !itemId) {
    return;
  }

  ui.detailFields.checklist = true;
  if (
    await mutate(removeChecklistItem(ui.workspace, { cardId, itemId }), {
      preserveDetailScroll: true,
    })
  ) {
    ui.selectedCardId = cardId;
  }
}

interface MutateOptions {
  resolveConflict?: (latestWorkspace: PlanWorkspace) => PlanWorkspace;
  preserveDetailScroll?: boolean;
}

async function mutate(nextWorkspace: PlanWorkspace, options: MutateOptions = {}): Promise<boolean> {
  if (isAuthRequired()) {
    return false;
  }

  const detailScrollTop = options.preserveDetailScroll ? getDetailScrollTop() : null;
  ui.workspace = nextWorkspace;
  const persisted = await persist(options);
  render();
  if (detailScrollTop !== null) {
    restoreDetailScroll(detailScrollTop);
  }
  return persisted;
}

let persistChain: Promise<boolean> = Promise.resolve(true);

async function persist(options: MutateOptions = {}): Promise<boolean> {
  const result = persistChain.then(() => persistWorkspace(options));
  persistChain = result.catch(() => false);
  return result;
}

async function persistWorkspace(options: MutateOptions = {}): Promise<boolean> {
  if (ui.config.mode === "api") {
    ui.syncStatus = "syncing";
  }

  try {
    await ui.repository.save(ui.workspace);
    ui.authRequired = false;
    ui.syncStatus = ui.config.mode === "api" ? "live" : "local";
    return true;
  } catch (error) {
    if (error instanceof AuthenticationRequiredError) {
      ui.auth = createAuthState({
        error: true,
        message: "Sign in to continue.",
      });
      ui.authRequired = true;
      ui.currentUserEmail = "";
      ui.selectedCardId = "";
      ui.commandOpen = false;
      ui.syncStatus = "offline";
      return false;
    }

    if (error instanceof WorkspaceConflictError) {
      if (options.resolveConflict) {
        ui.workspace = options.resolveConflict(error.workspace);

        try {
          await ui.repository.save(ui.workspace);
          ui.authRequired = false;
          ui.remoteReloadPending = false;
          ui.syncStatus = ui.config.mode === "api" ? "live" : "local";
          return true;
        } catch (retryError) {
          if (retryError instanceof WorkspaceConflictError) {
            adoptWorkspace(retryError.workspace);
          }
          ui.remoteReloadPending = false;
          ui.syncStatus = "conflict";
          showToast("Board changed elsewhere");
          return false;
        }
      }

      adoptWorkspace(error.workspace);
      ui.remoteReloadPending = false;
      ui.syncStatus = "conflict";
      showToast("Board changed elsewhere");
      return false;
    }

    ui.syncStatus = ui.config.mode === "api" ? "offline" : "local";
    showToast(error instanceof Error ? error.message : "Could not save workspace");
    return false;
  }
}

async function switchActiveBoard(boardId: string) {
  if (!ui.workspace.boards.some((board) => board.id === boardId && !board.archived)) {
    return;
  }

  ui.workspace = { ...ui.workspace, activeBoardId: boardId };
  ui.boardMenuOpen = false;
  ui.filterMenuOpen = "";
  ui.selectedCardId = "";
  ui.detailFields = createDetailFieldState();
  localStorage.setItem("mikroplan-active-board-id", boardId);
  if (ui.config.mode !== "api") {
    await persist();
  }
  await applyPendingRemoteReload();
  render();
}

async function reloadWorkspaceFromServer(message?: string): Promise<void> {
  if (!(ui.repository instanceof HttpPlanRepository)) {
    return;
  }

  ui.syncStatus = "syncing";
  render();

  try {
    const workspace = await ui.repository.load();

    if (workspace) {
      adoptWorkspace(workspace);
    }

    ui.remoteReloadPending = false;
    ui.authRequired = false;
    ui.syncStatus = "live";
    render();

    if (message) {
      showToast(message);
    }
  } catch (error) {
    if (error instanceof AuthenticationRequiredError) {
      ui.auth = createAuthState({
        error: true,
        message: "Sign in to continue.",
      });
      ui.authRequired = true;
      ui.currentUserEmail = "";
      ui.selectedCardId = "";
      ui.syncStatus = "offline";
      render();
      return;
    }

    ui.syncStatus = "offline";
    render();
    showToast(error instanceof Error ? error.message : "Live sync disconnected");
  }
}

async function applyPendingRemoteReload(): Promise<void> {
  if (!ui.remoteReloadPending || isEditingDetailForm()) {
    return;
  }

  await reloadWorkspaceFromServer("Board updated");
}

function adoptWorkspace(workspace: PlanWorkspace): void {
  const activeBoardId = ui.workspace.activeBoardId;
  const selectedCardId = ui.selectedCardId;
  const activeBoardExists = workspace.boards.some(
    (board) => board.id === activeBoardId && !board.archived,
  );
  ui.workspace = activeBoardExists ? { ...workspace, activeBoardId } : workspace;

  if (
    selectedCardId &&
    !ui.workspace.cards.some((card) => card.id === selectedCardId && !card.archived)
  ) {
    ui.selectedCardId = "";
    ui.detailFields = createDetailFieldState();
  }
}

function isEditingDetailForm(): boolean {
  const activeElement = document.activeElement;
  return (
    activeElement instanceof HTMLElement &&
    (Boolean(activeElement.closest(".detail-panel, .quick-card-form")) ||
      activeElement.matches("#board-title-input, [data-column-title]"))
  );
}

function clearDragState() {
  ui.drag = null;
  clearDragIndicators();
  for (const element of document.querySelectorAll(".is-dragging")) {
    element.classList.remove("is-dragging");
  }
}

function showCardDropIndicator(dropColumn: HTMLElement, index: number): void {
  clearCardDropIndicator();
  const cardList = dropColumn.querySelector<HTMLElement>(".card-list");

  if (!cardList) {
    return;
  }

  const marker = document.createElement("div");
  marker.className = "card-drop-marker";
  marker.setAttribute("aria-hidden", "true");
  dropColumn.classList.add("is-card-drop-target");

  const cards = [...cardList.querySelectorAll<HTMLElement>(".kanban-card:not(.is-dragging)")];
  const targetIndex = Math.max(0, Math.min(index, cards.length));
  const beforeCard = cards[targetIndex];

  if (beforeCard) {
    cardList.insertBefore(marker, beforeCard);
    return;
  }

  cardList.append(marker);
}

function showColumnDropIndicator(board: HTMLElement, index: number): void {
  clearColumnDropIndicator();
  const columns = [...board.querySelectorAll<HTMLElement>(".kanban-column:not(.is-dragging)")];

  if (columns.length === 0) {
    return;
  }

  board.classList.add("is-column-drop-board");
  const targetIndex = Math.max(0, Math.min(index, columns.length));
  const beforeColumn = columns[targetIndex];

  if (beforeColumn) {
    beforeColumn.classList.add("is-column-drop-before");
    return;
  }

  columns[columns.length - 1]?.classList.add("is-column-drop-after");
}

function clearDragIndicators(): void {
  clearCardDropIndicator();
  clearColumnDropIndicator();
}

function clearCardDropIndicator(): void {
  for (const marker of document.querySelectorAll(".card-drop-marker")) {
    marker.remove();
  }

  for (const column of document.querySelectorAll(".is-card-drop-target")) {
    column.classList.remove("is-card-drop-target");
  }
}

function clearColumnDropIndicator(): void {
  for (const board of document.querySelectorAll(".is-column-drop-board")) {
    board.classList.remove("is-column-drop-board");
  }

  for (const column of document.querySelectorAll(".is-column-drop-before, .is-column-drop-after")) {
    column.classList.remove("is-column-drop-before", "is-column-drop-after");
  }
}

function renderLabelDot(label: PlanLabel) {
  return `<span class="label-dot" title="${escapeHtml(label.name)}" style="--label-color:${escapeHtml(label.color)}"></span>`;
}

function getCardLabels(card: PlanCard): PlanLabel[] {
  return ui.workspace.labels.filter((label) => card.labelIds.includes(label.id));
}

function getCardAssignees(card: PlanCard): PlanMember[] {
  return ui.workspace.members.filter((member) => card.assigneeIds.includes(member.id));
}

function getCardCoverAsset(card: PlanCard): PlanAsset | null {
  return ui.workspace.assets.find((asset) => asset.id === card.coverAssetId) ?? null;
}

function formatMemberNames(members: PlanMember[]): string {
  const names = members.map((member) => member.name);

  if (names.length <= 2) {
    return names.join(", ");
  }

  return `${names.slice(0, 2).join(", ")} +${names.length - 2}`;
}

function cardMatchesFilters(card: PlanCard, query: string): boolean {
  const labels = getCardLabels(card);
  const members = getCardAssignees(card);

  if (query) {
    const searchable = [
      card.title,
      card.description,
      labels.map((label) => label.name).join(" "),
      members.map((member) => member.name).join(" "),
    ];

    if (!searchable.some((value) => value.toLowerCase().includes(query))) {
      return false;
    }
  }

  if (ui.filters.dueStart && (!card.dueDate || card.dueDate < ui.filters.dueStart)) {
    return false;
  }

  if (ui.filters.dueEnd && (!card.dueDate || card.dueDate > ui.filters.dueEnd)) {
    return false;
  }

  if (ui.filters.assigneeId === "assigned" && card.assigneeIds.length === 0) {
    return false;
  }

  if (ui.filters.assigneeId === "unassigned" && card.assigneeIds.length > 0) {
    return false;
  }

  if (
    ui.filters.assigneeId &&
    !["assigned", "unassigned"].includes(ui.filters.assigneeId) &&
    !card.assigneeIds.includes(ui.filters.assigneeId)
  ) {
    return false;
  }

  if (ui.filters.labelId === "unlabeled" && card.labelIds.length > 0) {
    return false;
  }

  if (
    ui.filters.labelId &&
    ui.filters.labelId !== "unlabeled" &&
    !card.labelIds.includes(ui.filters.labelId)
  ) {
    return false;
  }

  return true;
}

function downloadText(filename: string, content: string, mimeType: string) {
  const blob = new Blob([content], { type: mimeType });
  downloadBlob(filename, blob);
}

function downloadBlob(filename: string, blob: Blob) {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  anchor.click();
  URL.revokeObjectURL(url);
}

async function completeMagicLinkIfPresent(
  repository: HttpPlanRepository,
): Promise<AuthNotice | null> {
  const url = new URL(window.location.href);
  const token = url.searchParams.get("token");
  const email = url.searchParams.get("email");

  if (!token || !email) {
    return null;
  }

  try {
    await repository.verifyMagicLink(email, token);
    return { error: false, message: "Signed in." };
  } catch (error) {
    return {
      error: true,
      message: error instanceof Error ? error.message : "Could not verify magic link.",
    };
  } finally {
    url.searchParams.delete("token");
    url.searchParams.delete("email");
    history.replaceState(null, "", `${url.pathname}${url.search}`);
  }
}

function applyTheme() {
  document.documentElement.dataset.theme = ui.theme;
}

function restoreTheme(): "light" | "dark" {
  const value = localStorage.getItem("mikroplan-theme");
  if (value === "light" || value === "dark") {
    return value;
  }

  return matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
}

function restoreActiveBoard(workspace: PlanWorkspace): PlanWorkspace {
  const activeBoardId = localStorage.getItem("mikroplan-active-board-id");

  if (
    activeBoardId &&
    workspace.boards.some((board) => board.id === activeBoardId && !board.archived)
  ) {
    return { ...workspace, activeBoardId };
  }

  return workspace;
}

function createDetailFieldState(): DetailFieldState {
  return {
    assignees: false,
    checklist: false,
    dueDate: false,
    labels: false,
  };
}

function createAuthState(overrides: Partial<AuthUiState> = {}): AuthUiState {
  return {
    email: "",
    error: false,
    message: "",
    pending: false,
    sent: false,
    ...overrides,
  };
}

function createBoardFilters(): BoardFilters {
  return {
    assigneeId: "",
    dueEnd: "",
    dueStart: "",
    labelId: "",
  };
}

function applyBoardFilters(filters: Partial<BoardFilters>) {
  ui.filterMenuOpen = "";
  ui.filters = {
    ...ui.filters,
    ...filters,
  };
  render();
}

function clearBoardFilters() {
  ui.search = "";
  ui.filterMenuOpen = "";
  ui.filters = createBoardFilters();
  render();
}

function clearBoardFilter(key: string) {
  if (key === "search") {
    ui.search = "";
  }

  if (key === "due") {
    ui.filters.dueStart = "";
    ui.filters.dueEnd = "";
  }

  if (key === "assignee") {
    ui.filters.assigneeId = "";
  }

  if (key === "label") {
    ui.filters.labelId = "";
  }

  render();
}

function hasActiveFilters(): boolean {
  return Boolean(
    ui.search.trim() ||
      ui.filters.assigneeId ||
      ui.filters.dueEnd ||
      ui.filters.dueStart ||
      ui.filters.labelId,
  );
}

function getActiveFilterSummaries(boardId: string): Array<{ key: string; label: string }> {
  const filters: Array<{ key: string; label: string }> = [];

  if (ui.search.trim()) {
    filters.push({ key: "search", label: `Search: ${ui.search.trim()}` });
  }

  const dueLabel = formatDueFilterLabel();
  if (dueLabel) {
    filters.push({ key: "due", label: `Due ${dueLabel}` });
  }

  const assigneeLabel = formatAssigneeFilterLabel();
  if (assigneeLabel) {
    filters.push({ key: "assignee", label: assigneeLabel });
  }

  const labelLabel = formatLabelFilterLabel(boardId);
  if (labelLabel) {
    filters.push({ key: "label", label: labelLabel });
  }

  return filters;
}

function formatCardCount(visibleCount: number, totalCount: number, filtersActive: boolean): string {
  const noun = totalCount === 1 ? "card" : "cards";

  if (filtersActive) {
    return `${visibleCount} of ${totalCount} ${noun}`;
  }

  return `${visibleCount} ${visibleCount === 1 ? "card" : "cards"}`;
}

function formatDueFilterLabel(): string {
  if (ui.filters.dueStart && ui.filters.dueEnd) {
    return `${formatDate(ui.filters.dueStart)} - ${formatDate(ui.filters.dueEnd)}`;
  }

  if (ui.filters.dueStart) {
    return `from ${formatDate(ui.filters.dueStart)}`;
  }

  if (ui.filters.dueEnd) {
    return `until ${formatDate(ui.filters.dueEnd)}`;
  }

  return "";
}

function formatAssigneeFilterLabel(): string {
  if (ui.filters.assigneeId === "assigned") {
    return "Assigned";
  }

  if (ui.filters.assigneeId === "unassigned") {
    return "Unassigned";
  }

  const member = ui.workspace.members.find((entry) => entry.id === ui.filters.assigneeId);
  return member?.name ?? "";
}

function formatLabelFilterLabel(boardId: string): string {
  if (ui.filters.labelId === "unlabeled") {
    return "Unlabeled";
  }

  const label = ui.workspace.labels.find(
    (entry) => entry.boardId === boardId && entry.id === ui.filters.labelId,
  );
  return label?.name ?? "";
}

function isAuthRequired(): boolean {
  return ui.config.mode === "api" && ui.config.authEnabled && ui.authRequired;
}

function normalizeCommandText(value: string): string {
  return value.trim().toLowerCase();
}

function commandMatchesQuery(command: CommandAction, query: string): boolean {
  const haystack = normalizeCommandText(
    `${command.title} ${command.detail} ${command.keywords ?? ""} ${command.shortcut ?? ""}`,
  );

  if (haystack.includes(query)) {
    return true;
  }

  return query.split(/\s+/).every((token) => haystack.includes(token));
}

function confirmWorkItemArchive(card: PlanCard): boolean {
  return window.confirm(`Archive work item "${card.title}"?`);
}

function confirmColumnArchive(columnTitle: string, cardCount: number): boolean {
  const itemText = `${cardCount} work item${cardCount === 1 ? "" : "s"}`;
  return window.confirm(`Archive column "${columnTitle}"?\n\nThis will also archive ${itemText}.`);
}

function showToast(message: string) {
  const toast = document.createElement("div");
  toast.className = "toast";
  toast.textContent = message;
  toastRoot.append(toast);
  window.setTimeout(() => toast.remove(), 2600);
}

function formatDate(value: string): string {
  return new Date(`${value}T00:00:00`).toLocaleDateString(undefined, {
    day: "numeric",
    month: "short",
  });
}

function getTodayDateInputValue(): string {
  const today = new Date();
  const year = today.getFullYear();
  const month = String(today.getMonth() + 1).padStart(2, "0");
  const day = String(today.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function formatRelativeDate(value: string): string {
  const timestamp = Date.parse(value);

  if (!Number.isFinite(timestamp)) {
    return "";
  }

  const seconds = Math.max(0, Math.floor((Date.now() - timestamp) / 1000));

  if (seconds < 60) {
    return "now";
  }

  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) {
    return `${minutes}m`;
  }

  const hours = Math.floor(minutes / 60);
  if (hours < 24) {
    return `${hours}h`;
  }

  return new Date(timestamp).toLocaleDateString(undefined, {
    day: "numeric",
    month: "short",
  });
}

function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#039;");
}

function isTextInput(target: EventTarget | null): boolean {
  return (
    target instanceof HTMLInputElement ||
    target instanceof HTMLTextAreaElement ||
    target instanceof HTMLSelectElement
  );
}

function queryElement<T extends Element>(selector: string): T {
  const element = document.querySelector<T>(selector);

  if (!element) {
    throw new Error(`Missing element: ${selector}`);
  }

  return element;
}

function focusBoardSearch({ select = false }: { select?: boolean } = {}) {
  queueMicrotask(() => {
    const input = queryElement<HTMLInputElement>("#board-search");

    input.focus();

    if (select) {
      input.select();
    }
  });
}

function getDetailScrollTop(): number | null {
  return document.querySelector<HTMLElement>(".detail-panel")?.scrollTop ?? null;
}

function restoreDetailScroll(scrollTop: number) {
  queueMicrotask(() => {
    const panel = document.querySelector<HTMLElement>(".detail-panel");

    if (panel) {
      panel.scrollTop = scrollTop;
    }
  });
}

function restoreInputSelection(selector: string, start: number | null, end: number | null) {
  queueMicrotask(() => {
    const input = queryElement<HTMLInputElement>(selector);
    const selectionStart = Math.min(start ?? input.value.length, input.value.length);
    const selectionEnd = Math.min(end ?? selectionStart, input.value.length);

    input.focus();
    input.setSelectionRange(selectionStart, selectionEnd);
  });
}
