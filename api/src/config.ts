import { MikroConf, parsers } from "mikroconf";

const DEFAULT_JWT_SECRET = "change-this-secret-before-enabling-auth";
const DEFAULT_CONFIG_PATH = "mikroplan.config.json";
const DEFAULT_DATABASE_PATH = "data/mikroplan.sqlite";

export interface MikroPlanConfig {
  appUrl: string;
  auth: {
    allowedDomains: string[];
    allowedEmails: string[];
    enabled: boolean;
    jwtExpirySeconds: number;
    jwtSecret: string;
    magicLinkExpirySeconds: number;
    maxActiveSessions: number;
    refreshTokenExpirySeconds: number;
  };
  databasePath: string;
  email: {
    debug: boolean;
    emailSubject: string;
    host: string;
    maxRetries: number;
    password: string;
    port: number;
    secure: boolean;
    user: string;
  };
  host: string;
  port: number;
}

export interface ConfigValidationResult {
  errors: string[];
  success: boolean;
}

type MikroPlanMikroConfConfig = Omit<MikroPlanConfig, "databasePath"> & {
  databasePath?: string;
};

export function getConfig(args = process.argv): MikroPlanConfig {
  const rawConfig = new MikroConf({
    args,
    autoValidate: false,
    config: readEnvOverrides(),
    configFilePath: resolveConfigPath(args),
    options: createConfigOptions(defaultConfig()),
  }).get() as MikroPlanMikroConfConfig;

  return normalizeConfig(rawConfig);
}

export function validateConfig(config: MikroPlanConfig): ConfigValidationResult {
  const errors: string[] = [];

  requireText(errors, "appUrl", config.appUrl);
  requireText(errors, "databasePath", config.databasePath);
  requireText(errors, "host", config.host);

  if (config.appUrl && !isValidUrl(config.appUrl)) {
    errors.push("appUrl must be a valid URL.");
  }

  if (!isValidServerPort(config.port)) {
    errors.push("port must be an integer between 1 and 65535, or 0 for test servers.");
  }

  if (!config.auth.enabled) {
    return { errors, success: errors.length === 0 };
  }

  if (config.auth.jwtSecret === DEFAULT_JWT_SECRET || config.auth.jwtSecret.length < 32) {
    errors.push("auth.jwtSecret must be changed and contain at least 32 characters.");
  }

  if (config.auth.allowedEmails.length === 0 && config.auth.allowedDomains.length === 0) {
    errors.push("auth.allowedEmails or auth.allowedDomains must include at least one entry.");
  }

  for (const email of config.auth.allowedEmails) {
    if (!isValidEmail(email)) {
      errors.push(`auth.allowedEmails contains an invalid email: ${email}.`);
    }
  }

  for (const domain of config.auth.allowedDomains) {
    if (!isValidDomain(domain)) {
      errors.push(`auth.allowedDomains contains an invalid domain: ${domain}.`);
    }
  }

  requirePositiveInteger(errors, "auth.magicLinkExpirySeconds", config.auth.magicLinkExpirySeconds);
  requirePositiveInteger(errors, "auth.jwtExpirySeconds", config.auth.jwtExpirySeconds);
  requirePositiveInteger(
    errors,
    "auth.refreshTokenExpirySeconds",
    config.auth.refreshTokenExpirySeconds,
  );
  requirePositiveInteger(errors, "auth.maxActiveSessions", config.auth.maxActiveSessions);
  requireText(errors, "email.emailSubject", config.email.emailSubject);
  requireText(errors, "email.host", config.email.host);
  requireText(errors, "email.user", config.email.user);
  requireText(errors, "email.password", config.email.password);

  if (!isValidNetworkPort(config.email.port)) {
    errors.push("email.port must be an integer between 1 and 65535.");
  }

  if (!Number.isInteger(config.email.maxRetries) || config.email.maxRetries < 0) {
    errors.push("email.maxRetries must be a non-negative integer.");
  }

  return { errors, success: errors.length === 0 };
}

function defaultConfig(): MikroPlanConfig {
  return {
    appUrl: "http://127.0.0.1:8000",
    auth: {
      allowedDomains: [],
      allowedEmails: [],
      enabled: false,
      jwtExpirySeconds: 3600,
      jwtSecret: DEFAULT_JWT_SECRET,
      magicLinkExpirySeconds: 900,
      maxActiveSessions: 3,
      refreshTokenExpirySeconds: 604800,
    },
    databasePath: DEFAULT_DATABASE_PATH,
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
    port: 3000,
  };
}

