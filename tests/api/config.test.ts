import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { getConfig, type MikroPlanConfig, validateConfig } from "../../api/src/config.js";

describe("validateConfig", () => {
  it("allows local-only mode without SMTP", () => {
    const validation = validateConfig(createConfig({ authEnabled: false }));

    expect(validation).toEqual({ errors: [], success: true });
  });

  it("requires production mail settings when auth is enabled", () => {
    const validation = validateConfig(
      createConfig({
        authEnabled: true,
        jwtSecret: "change-this-secret-before-enabling-auth",
      }),
    );

    expect(validation.success).toBe(false);
    expect(validation.errors).toContain(
      "auth.jwtSecret must be changed and contain at least 32 characters.",
    );
    expect(validation.errors).toContain("email.host is required.");
    expect(validation.errors).toContain("email.user is required.");
    expect(validation.errors).toContain("email.password is required.");
    expect(validation.errors).toContain(
      "auth.allowedEmails or auth.allowedDomains must include at least one entry.",
    );
  });

  it("accepts enabled auth with a strong secret and SMTP config", () => {
    const validation = validateConfig(
      createConfig({
        authEnabled: true,
        email: {
          host: "smtp.example.com",
          password: "smtp-password",
          user: "mikroplan@example.com",
        },
        jwtSecret: "this-secret-is-long-enough-for-mikroplan",
        allowedDomains: ["example.com"],
      }),
    );

    expect(validation).toEqual({ errors: [], success: true });
  });

  it("loads MikroConf files, env overrides, and CLI arguments", () => {
    const directory = mkdtempSync(join(tmpdir(), "mikroplan-config-"));
    const configPath = join(directory, "mikroplan.config.json");
    const previousAppUrl = process.env.MIKROPLAN_APP_URL;

    try {
      writeFileSync(
        configPath,
        JSON.stringify({
          appUrl: "https://file.example.com",
          auth: {
            allowedDomains: ["file.example.com"],
            enabled: true,
            jwtSecret: "this-secret-is-long-enough-for-mikroplan",
          },
          email: {
            host: "smtp.example.com",
            password: "smtp-password",
            user: "mikroplan@example.com",
          },
          port: 4400,
        }),
      );

      process.env.MIKROPLAN_APP_URL = "https://env.example.com";

      const config = getConfig([
        "node",
        "server",
        "--config",
        configPath,
        "--authAllowedDomains",
        "cli.example.com,team.example.com",
        "--emailSecure",
        "true",
        "--port",
        "4500",
      ]);

      expect(config.appUrl).toBe("https://env.example.com");
      expect(config.auth.allowedDomains).toEqual(["cli.example.com", "team.example.com"]);
      expect(config.email.host).toBe("smtp.example.com");
      expect(config.email.secure).toBe(true);
      expect(config.port).toBe(4500);
    } finally {
      restoreEnv("MIKROPLAN_APP_URL", previousAppUrl);
      rmSync(directory, { force: true, recursive: true });
    }
  });

  it("uses MIKROPLAN_PORT before the generic PORT fallback", () => {
    const directory = mkdtempSync(join(tmpdir(), "mikroplan-config-"));
    const configPath = join(directory, "mikroplan.config.json");
    const previousConfigPath = process.env.MIKROPLAN_CONFIG_PATH;
    const previousPlanPort = process.env.MIKROPLAN_PORT;
    const previousPort = process.env.PORT;

    try {
      writeFileSync(configPath, JSON.stringify({ port: 3000 }));
      process.env.MIKROPLAN_CONFIG_PATH = configPath;
      process.env.MIKROPLAN_PORT = "4500";
      process.env.PORT = "3000";

      expect(getConfig().port).toBe(4500);
    } finally {
      restoreEnv("MIKROPLAN_CONFIG_PATH", previousConfigPath);
      restoreEnv("MIKROPLAN_PORT", previousPlanPort);
      restoreEnv("PORT", previousPort);
      rmSync(directory, { force: true, recursive: true });
    }
  });

  it("keeps databasePath out of JSON config and allows only the env override", () => {
    const directory = mkdtempSync(join(tmpdir(), "mikroplan-config-"));
    const configPath = join(directory, "mikroplan.config.json");
    const previousConfigPath = process.env.MIKROPLAN_CONFIG_PATH;
    const previousDatabasePath = process.env.MIKROPLAN_DB_PATH;

    try {
      writeFileSync(
        configPath,
        JSON.stringify({
          appUrl: "http://127.0.0.1:8000",
          databasePath: "from-json.sqlite",
          host: "127.0.0.1",
          port: 3000,
        }),
      );

      process.env.MIKROPLAN_CONFIG_PATH = configPath;
      delete process.env.MIKROPLAN_DB_PATH;

      expect(getConfig().databasePath).toBe("data/mikroplan.sqlite");

      process.env.MIKROPLAN_DB_PATH = "from-env.sqlite";

      expect(getConfig().databasePath).toBe("from-env.sqlite");
    } finally {
      restoreEnv("MIKROPLAN_CONFIG_PATH", previousConfigPath);
      restoreEnv("MIKROPLAN_DB_PATH", previousDatabasePath);
      rmSync(directory, { force: true, recursive: true });
    }
  });
});

function createConfig(options: {
  allowedDomains?: string[];
  allowedEmails?: string[];
  authEnabled: boolean;
  email?: Partial<MikroPlanConfig["email"]>;
  jwtSecret?: string;
}): MikroPlanConfig {
  return {
    appUrl: "http://127.0.0.1:8000",
    auth: {
      allowedDomains: options.allowedDomains ?? [],
      allowedEmails: options.allowedEmails ?? [],
      enabled: options.authEnabled,
      jwtExpirySeconds: 3600,
      jwtSecret: options.jwtSecret ?? "this-secret-is-long-enough-for-mikroplan",
      magicLinkExpirySeconds: 900,
      maxActiveSessions: 3,
      refreshTokenExpirySeconds: 604800,
    },
    databasePath: "data/test.sqlite",
    email: {
      debug: false,
      emailSubject: "Sign in to MikroPlan",
      host: "",
      maxRetries: 2,
      password: "",
      port: 587,
      secure: false,
      user: "",
      ...options.email,
    },
    host: "127.0.0.1",
    port: 3000,
  };
}

function restoreEnv(name: string, value: string | undefined): void {
  if (value === undefined) {
    delete process.env[name];
    return;
  }

  process.env[name] = value;
}
