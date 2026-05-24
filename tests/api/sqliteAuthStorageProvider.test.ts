import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { SqliteAuthStorageProvider } from "../../api/src/auth/SqliteAuthStorageProvider.js";

describe("SqliteAuthStorageProvider", () => {
  it("persists auth keys and session collections across provider restarts", async () => {
    const directory = mkdtempSync(join(tmpdir(), "mikroplan-auth-"));
    const databasePath = join(directory, "auth.sqlite");

    try {
      const first = new SqliteAuthStorageProvider(databasePath);
      await first.set("magic_link:one", "token-payload", 60);
      await first.addToCollection("sessions:person@example.com", "refresh-one", 60);
      await first.addToCollection("sessions:person@example.com", "refresh-two", 60);
      first.close();

      const second = new SqliteAuthStorageProvider(databasePath);
      try {
        expect(await second.get("magic_link:one")).toBe("token-payload");
        expect(await second.findKeys("magic_link:*")).toEqual(["magic_link:one"]);
        expect(await second.getCollection("sessions:person@example.com")).toEqual([
          "refresh-one",
          "refresh-two",
        ]);
        expect(await second.removeOldestFromCollection("sessions:person@example.com")).toBe(
          "refresh-one",
        );
        expect(await second.getCollection("sessions:person@example.com")).toEqual(["refresh-two"]);
      } finally {
        second.close();
      }
    } finally {
      rmSync(directory, { force: true, recursive: true });
    }
  });

  it("does not return expired keys or collections", async () => {
    const provider = new SqliteAuthStorageProvider(":memory:");

    try {
      await provider.set("expired", "value", -1);
      await provider.addToCollection("expired-sessions", "refresh", -1);

      expect(await provider.get("expired")).toBeNull();
      expect(await provider.getCollection("expired-sessions")).toEqual([]);
      expect(await provider.findKeys("*")).toEqual([]);
    } finally {
      provider.close();
    }
  });
});
