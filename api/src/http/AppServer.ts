import { randomUUID } from "node:crypto";
import { createReadStream, statSync } from "node:fs";
import {
  createServer,
  type IncomingMessage,
  type OutgoingHttpHeaders,
  type Server,
  type ServerResponse,
} from "node:http";
import { isAbsolute, extname, relative, resolve } from "node:path";
import {
  moveCard,
  moveColumn,
  normalizeWorkspace,
  WorkspaceDataError,
} from "../../../shared/plan.js";
import { type MikroPlanAuth, MikroPlanAuthAccessDeniedError } from "../auth/MikroPlanAuth.js";
import type { MikroPlanConfig } from "../config.js";
import {
  type MikroPlanDatabase,
  WorkspaceRevisionConflictError,
  type WorkspaceSnapshot,
} from "../database/MikroPlanDatabase.js";

export interface AppServerOptions {
  auth: MikroPlanAuth;
  config: MikroPlanConfig;
  database: MikroPlanDatabase;
  staticRoot: string;
}

const MAGIC_LINK_RESPONSE = "If this email can sign in, you will receive a link shortly.";
const MAX_BODY_BYTES = 25 * 1024 * 1024;
const AUTH_RATE_LIMIT = 10;
const AUTH_RATE_LIMIT_WINDOW_MS = 15 * 60 * 1000;

interface SseClient {
  clientId: string;
  connectionId: string;
  keepAlive: NodeJS.Timeout;
  response: ServerResponse;
}

interface PublicRuntimeConfig {
  apiBaseUrl: string;
  auth: {
    enabled: boolean;
    mode: "local" | "magic-link";
    routes: {
      logout: string;
      magicLink: string;
      me: string;
      verify: string;
    };
  };
  authEnabled: boolean;
  mode: "api";
}

class HttpRequestError extends Error {
  constructor(
    readonly statusCode: number,
    message: string,
  ) {
    super(message);
    this.name = "HttpRequestError";
  }
}

class RateLimiter {
  private readonly hits = new Map<string, { count: number; resetAt: number }>();

  constructor(
    private readonly limit: number,
    private readonly windowMs: number,
  ) {}

  consume(key: string): boolean {
    const now = Date.now();

    if (this.hits.size > 10_000) {
      for (const [entryKey, entry] of this.hits) {
        if (entry.resetAt <= now) {
          this.hits.delete(entryKey);
        }
      }
    }

    const entry = this.hits.get(key);

    if (!entry || entry.resetAt <= now) {
      this.hits.set(key, { count: 1, resetAt: now + this.windowMs });
      return true;
    }

    entry.count += 1;
    return entry.count <= this.limit;
  }
}

export class AppServer {
  private readonly auth: MikroPlanAuth;
  private readonly authRateLimiter = new RateLimiter(AUTH_RATE_LIMIT, AUTH_RATE_LIMIT_WINDOW_MS);
  private readonly verifyRateLimiter = new RateLimiter(
    AUTH_RATE_LIMIT * 2,
    AUTH_RATE_LIMIT_WINDOW_MS,
  );
  private readonly config: MikroPlanConfig;
  private readonly database: MikroPlanDatabase;
  private readonly sseClients = new Map<string, SseClient>();
  private readonly staticRoot: string;
  private listeningPort: number;
  private server: Server | null = null;

  constructor(options: AppServerOptions) {
    this.auth = options.auth;
    this.config = options.config;
    this.database = options.database;
    this.listeningPort = options.config.port;
    this.staticRoot = options.staticRoot;
  }

  async start(): Promise<void> {
    this.server = createServer((request, response) => {
      void this.handleRequest(request, response);
    });

    await new Promise<void>((resolve, reject) => {
      this.server?.once("error", reject);
      this.server?.listen(this.config.port, this.config.host, () => {
        const address = this.server?.address();
        if (address && typeof address === "object") {
          this.listeningPort = address.port;
        }
        resolve();
      });
    });
  }

