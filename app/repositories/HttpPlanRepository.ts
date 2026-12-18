import { normalizeWorkspace, type PlanWorkspace } from "../../shared/plan.js";
import type { RuntimeConfig } from "../config.js";
import type { PlanRepository } from "./PlanRepository.js";

const legacyTokenKey = "mikroplan_access_token";
const clientIdKey = "mikroplan_client_id";

export interface AuthSession {
  authEnabled: boolean;
  authenticated: boolean;
  user?: {
    email: string;
    role: string;
  };
}

export interface WorkspaceEvent {
  payload: {
    clientId?: string;
    connectionId?: string;
    revision?: number;
    sourceClientId?: string;
    timestamp: string;
    updatedAt?: string;
  };
  type: "CONNECTED" | "WORKSPACE_UPDATED" | "DISCONNECTED";
}

export class WorkspaceConflictError extends Error {
  constructor(
    message: string,
    readonly revision: number,
    readonly workspace: PlanWorkspace,
  ) {
    super(message);
    this.name = "WorkspaceConflictError";
  }
}

export class AuthenticationRequiredError extends Error {
  constructor(message = "Authentication is required.") {
    super(message);
    this.name = "AuthenticationRequiredError";
  }
}

export class HttpPlanRepository implements PlanRepository {
  private readonly clientId = getOrCreateClientId();
  private revision: number | null = null;

  constructor(private readonly config: RuntimeConfig) {}

  async load(): Promise<PlanWorkspace | null> {
    const response = await this.fetchApi("/api/workspace");

    if (response.status === 404) {
      return null;
    }

    if (response.status === 401) {
      throw new AuthenticationRequiredError(await readError(response));
    }

    if (!response.ok) {
      throw new Error(await readError(response));
    }

    this.revision = readRevision(response);
    return normalizeWorkspace(await response.json());
  }

  async save(workspace: PlanWorkspace): Promise<void> {
    const response = await this.fetchApi("/api/workspace", {
      body: JSON.stringify(normalizeWorkspace(workspace)),
      headers: { "content-type": "application/json" },
      method: "PUT",
    });

    if (response.status === 409) {
      const payload = await response.json();
      const latestWorkspace = normalizeWorkspace(payload.workspace);
      this.revision =
        typeof payload.revision === "number" ? payload.revision : readRevision(response);
      throw new WorkspaceConflictError(
        payload.error ?? "Workspace changed elsewhere.",
        this.revision ?? 0,
        latestWorkspace,
      );
    }

    if (response.status === 401) {
      throw new AuthenticationRequiredError(await readError(response));
    }

    if (!response.ok) {
      throw new Error(await readError(response));
    }

    this.revision = readRevision(response);
  }

  async requestMagicLink(email: string): Promise<{ message: string }> {
    const response = await this.fetchApi(this.getAuthRoute("magicLink"), {
      body: JSON.stringify({ email }),
      headers: { "content-type": "application/json" },
      method: "POST",
    });

    if (!response.ok) {
      throw new Error(await readError(response));
    }

    return response.json();
  }

  async verifyMagicLink(email: string, token: string): Promise<void> {
    const response = await this.fetchApi(this.getAuthRoute("verify"), {
      body: JSON.stringify({ email, token }),
      headers: { "content-type": "application/json" },
      method: "POST",
    });

    if (!response.ok) {
      throw new Error(await readError(response));
    }

    localStorage.removeItem(legacyTokenKey);
    await response.json();
  }

  async getSession(): Promise<AuthSession> {
    const response = await this.fetchApi(this.getAuthRoute("me"));

    if (!response.ok) {
      throw new Error(await readError(response));
    }

    return response.json();
  }

  async logout(): Promise<void> {
    await this.fetchApi(this.getAuthRoute("logout"), { method: "POST" }).catch(() => undefined);
    localStorage.removeItem(legacyTokenKey);
  }

  getClientId(): string {
    return this.clientId;
  }

  subscribeToWorkspaceEvents(listener: (event: WorkspaceEvent) => void): () => void {
    const url = new URL("/api/events", ensureTrailingSlash(this.config.apiBaseUrl));
    url.searchParams.set("clientId", this.clientId);

    const source = new EventSource(url, { withCredentials: true });
    source.onmessage = (event) => {
      try {
        const payload = JSON.parse(event.data) as WorkspaceEvent;
        if (typeof payload.type === "string" && payload.payload) {
          listener(payload);
        }
      } catch {
        // Keep the event stream alive if a proxy injects a malformed line.
      }
    };
    source.onerror = () => {
      listener({ payload: { timestamp: new Date().toISOString() }, type: "DISCONNECTED" });
    };

    return () => source.close();
  }

  private fetchApi(path: string, init: RequestInit = {}): Promise<Response> {
    const headers = new Headers(init.headers);

    headers.set("x-mikroplan-client-id", this.clientId);

    if (this.revision !== null && !headers.has("x-workspace-revision")) {
      headers.set("x-workspace-revision", String(this.revision));
      headers.set("if-match", `"workspace-${this.revision}"`);
    }

    return fetch(new URL(path, ensureTrailingSlash(this.config.apiBaseUrl)), {
      ...init,
      credentials: "include",
      headers,
    });
  }

  private getAuthRoute(name: keyof RuntimeConfig["auth"]["routes"]): string {
    return this.config.auth.routes[name];
  }
}

function readRevision(response: Response): number | null {
  const value = response.headers.get("x-workspace-revision");
  const revision = Number(value);
  return Number.isInteger(revision) && revision >= 0 ? revision : null;
}

async function readError(response: Response): Promise<string> {
  try {
    const payload = await response.json();
    return payload.error ?? payload.message ?? response.statusText;
  } catch {
    return response.statusText;
  }
}

function ensureTrailingSlash(value: string): string {
  return value.endsWith("/") ? value : `${value}/`;
}

function getOrCreateClientId(): string {
  try {
    const existing = sessionStorage.getItem(clientIdKey);

    if (existing) {
      return existing;
    }

    const created =
      typeof crypto.randomUUID === "function"
        ? crypto.randomUUID()
        : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
    sessionStorage.setItem(clientIdKey, created);
    return created;
  } catch {
    return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
  }
}
