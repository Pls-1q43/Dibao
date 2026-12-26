import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { assertReleaseNotes } from "./notes.mjs";

const notes = version => readFileSync(`docs/release-notes-v${version}.md`, "utf8");

test("v0.4.5 requires its opening line, two populated languages and all seven bilingual comparisons", () => {
  const text = notes("0.4.5");
  assertReleaseNotes("0.4.5", text);
  for (const broken of [text.slice(1), text.replace(/^## English$/m, ""), text.replace(/^## 简体中文$/m, ""),
    text.replace(/^## English$[\s\S]*/m, "## English"), text.replace(/^\|.* ms .*$/m, ""), text.replace("14.2×", "")]) {
    assert.throws(() => assertReleaseNotes("0.4.5", broken));
  }
});

test("the v0.4.5 language exception does not extend to previous or subsequent versions", () => {
  const prior = notes("0.4.2");
  assertReleaseNotes("0.4.2", prior);
  for (const version of ["0.4.2", "0.4.6", "0.5.0"]) {
    assert.throws(() => assertReleaseNotes(version, notes("0.4.5")), /日本語/);
    for (const language of ["简体中文", "日本語", "English"]) {
      assert.throws(() => assertReleaseNotes(version, prior.replace(`## ${language}`, "")));
    }
  }
});