  async stop(): Promise<void> {
    if (!this.server) {
      return;
    }

    for (const client of this.sseClients.values()) {
      this.closeSseClient(client.connectionId);
    }

    await new Promise<void>((resolve, reject) => {
      this.server?.close((error) => (error ? reject(error) : resolve()));
      this.server?.closeIdleConnections();
    });
    this.server = null;
  }

  getBaseUrl(): string {
    return `http://${this.config.host}:${this.listeningPort}`;
  }

  private async handleRequest(request: IncomingMessage, response: ServerResponse): Promise<void> {
    if (!request.url || !request.method) {
      sendJson(response, 400, { error: "Invalid request." });
      return;
    }

    applyCors(request, response, this.config.appUrl);
    applySecurityHeaders(response);

    if (request.method === "OPTIONS") {
      response.writeHead(204).end();
      return;
    }

    const url = new URL(request.url, this.getBaseUrl());

    try {
      if (await this.handleSystemRoutes(request, response, url)) {
        return;
      }

      if (await this.handleAuthRoutes(request, response, url)) {
        return;
      }

      if (await this.handleWorkspaceRoutes(request, response, url)) {
        return;
      }

      if (request.method === "GET" && serveStatic(this.staticRoot, url.pathname, response)) {
        return;
      }

      sendJson(response, 404, { error: "Not found." });
    } catch (error) {
      if (error instanceof WorkspaceRevisionConflictError) {
        sendWorkspace(response, 409, error.snapshot, {
          error: error.message,
        });
        return;
      }

      if (error instanceof MikroPlanAuthAccessDeniedError) {
        sendJson(response, 401, { error: "Invalid or expired sign-in link." });
        return;
      }

      if (error instanceof WorkspaceDataError) {
        sendJson(response, 400, { error: error.message });
        return;
      }

      if (error instanceof HttpRequestError) {
        sendJson(response, error.statusCode, { error: error.message });
        return;
      }

      console.error("Unhandled error while handling request:", error);
      sendJson(response, 500, { error: "Unexpected server error." });
    }
  }

  private async handleSystemRoutes(
    request: IncomingMessage,
    response: ServerResponse,
    url: URL,
  ): Promise<boolean> {
    if (
      request.method === "GET" &&
      (url.pathname === "/api/health" || url.pathname === "/health")
    ) {
      sendJson(response, 200, {
        authEnabled: this.auth.isEnabled(),
        service: "mikroplan-api",
        status: "healthy",
        timestamp: new Date().toISOString(),
      });
      return true;
    }

    if (request.method === "GET" && url.pathname === "/config.json") {
      sendJson(response, 200, createPublicRuntimeConfig(this.getBaseUrl(), this.auth.isEnabled()));
      return true;
    }

    if (request.method === "GET" && url.pathname === "/api/openapi.json") {
      sendJson(response, 200, createOpenApiSchema(this.getBaseUrl()));
      return true;
    }

    return false;
  }

