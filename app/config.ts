export interface RuntimeConfig {
  mode: "local" | "api";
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
}

export function createDefaultConfig(): RuntimeConfig {
  return {
    apiBaseUrl: window.location.origin,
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
    mode: "local",
  };
}

export async function loadRuntimeConfig(): Promise<RuntimeConfig> {
  try {
    const response = await fetch("./config.json", { cache: "no-store" });
    if (!response.ok) {
      return createDefaultConfig();
    }

    const config = await response.json();
    const authEnabled =
      typeof config.auth?.enabled === "boolean" ? config.auth.enabled : config.authEnabled === true;

    return {
      ...createDefaultConfig(),
      ...config,
      auth: {
        ...createDefaultConfig().auth,
        ...(isPlainObject(config.auth) ? config.auth : {}),
        enabled: authEnabled,
        mode: authEnabled ? "magic-link" : "local",
        routes: {
          ...createDefaultConfig().auth.routes,
          ...(isPlainObject(config.auth?.routes) ? config.auth.routes : {}),
        },
      },
      authEnabled,
      mode: config.mode === "api" ? "api" : "local",
    };
  } catch {
    return createDefaultConfig();
  }
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
