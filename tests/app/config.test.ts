import { afterEach, describe, expect, it, vi } from "vitest";
import { createDefaultConfig, loadRuntimeConfig } from "../../app/config.js";

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("loadRuntimeConfig", () => {
  it("uses safe local defaults when no runtime config is served", async () => {
    vi.stubGlobal("window", { location: { origin: "http://127.0.0.1:8000" } });
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("offline")));

    await expect(loadRuntimeConfig()).resolves.toEqual(createDefaultConfig());
  });

  it("normalizes the public auth config shape", async () => {
    vi.stubGlobal("window", { location: { origin: "http://127.0.0.1:8000" } });
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        json: () =>
          Promise.resolve({
            apiBaseUrl: "http://127.0.0.1:3000",
            auth: {
              enabled: true,
              routes: {
                magicLink: "/custom/magic-link",
              },
            },
            mode: "api",
          }),
        ok: true,
      }),
    );

    await expect(loadRuntimeConfig()).resolves.toMatchObject({
      apiBaseUrl: "http://127.0.0.1:3000",
      auth: {
        enabled: true,
        mode: "magic-link",
        routes: {
          logout: "/api/auth/logout",
          magicLink: "/custom/magic-link",
          me: "/api/auth/me",
          verify: "/api/auth/verify",
        },
      },
      authEnabled: true,
      mode: "api",
    });
  });

  it("keeps compatibility with the legacy authEnabled flag", async () => {
    vi.stubGlobal("window", { location: { origin: "http://127.0.0.1:8000" } });
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        json: () =>
          Promise.resolve({
            apiBaseUrl: "http://127.0.0.1:3000",
            authEnabled: true,
            mode: "api",
          }),
        ok: true,
      }),
    );

    await expect(loadRuntimeConfig()).resolves.toMatchObject({
      auth: {
        enabled: true,
        mode: "magic-link",
      },
      authEnabled: true,
    });
  });
});