  private async handleAuthRoutes(
    request: IncomingMessage,
    response: ServerResponse,
    url: URL,
  ): Promise<boolean> {
    if (request.method === "GET" && url.pathname === "/api/auth/me") {
      const user = this.auth.requireUser(request);

      sendJson(response, 200, {
        authEnabled: this.auth.isEnabled(),
        authenticated: Boolean(user),
        user: user ?? undefined,
      });
      return true;
    }

    if (request.method === "POST" && url.pathname === "/api/auth/magic-link") {
      if (!this.auth.isEnabled()) {
        sendJson(response, 202, {
          message: "Authentication is disabled in local mode. No email was sent.",
        });
        return true;
      }

      if (!this.authRateLimiter.consume(rateLimitKey(request))) {
        sendJson(response, 429, { error: "Too many requests. Please try again later." });
        return true;
      }

      const input = await readJson<{ email?: string }>(request);
      const email = input.email?.trim() ?? "";

      if (!email) {
        sendJson(response, 400, { error: "Email is required." });
        return true;
      }

      try {
        await this.auth.requestMagicLink(email, this.config.appUrl);
      } catch (error) {
        if (error instanceof MikroPlanAuthAccessDeniedError) {
          sendJson(response, 202, { message: MAGIC_LINK_RESPONSE });
          return true;
        }

        console.error("Failed to request magic link:", error);
      }
      sendJson(response, 202, { message: MAGIC_LINK_RESPONSE });
      return true;
    }

    if (request.method === "POST" && url.pathname === "/api/auth/verify") {
      if (!this.verifyRateLimiter.consume(rateLimitKey(request))) {
        sendJson(response, 429, { error: "Too many requests. Please try again later." });
        return true;
      }

      const input = await readJson<{ email?: string; token?: string }>(request);
      const email = input.email?.trim() ?? "";
      const token = input.token?.trim() ?? "";

      if (!email || !token) {
        sendJson(response, 400, { error: "Email and token are required." });
        return true;
      }

      try {
        const credentials = await this.auth.verifyMagicLink(email, token);
        sendJson(response, 200, credentials, {
          "Set-Cookie": createAuthCookie(credentials.accessToken, this.config),
        });
      } catch (error) {
        if (!(error instanceof MikroPlanAuthAccessDeniedError)) {
          console.error("Magic link verification failed:", error);
        }
        sendJson(response, 401, { error: "Invalid or expired sign-in link." });
      }
      return true;
    }

    if (request.method === "POST" && url.pathname === "/api/auth/logout") {
      response.writeHead(204, {
        "Set-Cookie": createExpiredAuthCookie(this.config),
      });
      response.end();
      return true;
    }

    return false;
  }

  private async handleWorkspaceRoutes(
    request: IncomingMessage,
    response: ServerResponse,
    url: URL,
  ): Promise<boolean> {
    if (
      !url.pathname.startsWith("/api/workspace") &&
      url.pathname !== "/api/events" &&
      !url.pathname.startsWith("/api/cards/") &&
      !url.pathname.startsWith("/api/columns/")
    ) {
      return false;
    }

    if (!this.auth.requireUser(request)) {
      sendJson(response, 401, { error: "Authentication is required." });
      return true;
    }

    if (request.method === "GET" && url.pathname === "/api/events") {
      this.handleEventStream(request, response, url);
      return true;
    }

    if (request.method === "GET" && url.pathname === "/api/workspace") {
      sendWorkspace(response, 200, this.database.loadWorkspaceSnapshot());
      return true;
    }

    if (request.method === "PUT" && url.pathname === "/api/workspace") {
      const raw = await readJson(request);

      let workspace: ReturnType<typeof normalizeWorkspace>;

      try {
        workspace = normalizeWorkspace(raw);
      } catch {
        sendJson(response, 400, { error: "Workspace data is invalid." });
        return true;
      }

      const snapshot = this.database.saveWorkspace(workspace, getExpectedRevision(request));
      this.broadcastWorkspaceUpdate(snapshot, getClientId(request, url));
      sendWorkspace(response, 200, snapshot);
      return true;
    }

    const cardMoveMatch = url.pathname.match(/^\/api\/cards\/([^/]+)\/move$/);
    if (request.method === "POST" && cardMoveMatch) {
      const input = await readJson<{ targetColumnId?: string; targetIndex?: number }>(request);
      const workspace = moveCard(
        this.database.loadWorkspace(),
        decodeURIComponent(cardMoveMatch[1]),
        input.targetColumnId ?? "",
        Number(input.targetIndex ?? 0),
      );
      const snapshot = this.database.saveWorkspace(workspace, getExpectedRevision(request));
      this.broadcastWorkspaceUpdate(snapshot, getClientId(request, url));
      sendWorkspace(response, 200, snapshot);
      return true;
    }

    const columnMoveMatch = url.pathname.match(/^\/api\/columns\/([^/]+)\/move$/);
    if (request.method === "POST" && columnMoveMatch) {
      const input = await readJson<{ targetIndex?: number }>(request);
      const workspace = moveColumn(
        this.database.loadWorkspace(),
        decodeURIComponent(columnMoveMatch[1]),
        Number(input.targetIndex ?? 0),
      );
      const snapshot = this.database.saveWorkspace(workspace, getExpectedRevision(request));
      this.broadcastWorkspaceUpdate(snapshot, getClientId(request, url));
      sendWorkspace(response, 200, snapshot);
      return true;
    }

    sendJson(response, 404, { error: "Not found." });
    return true;
  }

