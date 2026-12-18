import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { InMemoryEmailProvider } from "mikroauth";
import { describe, expect, it } from "vitest";
import { MikroPlanAuth } from "../../api/src/auth/MikroPlanAuth.js";
import type { MikroPlanConfig } from "../../api/src/config.js";
import { MikroPlanDatabase } from "../../api/src/database/MikroPlanDatabase.js";
import { AppServer } from "../../api/src/http/AppServer.js";
import { addCard, getBoardColumns, type PlanWorkspace } from "../../shared/plan.js";

describe("AppServer", () => {
  it("serves health and workspace endpoints", async () => {
    const config = createTestConfig({ authEnabled: false });
    const database = new MikroPlanDatabase(":memory:");
    database.migrate();
    const auth = new MikroPlanAuth(config);
    const server = new AppServer({
      auth,
      config,
      database,
      staticRoot: ".",
    });

    await server.start();
    try {
      const health = await fetch(`${server.getBaseUrl()}/api/health`);
      expect(health.status).toBe(200);

      const runtimeConfig = await fetch(`${server.getBaseUrl()}/config.json`);
      expect(runtimeConfig.status).toBe(200);
      expect(await runtimeConfig.json()).toMatchObject({
        apiBaseUrl: server.getBaseUrl(),
        auth: {
          enabled: false,
          mode: "local",
          routes: {
            logout: "/api/auth/logout",
            magicLink: "/api/auth/magic-link",
            me: "/api/auth/me",
            verify: "/api/auth/verify",
          },
        },
        authEnabled: false,
        mode: "api",
      });

      const workspace = await fetch(`${server.getBaseUrl()}/api/workspace`);
      expect(workspace.status).toBe(200);
      expect(
        (await workspace.json()).columns.map((column: { title: string }) => column.title),
      ).toEqual(["Do", "Doing", "Done"]);
    } finally {
      await server.stop();
      auth.close();
      database.close();
    }
  });

  it("allows credentialed CORS only from the configured app origin", async () => {
    const config = createTestConfig({ authEnabled: false });
    config.appUrl = "https://plan.example.com/app";
    const database = new MikroPlanDatabase(":memory:");
    database.migrate();
    const auth = new MikroPlanAuth(config);
    const server = new AppServer({
      auth,
      config,
      database,
      staticRoot: ".",
    });

    await server.start();
    try {
      const allowed = await fetch(`${server.getBaseUrl()}/api/health`, {
        headers: { origin: "https://plan.example.com" },
      });
      const blocked = await fetch(`${server.getBaseUrl()}/api/health`, {
        headers: { origin: "https://evil.example.com" },
      });

      expect(allowed.headers.get("access-control-allow-origin")).toBe("https://plan.example.com");
      expect(allowed.headers.get("access-control-allow-credentials")).toBe("true");
      expect(blocked.headers.get("access-control-allow-origin")).toBeNull();
    } finally {
      await server.stop();
      auth.close();
      database.close();
    }
  });

  it("serves static files only from the configured static root", async () => {
    const directory = mkdtempSync(join(tmpdir(), "mikroplan-static-"));
    const staticRoot = join(directory, "app");
    const siblingSecret = join(directory, "app-secret.txt");
    mkdirSync(staticRoot);
    writeFileSync(join(staticRoot, "index.html"), "MikroPlan app");
    writeFileSync(siblingSecret, "not public");

    const config = createTestConfig({ authEnabled: false });
    const database = new MikroPlanDatabase(":memory:");
    database.migrate();
    const auth = new MikroPlanAuth(config);
    const server = new AppServer({
      auth,
      config,
      database,
      staticRoot,
    });

    await server.start();
    try {
      const index = await fetch(`${server.getBaseUrl()}/`);
      const traversal = await fetch(`${server.getBaseUrl()}/..%2fapp-secret.txt`);

      expect(index.status).toBe(200);
      expect(await index.text()).toBe("MikroPlan app");
      expect(traversal.status).toBe(404);
    } finally {
      await server.stop();
      auth.close();
      database.close();
      rmSync(directory, { force: true, recursive: true });
    }
  });

  it("requires authentication when auth is enabled", async () => {
    const config = createTestConfig({ authEnabled: true });
    const database = new MikroPlanDatabase(":memory:");
    database.migrate();
    const auth = new MikroPlanAuth(config);
    const server = new AppServer({
      auth,
      config,
      database,
      staticRoot: ".",
    });

    await server.start();
    try {
      const session = await fetch(`${server.getBaseUrl()}/api/auth/me`);
      expect(session.status).toBe(200);
      expect(await session.json()).toMatchObject({
        authEnabled: true,
        authenticated: false,
      });

      const workspace = await fetch(`${server.getBaseUrl()}/api/workspace`);
      expect(workspace.status).toBe(401);
    } finally {
      await server.stop();
      auth.close();
      database.close();
    }
  });

  it("returns opaque magic-link responses outside the auth allowlist", async () => {
    const config = createTestConfig({
      allowedEmails: ["allowed@example.com"],
      authEnabled: true,
    });
    const database = new MikroPlanDatabase(":memory:");
    database.migrate();
    const auth = new MikroPlanAuth(config);
    const server = new AppServer({
      auth,
      config,
      database,
      staticRoot: ".",
    });

    await server.start();
    try {
      const response = await fetch(`${server.getBaseUrl()}/api/auth/magic-link`, {
        body: JSON.stringify({ email: "blocked@example.com" }),
        headers: { "content-type": "application/json" },
        method: "POST",
      });
      const payload = await response.json();

      expect(response.status).toBe(202);
      expect(payload.message).toBe("If this email can sign in, you will receive a link shortly.");
    } finally {
      await server.stop();
      auth.close();
      database.close();
    }
  });

  it("does not pretend to send email in local auth-disabled mode", async () => {
    const config = createTestConfig({ authEnabled: false });
    const database = new MikroPlanDatabase(":memory:");
    database.migrate();
    const auth = new MikroPlanAuth(config);
    const server = new AppServer({
      auth,
      config,
      database,
      staticRoot: ".",
    });

    await server.start();
    try {
      const response = await fetch(`${server.getBaseUrl()}/api/auth/magic-link`, {
        body: JSON.stringify({ email: "person@example.com" }),
        headers: { "content-type": "application/json" },
        method: "POST",
      });

      expect(response.status).toBe(202);
      expect(await response.json()).toEqual({
        message: "Authentication is disabled in local mode. No email was sent.",
      });
    } finally {
      await server.stop();
      auth.close();
      database.close();
    }
  });

  it("sets an auth cookie and accepts it for collaboration routes", async () => {
    const email = "person@example.com";
    const emailProvider = new InMemoryEmailProvider();
    const config = createTestConfig({
      allowedEmails: [email],
      authEnabled: true,
    });
    const database = new MikroPlanDatabase(":memory:");
    database.migrate();
    const auth = new MikroPlanAuth(config, { emailProvider });
    const server = new AppServer({
      auth,
      config,
      database,
      staticRoot: ".",
    });
    const controller = new AbortController();

    await server.start();
    try {
      const magicLink = await fetch(`${server.getBaseUrl()}/api/auth/magic-link`, {
        body: JSON.stringify({ email }),
        headers: { "content-type": "application/json" },
        method: "POST",
      });
      expect(magicLink.status).toBe(202);

      const sentEmail = emailProvider.getSentEmails()[0];
      expect(sentEmail?.html).toContain("<!DOCTYPE html>");
      expect(sentEmail?.html).toContain("<title>Sign in to MikroPlan</title>");
      expect(sentEmail?.html).toContain(">Sign in</a>");
      expect(sentEmail?.html).toContain("can only be used once");
      expect(sentEmail?.text).toContain("If you didn't request this, please ignore this email.");

      const link = extractMagicLink(sentEmail?.text ?? "");
      expect(link.startsWith(config.appUrl)).toBe(true);
      const token = new URL(link).searchParams.get("token");
      expect(token).toBeTruthy();

      const verified = await fetch(`${server.getBaseUrl()}/api/auth/verify`, {
        body: JSON.stringify({ email, token }),
        headers: { "content-type": "application/json" },
        method: "POST",
      });
      const setCookie = verified.headers.get("set-cookie") ?? "";
      const cookie = setCookie.split(";")[0];

      expect(verified.status).toBe(200);
      expect(setCookie).toContain("mikroplan_access_token=");
      expect(setCookie).toContain("HttpOnly");
      expect(setCookie).toContain("SameSite=Lax");

      const session = await fetch(`${server.getBaseUrl()}/api/auth/me`, {
        headers: { cookie },
      });
      expect(session.status).toBe(200);
      expect(await session.json()).toMatchObject({
        authEnabled: true,
        authenticated: true,
        user: { email },
      });

      const workspace = await fetch(`${server.getBaseUrl()}/api/workspace`, {
        headers: { cookie },
      });
      expect(workspace.status).toBe(200);

      const eventResponse = await fetch(`${server.getBaseUrl()}/api/events?clientId=listener`, {
        headers: { cookie },
        signal: controller.signal,
      });
      expect(eventResponse.status).toBe(200);
      expect(eventResponse.headers.get("content-type")).toContain("text/event-stream");

      const logout = await fetch(`${server.getBaseUrl()}/api/auth/logout`, {
        headers: { cookie },
        method: "POST",
      });
      expect(logout.status).toBe(204);
      expect(logout.headers.get("set-cookie")).toContain("Max-Age=0");
    } finally {
      controller.abort();
      await server.stop();
      auth.close();
      database.close();
    }
  });

  it("rejects stale workspace saves", async () => {
    const config = createTestConfig({ authEnabled: false });
    const database = new MikroPlanDatabase(":memory:");
    database.migrate();
    const auth = new MikroPlanAuth(config);
    const server = new AppServer({
      auth,
      config,
      database,
      staticRoot: ".",
    });

    await server.start();
    try {
      const loaded = await fetch(`${server.getBaseUrl()}/api/workspace`);
      const revision = readRevision(loaded);
      const workspace = (await loaded.json()) as PlanWorkspace;
      const column = getBoardColumns(workspace, workspace.activeBoardId)[0];
      const changed = addCard(workspace, {
        boardId: workspace.activeBoardId,
        columnId: column.id,
        title: "Collaborate without clobbering",
      });

      const saved = await fetch(`${server.getBaseUrl()}/api/workspace`, {
        body: JSON.stringify(changed),
        headers: {
          "content-type": "application/json",
          "x-workspace-revision": String(revision),
        },
        method: "PUT",
      });
      expect(saved.status).toBe(200);
      expect(readRevision(saved)).toBe(revision + 1);

      const stale = await fetch(`${server.getBaseUrl()}/api/workspace`, {
        body: JSON.stringify(workspace),
        headers: {
          "content-type": "application/json",
          "x-workspace-revision": String(revision),
        },
        method: "PUT",
      });
      const payload = await stale.json();

      expect(stale.status).toBe(409);
      expect(payload.revision).toBe(revision + 1);
      expect(payload.workspace.cards.map((card: { title: string }) => card.title)).toEqual([
        "Collaborate without clobbering",
      ]);
    } finally {
      await server.stop();
      auth.close();
      database.close();
    }
  });

  it("streams workspace update events", async () => {
    const config = createTestConfig({ authEnabled: false });
    const database = new MikroPlanDatabase(":memory:");
    database.migrate();
    const auth = new MikroPlanAuth(config);
    const server = new AppServer({
      auth,
      config,
      database,
      staticRoot: ".",
    });
    const controller = new AbortController();

    await server.start();
    try {
      const eventResponse = await fetch(`${server.getBaseUrl()}/api/events?clientId=listener`, {
        signal: controller.signal,
      });
      expect(eventResponse.status).toBe(200);
      expect(eventResponse.headers.get("content-type")).toContain("text/event-stream");

      const reader = eventResponse.body?.getReader();
      expect(reader).toBeDefined();
      await readStreamUntil(reader!, "CONNECTED");

      const loaded = await fetch(`${server.getBaseUrl()}/api/workspace`);
      const revision = readRevision(loaded);
      const workspace = (await loaded.json()) as PlanWorkspace;
      const column = getBoardColumns(workspace, workspace.activeBoardId)[0];

      await fetch(`${server.getBaseUrl()}/api/workspace`, {
        body: JSON.stringify(
          addCard(workspace, {
            boardId: workspace.activeBoardId,
            columnId: column.id,
            title: "Broadcast this",
          }),
        ),
        headers: {
          "content-type": "application/json",
          "x-mikroplan-client-id": "writer",
          "x-workspace-revision": String(revision),
        },
        method: "PUT",
      });

      const update = await readStreamUntil(reader!, "WORKSPACE_UPDATED");
      expect(update).toContain('"sourceClientId":"writer"');
      expect(update).toContain(`"revision":${revision + 1}`);
    } finally {
      controller.abort();
      await server.stop();
      auth.close();
      database.close();
    }
  });

  it("rejects malformed JSON bodies with 400 instead of 500", async () => {
    const config = createTestConfig({ authEnabled: false });
    const database = new MikroPlanDatabase(":memory:");
    database.migrate();
    const auth = new MikroPlanAuth(config);
    const server = new AppServer({ auth, config, database, staticRoot: "." });

    await server.start();
    try {
      const response = await fetch(`${server.getBaseUrl()}/api/workspace`, {
        body: "this is not json",
        headers: { "content-type": "application/json" },
        method: "PUT",
      });

      expect(response.status).toBe(400);
      expect(await response.json()).toEqual({ error: "Request body must be valid JSON." });
    } finally {
      await server.stop();
      auth.close();
      database.close();
    }
  });

  it("rejects workspace payloads with an invalid shape with 400", async () => {
    const config = createTestConfig({ authEnabled: false });
    const database = new MikroPlanDatabase(":memory:");
    database.migrate();
    const auth = new MikroPlanAuth(config);
    const server = new AppServer({ auth, config, database, staticRoot: "." });

    await server.start();
    try {
      const response = await fetch(`${server.getBaseUrl()}/api/workspace`, {
        body: JSON.stringify({ foo: 1 }),
        headers: { "content-type": "application/json" },
        method: "PUT",
      });

      expect(response.status).toBe(400);
      expect(await response.json()).toEqual({ error: "Workspace data is invalid." });
    } finally {
      await server.stop();
      auth.close();
      database.close();
    }
  });

  it("returns 400 instead of 500 when moving a card that does not exist", async () => {
    const config = createTestConfig({ authEnabled: false });
    const database = new MikroPlanDatabase(":memory:");
    database.migrate();
    const auth = new MikroPlanAuth(config);
    const server = new AppServer({ auth, config, database, staticRoot: "." });

    await server.start();
    try {
      const response = await fetch(`${server.getBaseUrl()}/api/cards/no-such-card/move`, {
        body: JSON.stringify({ targetColumnId: "no-such-column", targetIndex: 0 }),
        headers: { "content-type": "application/json" },
        method: "POST",
      });

      expect(response.status).toBe(400);
    } finally {
      await server.stop();
      auth.close();
      database.close();
    }
  });

  it("serves static assets with correct content types and refuses directories", async () => {
    const directory = mkdtempSync(join(tmpdir(), "mikroplan-static-types-"));
    const staticRoot = join(directory, "app");
    mkdirSync(join(staticRoot, "subdir"), { recursive: true });
    writeFileSync(join(staticRoot, "icon.png"), Buffer.from([0x89, 0x50, 0x4e, 0x47]));
    writeFileSync(join(staticRoot, "manifest.webmanifest"), "{}");

    const config = createTestConfig({ authEnabled: false });
    const database = new MikroPlanDatabase(":memory:");
    database.migrate();
    const auth = new MikroPlanAuth(config);
    const server = new AppServer({ auth, config, database, staticRoot });

    await server.start();
    try {
      const icon = await fetch(`${server.getBaseUrl()}/icon.png`);
      expect(icon.status).toBe(200);
      expect(icon.headers.get("content-type")).toBe("image/png");

      const manifest = await fetch(`${server.getBaseUrl()}/manifest.webmanifest`);
      expect(manifest.status).toBe(200);
      expect(manifest.headers.get("content-type")).toBe("application/manifest+json");

      const directoryResponse = await fetch(`${server.getBaseUrl()}/subdir/`);
      expect(directoryResponse.status).toBe(404);

      rmSync(directory, { force: true, recursive: true });
    } finally {
      await server.stop();
      auth.close();
      database.close();
    }
  });

  it("sets security headers on API responses", async () => {
    const config = createTestConfig({ authEnabled: false });
    const database = new MikroPlanDatabase(":memory:");
    database.migrate();
    const auth = new MikroPlanAuth(config);
    const server = new AppServer({ auth, config, database, staticRoot: "." });

    await server.start();
    try {
      const response = await fetch(`${server.getBaseUrl()}/api/health`);

      expect(response.headers.get("x-content-type-options")).toBe("nosniff");
      expect(response.headers.get("x-frame-options")).toBe("DENY");
      expect(response.headers.get("content-security-policy")).toContain("script-src 'self'");
    } finally {
      await server.stop();
      auth.close();
      database.close();
    }
  });

  it("rate limits magic-link requests", async () => {
    const email = "test@example.com";
    const config = createTestConfig({ allowedEmails: [email], authEnabled: true });
    const database = new MikroPlanDatabase(":memory:");
    database.migrate();
    const emailProvider = new InMemoryEmailProvider();
    const auth = new MikroPlanAuth(config, { emailProvider });
    const server = new AppServer({ auth, config, database, staticRoot: "." });

    await server.start();
    try {
      for (let attempt = 0; attempt < 10; attempt++) {
        const response = await fetch(`${server.getBaseUrl()}/api/auth/magic-link`, {
          body: JSON.stringify({ email }),
          headers: { "content-type": "application/json" },
          method: "POST",
        });
        expect(response.status).toBe(202);
      }

      const limited = await fetch(`${server.getBaseUrl()}/api/auth/magic-link`, {
        body: JSON.stringify({ email }),
        headers: { "content-type": "application/json" },
        method: "POST",
      });
      expect(limited.status).toBe(429);
    } finally {
      await server.stop();
      auth.close();
      database.close();
    }
  });

  it("returns 401 instead of 500 for an invalid magic-link token", async () => {
    const email = "test@example.com";
    const config = createTestConfig({ allowedEmails: [email], authEnabled: true });
    const database = new MikroPlanDatabase(":memory:");
    database.migrate();
    const emailProvider = new InMemoryEmailProvider();
    const auth = new MikroPlanAuth(config, { emailProvider });
    const server = new AppServer({ auth, config, database, staticRoot: "." });

    await server.start();
    try {
      const response = await fetch(`${server.getBaseUrl()}/api/auth/verify`, {
        body: JSON.stringify({ email, token: "bogus-token" }),
        headers: { "content-type": "application/json" },
        method: "POST",
      });

      expect(response.status).toBe(401);
      expect(await response.json()).toEqual({ error: "Invalid or expired sign-in link." });
    } finally {
      await server.stop();
      auth.close();
      database.close();
    }
  });
});