function createConfigOptions(defaults: MikroPlanConfig) {
  return [
    {
      defaultValue: defaults.appUrl,
      flag: "--appUrl",
      path: "appUrl",
    },
    {
      defaultValue: defaults.host,
      flag: "--host",
      path: "host",
    },
    {
      defaultValue: defaults.port,
      flag: "--port",
      parser: parsers.int,
      path: "port",
    },
    {
      defaultValue: defaults.auth.enabled,
      flag: "--authEnabled",
      parser: parsers.boolean,
      path: "auth.enabled",
    },
    {
      defaultValue: defaults.auth.allowedEmails,
      flag: "--authAllowedEmails",
      parser: parsers.array,
      path: "auth.allowedEmails",
    },
    {
      defaultValue: defaults.auth.allowedDomains,
      flag: "--authAllowedDomains",
      parser: parsers.array,
      path: "auth.allowedDomains",
    },
    {
      defaultValue: defaults.auth.jwtSecret,
      flag: "--jwtSecret",
      path: "auth.jwtSecret",
    },
    {
      defaultValue: defaults.auth.magicLinkExpirySeconds,
      flag: "--magicLinkExpirySeconds",
      parser: parsers.int,
      path: "auth.magicLinkExpirySeconds",
    },
    {
      defaultValue: defaults.auth.jwtExpirySeconds,
      flag: "--jwtExpirySeconds",
      parser: parsers.int,
      path: "auth.jwtExpirySeconds",
    },
    {
      defaultValue: defaults.auth.refreshTokenExpirySeconds,
      flag: "--refreshTokenExpirySeconds",
      parser: parsers.int,
      path: "auth.refreshTokenExpirySeconds",
    },
    {
      defaultValue: defaults.auth.maxActiveSessions,
      flag: "--maxActiveSessions",
      parser: parsers.int,
      path: "auth.maxActiveSessions",
    },
    {
      defaultValue: defaults.email.emailSubject,
      flag: "--emailSubject",
      path: "email.emailSubject",
    },
    {
      defaultValue: defaults.email.host,
      flag: "--emailHost",
      path: "email.host",
    },
    {
      defaultValue: defaults.email.user,
      flag: "--emailUser",
      path: "email.user",
    },
    {
      defaultValue: defaults.email.password,
      flag: "--emailPassword",
      path: "email.password",
    },
    {
      defaultValue: defaults.email.port,
      flag: "--emailPort",
      parser: parsers.int,
      path: "email.port",
    },
    {
      defaultValue: defaults.email.secure,
      flag: "--emailSecure",
      parser: parsers.boolean,
      path: "email.secure",
    },
    {
      defaultValue: defaults.email.maxRetries,
      flag: "--emailMaxRetries",
      parser: parsers.int,
      path: "email.maxRetries",
    },
    {
      defaultValue: defaults.email.debug,
      flag: "--emailDebug",
      parser: parsers.boolean,
      path: "email.debug",
    },
  ];
}

function readEnvOverrides(): Record<string, unknown> {
  const config: Partial<MikroPlanConfig> = {};
  const auth: Partial<MikroPlanConfig["auth"]> = {};
  const email: Partial<MikroPlanConfig["email"]> = {};

  setIfPresent(config, "appUrl", readEnv(["MIKROPLAN_APP_URL", "APP_URL"]));
  setIfPresent(config, "host", readEnv(["HOST", "MIKROPLAN_HOST"]));
  setIfPresent(config, "port", readEnvNumber(["MIKROPLAN_PORT", "PORT"]));

  setIfPresent(
    auth,
    "allowedDomains",
    readEnvList(["MIKROPLAN_AUTH_ALLOWED_DOMAINS", "AUTH_ALLOWED_DOMAINS"]),
  );
  setIfPresent(
    auth,
    "allowedEmails",
    readEnvList(["MIKROPLAN_AUTH_ALLOWED_EMAILS", "AUTH_ALLOWED_EMAILS"]),
  );
  setIfPresent(auth, "enabled", readEnvBoolean(["MIKROPLAN_AUTH_ENABLED"]));
  setIfPresent(
    auth,
    "jwtExpirySeconds",
    readEnvNumber(["MIKROPLAN_AUTH_JWT_EXPIRY", "AUTH_JWT_EXPIRY"]),
  );
  setIfPresent(auth, "jwtSecret", readEnv(["MIKROPLAN_AUTH_JWT_SECRET", "AUTH_JWT_SECRET"]));
  setIfPresent(
    auth,
    "magicLinkExpirySeconds",
    readEnvNumber(["MIKROPLAN_AUTH_MAGIC_LINK_EXPIRY", "AUTH_LINK_EXPIRY"]),
  );
  setIfPresent(
    auth,
    "maxActiveSessions",
    readEnvNumber(["MIKROPLAN_AUTH_MAX_SESSIONS", "AUTH_MAX_SESSIONS"]),
  );
  setIfPresent(
    auth,
    "refreshTokenExpirySeconds",
    readEnvNumber(["MIKROPLAN_AUTH_REFRESH_EXPIRY", "AUTH_REFRESH_EXPIRY"]),
  );

  setIfPresent(email, "debug", readEnvBoolean(["MIKROPLAN_EMAIL_DEBUG", "EMAIL_DEBUG"]));
  setIfPresent(email, "emailSubject", readEnv(["MIKROPLAN_EMAIL_SUBJECT", "EMAIL_SUBJECT"]));
  setIfPresent(email, "host", readEnv(["MIKROPLAN_EMAIL_HOST", "EMAIL_HOST"]));
  setIfPresent(
    email,
    "maxRetries",
    readEnvNumber(["MIKROPLAN_EMAIL_MAX_RETRIES", "EMAIL_MAX_RETRIES"]),
  );
  setIfPresent(email, "password", readEnv(["MIKROPLAN_EMAIL_PASSWORD", "EMAIL_PASSWORD"]));
  setIfPresent(email, "port", readEnvNumber(["MIKROPLAN_EMAIL_PORT", "EMAIL_PORT"]));
  setIfPresent(email, "secure", readEnvBoolean(["MIKROPLAN_EMAIL_SECURE", "EMAIL_SECURE"]));
  setIfPresent(email, "user", readEnv(["MIKROPLAN_EMAIL_USER", "EMAIL_USER"]));

  if (Object.keys(auth).length > 0) {
    config.auth = auth as MikroPlanConfig["auth"];
  }

  if (Object.keys(email).length > 0) {
    config.email = email as MikroPlanConfig["email"];
  }

  return config;
}