  private handleEventStream(request: IncomingMessage, response: ServerResponse, url: URL): void {
    const connectionId = randomUUID();
    const clientId = getClientId(request, url) || connectionId;
    const keepAlive = setInterval(() => {
      if (response.writableEnded) {
        this.closeSseClient(connectionId);
        return;
      }

      response.write(": ping\n\n");
    }, 30000);

    const client: SseClient = {
      clientId,
      connectionId,
      keepAlive,
      response,
    };

    this.sseClients.set(connectionId, client);

    response.writeHead(200, {
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "Content-Type": "text/event-stream; charset=utf-8",
      "X-Accel-Buffering": "no",
    });
    response.write(":\n\n");
    writeSseEvent(response, {
      payload: {
        clientId,
        connectionId,
        revision: this.database.loadWorkspaceSnapshot().revision,
        timestamp: new Date().toISOString(),
      },
      type: "CONNECTED",
    });

    const cleanup = () => this.closeSseClient(connectionId);
    request.on("close", cleanup);
    request.on("error", cleanup);
    response.on("error", cleanup);
  }

  private broadcastWorkspaceUpdate(snapshot: WorkspaceSnapshot, sourceClientId: string): void {
    for (const client of this.sseClients.values()) {
      if (client.response.writableEnded) {
        this.closeSseClient(client.connectionId);
        continue;
      }

      writeSseEvent(client.response, {
        payload: {
          revision: snapshot.revision,
          sourceClientId,
          timestamp: new Date().toISOString(),
          updatedAt: snapshot.updatedAt,
        },
        type: "WORKSPACE_UPDATED",
      });
    }
  }

  private closeSseClient(connectionId: string): void {
    const client = this.sseClients.get(connectionId);

    if (!client) {
      return;
    }

    clearInterval(client.keepAlive);
    this.sseClients.delete(connectionId);

    if (!client.response.writableEnded) {
      client.response.end();
    }
  }
}

function applyCors(
  request: IncomingMessage,
  response: ServerResponse,
  allowedAppUrl: string,
): void {
  const origin = request.headers.origin;
  if (origin && origin === getUrlOrigin(allowedAppUrl)) {
    response.setHeader("Access-Control-Allow-Origin", origin);
    response.setHeader("Access-Control-Allow-Credentials", "true");
    response.setHeader("Vary", "Origin");
  }
  response.setHeader(
    "Access-Control-Allow-Headers",
    "authorization, content-type, if-match, x-mikroplan-client-id, x-workspace-revision",
  );
  response.setHeader("Access-Control-Allow-Methods", "GET, POST, PUT, OPTIONS");
}

function applySecurityHeaders(response: ServerResponse): void {
  response.setHeader("X-Content-Type-Options", "nosniff");
  response.setHeader("X-Frame-Options", "DENY");
  response.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
  response.setHeader(
    "Content-Security-Policy",
    [
      "default-src 'self'",
      "script-src 'self'",
      "style-src 'self' 'unsafe-inline'",
      "img-src 'self' data: blob:",
      "font-src 'self'",
      "connect-src 'self' http: https: ws: wss:",
      "manifest-src 'self'",
      "object-src 'none'",
      "base-uri 'self'",
      "frame-ancestors 'none'",
    ].join("; "),
  );
}