function readRevision(response: Response): number {
  const revision = Number(response.headers.get("x-workspace-revision"));
  expect(Number.isInteger(revision)).toBe(true);
  return revision;
}

async function readStreamUntil(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  needle: string,
): Promise<string> {
  const decoder = new TextDecoder();
  let content = "";

  for (let attempts = 0; attempts < 10; attempts++) {
    const result = await Promise.race([
      reader.read(),
      new Promise<ReadableStreamReadResult<Uint8Array>>((_, reject) => {
        setTimeout(() => reject(new Error(`Timed out waiting for ${needle}`)), 500);
      }),
    ]);

    if (result.done) {
      break;
    }

    content += decoder.decode(result.value, { stream: true });

    if (content.includes(needle)) {
      return content;
    }
  }

  throw new Error(`Did not receive ${needle}. Received: ${content}`);
}

function createTestConfig(options: {
  allowedDomains?: string[];
  allowedEmails?: string[];
  authEnabled: boolean;
}): MikroPlanConfig {
  return {
    appUrl: "http://127.0.0.1:0",
    auth: {
      allowedDomains: options.allowedDomains ?? (options.allowedEmails ? [] : ["example.com"]),
      allowedEmails: options.allowedEmails ?? [],
      enabled: options.authEnabled,
      jwtExpirySeconds: 3600,
      jwtSecret: "test-secret-that-is-long-enough",
      magicLinkExpirySeconds: 900,
      maxActiveSessions: 3,
      refreshTokenExpirySeconds: 604800,
    },
    databasePath: ":memory:",
    email: {
      debug: false,
      emailSubject: "Sign in to MikroPlan",
      host: "",
      maxRetries: 2,
      password: "",
      port: 587,
      secure: false,
      user: "",
    },
    host: "127.0.0.1",
    port: 0,
  };
}

function extractMagicLink(text: string): string {
  const link = text.match(/https?:\/\/\S+/)?.[0];
  expect(link).toBeTruthy();
  return link ?? "";
}
