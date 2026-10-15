import { describe, expect, test } from "bun:test";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { CaptureAppender } from "./capture-append.js";

async function fixture(
  run: (appender: CaptureAppender, root: string) => Promise<void>,
): Promise<void> {
  const root = await mkdtemp(join(tmpdir(), "dlog-capture-"));
  try {
    await writeFile(
      join(root, "config.toml"),
      `schema = "dlog-config/v1"
vault_roots = [${JSON.stringify(root)}]
daily_path = "%Y-%m-%d.md"
entry_prefix = "- *%H:%M* - "
[[includes]]
path = "rules.toml"
`,
    );
    await writeFile(
      join(root, "rules.toml"),
      `schema = "dlog-rules/v1"
[[rules]]
kind = "prefix"
match = ["W", "WORK"]
replace = "💼"
[[rules]]
kind = "global"
match = "REMOVE"
replace = ""
`,
    );
    const appender = new CaptureAppender({
      environment: {
        cwd: root,
        homeDirectory: root,
        variables: {
          DLOG_CONFIG: join(root, "config.toml"),
          PATH: process.env["PATH"],
        },
      },
      now: () => new Date(2026, 8, 30, 13, 14),
    });
    await run(appender, root);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

describe("structured capture library", () => {
  test("applies grouped rules and deduplicates unchanged rendered captures", async () =>
    fixture(async (appender, root) => {
      const path = join(root, "2026-09-30.md");
      await writeFile(path, "# Details\n\nkeep me\n\n# Log\n");
      const capturedAt = new Date(2026, 8, 30, 10, 23).toISOString();
      const input = { line: "WORK captured :)", capturedAt };
      await appender.append(input);
      const first = await readFile(path, "utf8");
      expect(first).toContain("# Details\n\nkeep me");
      expect(first).toContain("- *10:23* - 💼 captured :)");
      await appender.append(input);
      expect(await readFile(path, "utf8")).toBe(first);
    }));
  test("keeps timestamp-looking text literal and samples its clock only for omitted time", async () =>
    fixture(async (appender, root) => {
      const path = join(root, "2026-09-30.md");
      await writeFile(path, "# Log\n");
      await appender.append({ line: "12:34|literal" });
      await appender.append({
        line: "-5|literal",
        capturedAt: new Date(2026, 8, 30, 11, 12).toISOString(),
      });
      await appender.append({ line: "." });
      const content = await readFile(path, "utf8");
      expect(content).toContain("- *13:14* - 12:34|literal");
      expect(content).toContain("- *11:12* - -5|literal");
      expect(content).toContain("- *13:14* - ⬆︎");
    }));
  test("uses the captured instant across midnight with offsets and fractions", async () =>
    fixture(async (appender, root) => {
      const instant = new Date(2026, 8, 29, 23, 59, 12, 123);
      const shifted = new Date(instant.getTime() + 2 * 60 * 60 * 1000)
        .toISOString()
        .replace("Z", "+02:00");
      await writeFile(join(root, "2026-09-29.md"), "# Log\n");
      await writeFile(join(root, "2026-09-30.md"), "# Log\n");
      await appender.append({ line: "prior day", capturedAt: shifted });
      expect(await readFile(join(root, "2026-09-29.md"), "utf8")).toContain(
        "- *23:59* - prior day",
      );
      expect(await readFile(join(root, "2026-09-30.md"), "utf8")).toBe(
        "# Log\n",
      );
    }));
  test("rejects missing notes and headers instead of creating documents", async () =>
    fixture(async (appender, root) => {
      await expect(appender.append({ line: "missing" })).rejects.toThrow(
        "does not exist",
      );
      const path = join(root, "2026-09-30.md");
      await writeFile(path, "# Details\nonly this\n");
      await expect(appender.append({ line: "no header" })).rejects.toThrow(
        "No '# Log'",
      );
      expect(await readFile(path, "utf8")).toBe("# Details\nonly this\n");
    }));
  test("validates timestamps and text before writing, including blank rule output", async () =>
    fixture(async (appender, root) => {
      const path = join(root, "2026-09-30.md");
      await writeFile(path, "# Log\n");
      for (const input of [
        { line: "\n" },
        { line: "\ud800" },
        { line: "a".repeat(16385) },
        { line: "hello", capturedAt: "2025-02-29T00:00:00Z" },
        { line: "hello", capturedAt: "2026-09-30T10:00:00" },
        { line: "REMOVE" },
      ])
        await expect(appender.append(input)).rejects.toThrow();
      expect(await readFile(path, "utf8")).toBe("# Log\n");
    }));
});