async function readJson<T = unknown>(request: IncomingMessage): Promise<T> {
  const chunks: Buffer[] = [];
  let size = 0;

  for await (const chunk of request) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    size += buffer.length;

    if (size > MAX_BODY_BYTES) {
      throw new HttpRequestError(413, "Request body is too large.");
    }

    chunks.push(buffer);
  }

  const source = Buffer.concat(chunks).toString("utf8");

  if (!source) {
    return {} as T;
  }

  try {
    return JSON.parse(source) as T;
  } catch {
    throw new HttpRequestError(400, "Request body must be valid JSON.");
  }
}

function sendJson(
  response: ServerResponse,
  statusCode: number,
  body: unknown,
  headers: OutgoingHttpHeaders = {},
): void {
  const json = JSON.stringify(body);
  response.writeHead(statusCode, {
    "content-length": Buffer.byteLength(json),
    "content-type": "application/json; charset=utf-8",
    ...headers,
  });
  response.end(json);
}

function sendWorkspace(
  response: ServerResponse,
  statusCode: number,
  snapshot: WorkspaceSnapshot,
  problem?: { error: string },
): void {
  sendJson(
    response,
    statusCode,
    problem
      ? {
          ...problem,
          revision: snapshot.revision,
          workspace: snapshot.workspace,
        }
      : snapshot.workspace,
    createWorkspaceHeaders(snapshot),
  );
}

function createWorkspaceHeaders(snapshot: WorkspaceSnapshot): Record<string, string> {
  return {
    ETag: createWorkspaceEtag(snapshot.revision),
    "X-Workspace-Revision": String(snapshot.revision),
  };
}

function createAuthCookie(accessToken: string, config: MikroPlanConfig): string {
  return [
    `mikroplan_access_token=${encodeURIComponent(accessToken)}`,
    "Path=/",
    "HttpOnly",
    "SameSite=Lax",
    `Max-Age=${config.auth.jwtExpirySeconds}`,
    isSecureAppUrl(config.appUrl) ? "Secure" : "",
  ]
    .filter(Boolean)
    .join("; ");
}

function createExpiredAuthCookie(config: MikroPlanConfig): string {
  return [
    "mikroplan_access_token=",
    "Path=/",
    "HttpOnly",
    "SameSite=Lax",
    "Max-Age=0",
    isSecureAppUrl(config.appUrl) ? "Secure" : "",
  ]
    .filter(Boolean)
    .join("; ");
}

function isSecureAppUrl(appUrl: string): boolean {
  try {
    return new URL(appUrl).protocol === "https:";
  } catch {
    return false;
  }
}

function createPublicRuntimeConfig(apiBaseUrl: string, authEnabled: boolean): PublicRuntimeConfig {
  return {
    apiBaseUrl,
    auth: {
      enabled: authEnabled,
      mode: authEnabled ? "magic-link" : "local",
      routes: {
        logout: "/api/auth/logout",
        magicLink: "/api/auth/magic-link",
        me: "/api/auth/me",
        verify: "/api/auth/verify",
      },
    },
    authEnabled,
    mode: "api",
  };
}

function createWorkspaceEtag(revision: number): string {
  return `"workspace-${revision}"`;
}

function getExpectedRevision(request: IncomingMessage): number | null {
  return (
    parseRevisionHeader(request.headers["x-workspace-revision"]) ??
    parseRevisionHeader(request.headers["if-match"]) ??
    null
  );
}

function parseRevisionHeader(value: string | string[] | undefined): number | null {
  const source = Array.isArray(value) ? value[0] : value;

  if (!source) {
    return null;
  }

  const match = source.match(/^(?:"workspace-(\d+)"|(\d+))$/);
  const revision = Number(match?.[1] ?? match?.[2] ?? Number.NaN);

  return Number.isInteger(revision) && revision >= 0 ? revision : null;
}

