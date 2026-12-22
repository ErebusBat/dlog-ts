import { expect, test } from "bun:test";
import { logLineParts } from "./log-line.js";

test("log parts preserve spacing and visible text independently of terminal styling", () => {
  expect(
    logLineParts(
      "-  *09:05* - Read [[Draft|plan]] [notes](hidden(more)) `*raw*` **now**",
    ),
  ).toEqual([
    { role: "list_marker", text: "-" },
    { text: "  " },
    { role: "timestamp", text: "09:05" },
    { text: " " },
    { role: "entry_separator", text: "-" },
    { text: " " },
    { role: "message", text: "Read " },
    { role: "wiki_link", text: "plan" },
    { role: "message", text: " " },
    { role: "external_link", text: "notes" },
    { role: "message", text: " " },
    { role: "inline_code", text: "*raw*" },
    { role: "message", text: " " },
    { role: "strong", text: "now" },
  ]);
});
