import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  createDefaultWorkspace,
  normalizeWorkspace,
  type PlanWorkspace,
} from "../../../shared/plan.js";

export interface WorkspaceSnapshot {
  revision: number;
  updatedAt: string;
  workspace: PlanWorkspace;
}

export class WorkspaceRevisionConflictError extends Error {
  constructor(readonly snapshot: WorkspaceSnapshot) {
    super("Workspace has changed since it was loaded.");
    this.name = "WorkspaceRevisionConflictError";
  }
}

interface WorkspaceSnapshotRow {
  json: string;
  revision: number;
  updated_at: string;
}

export class MikroPlanDatabase {
  private readonly database: DatabaseSync;

  constructor(filename: string) {
    if (filename !== ":memory:") {
      mkdirSync(dirname(filename), { recursive: true });
    }

    this.database = new DatabaseSync(filename);
    this.database.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA foreign_keys = ON;
      PRAGMA synchronous = NORMAL;
    `);
  }

  migrate(): void {
    this.database.exec(`
      CREATE TABLE IF NOT EXISTS workspace_snapshot (
        id TEXT PRIMARY KEY,
        json TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        revision INTEGER NOT NULL DEFAULT 0
      );
    `);

    const columns = this.database.prepare("PRAGMA table_info(workspace_snapshot)").all() as {
      name: string;
    }[];

    if (!columns.some((column) => column.name === "revision")) {
      this.database.exec(
        "ALTER TABLE workspace_snapshot ADD COLUMN revision INTEGER NOT NULL DEFAULT 0;",
      );
    }
  }

  loadWorkspace(): PlanWorkspace {
    return this.loadWorkspaceSnapshot().workspace;
  }

  loadWorkspaceSnapshot(): WorkspaceSnapshot {
    const row = this.database
      .prepare("SELECT json, revision, updated_at FROM workspace_snapshot WHERE id = ?")
      .get("default") as WorkspaceSnapshotRow | undefined;

    if (!row) {
      const workspace = createDefaultWorkspace();
      return this.saveWorkspace(workspace);
    }

    const workspace = normalizeWorkspace(JSON.parse(row.json));
    return {
      revision: row.revision,
      updatedAt: row.updated_at,
      workspace,
    };
  }

  saveWorkspace(workspace: PlanWorkspace, expectedRevision?: number | null): WorkspaceSnapshot {
    const current = this.getWorkspaceSnapshotRow();

    if (typeof expectedRevision === "number" && current && current.revision !== expectedRevision) {
      throw new WorkspaceRevisionConflictError(rowToSnapshot(current));
    }

    const normalized = normalizeWorkspace(workspace);
    const revision = (current?.revision ?? 0) + 1;
    this.database
      .prepare(
        `
          INSERT INTO workspace_snapshot (id, json, updated_at, revision)
          VALUES (?, ?, ?, ?)
          ON CONFLICT(id) DO UPDATE SET
            json = excluded.json,
            updated_at = excluded.updated_at,
            revision = excluded.revision
        `,
      )
      .run("default", JSON.stringify(normalized), normalized.updatedAt, revision);

    return {
      revision,
      updatedAt: normalized.updatedAt,
      workspace: normalized,
    };
  }

  close(): void {
    this.database.close();
  }

  private getWorkspaceSnapshotRow(): WorkspaceSnapshotRow | undefined {
    return this.database
      .prepare("SELECT json, revision, updated_at FROM workspace_snapshot WHERE id = ?")
      .get("default") as WorkspaceSnapshotRow | undefined;
  }
}

function rowToSnapshot(row: WorkspaceSnapshotRow): WorkspaceSnapshot {
  return {
    revision: row.revision,
    updatedAt: row.updated_at,
    workspace: normalizeWorkspace(JSON.parse(row.json)),
  };
}