function rateLimitKey(request: IncomingMessage): string {
  return request.socket.remoteAddress ?? "unknown";
}

function getClientId(request: IncomingMessage, url: URL): string {
  const headerValue = request.headers["x-mikroplan-client-id"];
  const headerClientId = Array.isArray(headerValue) ? headerValue[0] : headerValue;
  return headerClientId ?? url.searchParams.get("clientId") ?? "";
}

function writeSseEvent(response: ServerResponse, event: unknown): void {
  response.write(`data: ${JSON.stringify(event)}\n\n`);
}

function serveStatic(staticRoot: string, pathname: string, response: ServerResponse): boolean {
  const requestedPath = pathname === "/" ? "/index.html" : pathname;
  const normalizedRoot = resolve(staticRoot);
  const normalizedPath = resolve(normalizedRoot, `.${requestedPath}`);
  const relativePath = relative(normalizedRoot, normalizedPath);

  if (relativePath.startsWith("..") || relativePath === "" || isAbsolute(relativePath)) {
    return false;
  }

  let stats: ReturnType<typeof statSync>;

  try {
    stats = statSync(normalizedPath);
  } catch {
    return false;
  }

  if (!stats.isFile()) {
    return false;
  }

  response.writeHead(200, {
    "content-length": stats.size,
    "content-type": getContentType(extname(normalizedPath).toLowerCase()),
  });
  const stream = createReadStream(normalizedPath);
  stream.on("error", () => {
    if (!response.headersSent) {
      response.writeHead(500);
    }
    response.end();
  });
  stream.pipe(response);
  return true;
}

function getUrlOrigin(value: string): string {
  try {
    return new URL(value).origin;
  } catch {
    return "";
  }
}

function getContentType(extension: string): string {
  return (
    {
      ".css": "text/css; charset=utf-8",
      ".gif": "image/gif",
      ".html": "text/html; charset=utf-8",
      ".ico": "image/x-icon",
      ".jpeg": "image/jpeg",
      ".jpg": "image/jpeg",
      ".js": "text/javascript; charset=utf-8",
      ".json": "application/json; charset=utf-8",
      ".png": "image/png",
      ".svg": "image/svg+xml",
      ".txt": "text/plain; charset=utf-8",
      ".webmanifest": "application/manifest+json",
      ".webp": "image/webp",
      ".woff": "font/woff",
      ".woff2": "font/woff2",
      ".xml": "application/xml; charset=utf-8",
    }[extension] ?? "application/octet-stream"
  );
}

function createOpenApiSchema(baseUrl: string) {
  return {
    info: {
      title: "MikroPlan API",
      version: "0.1.0",
    },
    openapi: "3.1.0",
    paths: {
      "/config.json": {
        get: {
          summary: "Get browser runtime config and auth routes",
        },
      },
      "/api/auth/magic-link": {
        post: {
          summary:
            "Request a MikroAuth sign-in link without revealing whether the email is allowed",
        },
      },
      "/api/auth/me": {
        get: {
          summary: "Get current MikroPlan auth state",
        },
      },
      "/api/auth/verify": {
        post: {
          summary: "Verify a MikroAuth magic link token",
        },
      },
      "/api/auth/logout": {
        post: {
          summary: "Clear the MikroPlan auth cookie",
        },
      },
      "/api/workspace": {
        get: {
          summary: "Load the current workspace with revision headers",
        },
        put: {
          summary: "Replace the current workspace snapshot with optional revision checking",
        },
      },
      "/api/events": {
        get: {
          summary: "Subscribe to workspace updates with Server-Sent Events",
        },
      },
      "/api/cards/{cardId}/move": {
        post: {
          summary: "Move a card to a column and position",
        },
      },
      "/api/columns/{columnId}/move": {
        post: {
          summary: "Move a column to a position",
        },
      },
    },
    servers: [{ url: baseUrl }],
  };
}
