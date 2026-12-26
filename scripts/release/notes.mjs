import assert from "node:assert/strict";

// Only v0.4.5 has a bilingual release brief. Keep both gates on one policy.
export function assertReleaseNotes(version, text) {
  const sections = text.split(/^## /m).slice(1).map(part => part.trim().split(/\r?\n/));
  const languages = version === "0.4.5" ? ["简体中文", "English"] : ["简体中文", "日本語", "English"];
  for (const language of languages) {
    const matches = sections.filter(([heading]) => heading.trim() === language);
    assert.equal(matches.length, 1, `Expected one release notes section: ${language}`);
    assert(matches[0].slice(1).join("\n").trim(), `Empty release notes section: ${language}`);
  }
  if (version === "0.4.5") {
    assert.equal(text.split(/\r?\n/, 1)[0], "不要碰坏任何东西，但让速度提升 100%", "Missing v0.4.5 opening line");
    assert.deepEqual(sections.map(([title]) => title.trim()), languages, "Expected Chinese then English");
    const rows = text.split(/\r?\n/).filter(line => /^\|.*\|$/.test(line));
    assert.equal(rows.length, 9, "Expected one seven-row performance comparison");
    for (const row of rows.slice(2)) {
      const cells = row.slice(1, -1).split("|").map(cell => cell.trim());
      assert.equal(cells.length, 5);
      assert.match(cells[0], /\p{Script=Han}/u);
      assert.match(cells[0], /[A-Za-z]{3}/);
      for (const time of cells.slice(1, 3)) assert.match(time, /^[\d,]+ ms$/);
      assert.match(cells[3], /^\d+\.\d%$/);
      assert.match(cells[4], /^\d+\.\d×$/);
    }
  }
}