function normalizeConfig(config: MikroPlanMikroConfConfig): MikroPlanConfig {
  return {
    appUrl: config.appUrl,
    auth: {
      ...config.auth,
      allowedDomains: normalizeStringList(config.auth.allowedDomains),
      allowedEmails: normalizeStringList(config.auth.allowedEmails),
    },
    databasePath: readEnv(["MIKROPLAN_DB_PATH"]) ?? DEFAULT_DATABASE_PATH,
    email: config.email,
    host: config.host,
    port: config.port,
  };
}

function resolveConfigPath(args: string[]): string {
  return (
    readArgumentValue(args, ["--config", "--config-path", "--configPath"]) ??
    process.env.MIKROPLAN_CONFIG_PATH ??
    DEFAULT_CONFIG_PATH
  );
}

function readArgumentValue(args: string[], names: string[]): string | undefined {
  for (const name of names) {
    const index = args.indexOf(name);
    const value = index >= 0 ? args[index + 1] : undefined;

    if (value && !value.startsWith("-")) {
      return value;
    }
  }

  return undefined;
}

function setIfPresent<T extends object, K extends keyof T>(
  target: T,
  key: K,
  value: T[K] | undefined,
) {
  if (value !== undefined) {
    target[key] = value;
  }
}

function normalizeStringList(value: unknown): string[] {
  return Array.isArray(value) ? value.map((entry) => String(entry).trim()).filter(Boolean) : [];
}

function readEnv(names: string[]): string | undefined {
  for (const name of names) {
    const value = process.env[name];

    if (typeof value === "string" && value.length > 0) {
      return value;
    }
  }

  return undefined;
}

function readEnvBoolean(names: string[]): boolean | undefined {
  const value = readEnv(names)?.toLowerCase();

  if (!value) {
    return undefined;
  }

  if (["1", "true", "yes", "on"].includes(value)) {
    return true;
  }

  if (["0", "false", "no", "off"].includes(value)) {
    return false;
  }

  return undefined;
}

function readEnvNumber(names: string[]): number | undefined {
  const value = readEnv(names);
  return value === undefined ? undefined : Number(value);
}

function readEnvList(names: string[]): string[] | undefined {
  const value = readEnv(names);

  if (value === undefined) {
    return undefined;
  }

  return value
    .split(",")
    .map((entry) => entry.trim())
    .filter(Boolean);
}

function requireText(errors: string[], path: string, value: string): void {
  if (!value.trim()) {
    errors.push(`${path} is required.`);
  }
}

function requirePositiveInteger(errors: string[], path: string, value: number): void {
  if (!Number.isInteger(value) || value <= 0) {
    errors.push(`${path} must be a positive integer.`);
  }
}

function isValidServerPort(port: number): boolean {
  return Number.isInteger(port) && port >= 0 && port <= 65535;
}

function isValidNetworkPort(port: number): boolean {
  return Number.isInteger(port) && port >= 1 && port <= 65535;
}

function isValidUrl(value: string): boolean {
  try {
    new URL(value);
    return true;
  } catch {
    return false;
  }
}

function isValidEmail(value: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value);
}

function isValidDomain(value: string): boolean {
  return /^(?!-)(?:[a-zA-Z0-9-]{1,63}\.)+[a-zA-Z]{2,}$/.test(value);
}
