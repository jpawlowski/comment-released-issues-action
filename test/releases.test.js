import assert from "node:assert/strict";
import { test } from "node:test";
import {
  closingReferences,
  directory,
  ownWords,
  parseTags,
  releaseLine,
  revertedCommits,
  revertedPulls,
} from "../src/releases.js";

const where = { repository: "Owner/Repo", webUrl: "https://git.example.org" };

test("closing keywords, in every spelling a forge closes on", () => {
  const text = `close #1 Closes: #2 closed #3 fix #4 Fixes owner/repo#5 fixed #6 resolve #7 Resolves #8 resolved #9
  closes https://git.example.org/owner/repo/issues/10`;
  assert.deepEqual(closingReferences(text, where), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
});

test("mentions, other repositories, comments and code close nothing", () => {
  const text =
    "see #1, prefixes #2, fixes other/repo#3, fixes https://else.org/owner/repo/issues/4\n" +
    "<!-- Closes #5 -->\n`closes #6`\n```\nfixes #7\n```";
  assert.deepEqual(closingReferences(text, where), []);
});

for (const text of [
  "~~~\ncloses #1\n~~~",
  "```\ncloses #1",
  "<!-- closes #1",
  "````\n```\ncloses #1\n```\n````",
  "Example:\n\n    closes #1",
  "fix #1abc",
  "fixes https://git.example.org/owner/repo/issues/x/issues/3",
]) {
  test(`${JSON.stringify(text)} closes nothing`, () => {
    assert.deepEqual(closingReferences(text, where), []);
  });
}

test("text after a closed code block counts again", () => {
  assert.deepEqual(closingReferences("```\nx\n```\ncloses #1", where), [1]);
});

test("a nested list item and inline backticks hide nothing", () => {
  assert.deepEqual(closingReferences("- item\n    - fixes #2", where), [2]);
  assert.deepEqual(closingReferences("- item\n\n    - fixes #3", where), [3]);
  assert.deepEqual(closingReferences("```foo``` breaks\nfixes #4", where), [4]);
});

test("a revert takes back what it names, unless it is reverted itself, in either order", () => {
  const revert = (sha) => `Revert "x"\n\nThis reverts commit ${sha}, reversing changes made to abc.`;
  const list = (...messages) => messages.map((message, i) => ({ sha: `${i}`.repeat(10), message }));
  const dead = (commits) => [commits, [...commits].reverse()].map((c) => [...revertedCommits(c).keys()]);
  const [a, b] = ["0000000000", "1111111111"];
  assert.deepEqual(dead(list("fix: a", revert(a))), [[a], [a]]);
  assert.deepEqual(dead(list("fix: a", revert(a), revert(b))), [[b], [b]]);
  assert.deepEqual(dead(list("Revert to the old timeout")), [[], []]);
});

for (const text of ["Example:\r\n\r\n    closes #1", "Example:\n\n    - closes #1"]) {
  test(`${JSON.stringify(text)} closes nothing`, () => {
    assert.deepEqual(closingReferences(text, where), []);
  });
}

test("a conventional revert's subject closes nothing", () => {
  assert.deepEqual(closingReferences(ownWords("revert(ui)!: fix: a, fixes #1"), where), []);
});

test("the quoted subject of a revert closes nothing, its body does", () => {
  assert.deepEqual(closingReferences(ownWords('Revert "fixes #1"\n\nfixes #2'), where), [2]);
});

test("a path however it is written", () => {
  assert.deepEqual(["./", ".", "/a/b/", "./a"].map(directory), ["", "", "a/b", "a"]);
});

for (const [tag, line] of [
  ["v1.0.0", ""],
  ["r2-client-v1.0.0", "r2-client-"],
  ["v8-engine-v1.0.0", "v8-engine-"],
  ["@acme/r2@1.0.0", "@acme/r2@"],
  ["2fa@1.0.0", "2fa@"],
  ["v1.0.0-rc.1", ""],
  ["2026-12-14.1", ""],
  ["app_1.1", "app_"],
  ["r2-client-v1.0", "r2-client-"],
  ["v8-engine-v2", "v8-engine-"],
]) {
  test(`the release line of ${tag}`, () => {
    assert.equal(releaseLine(tag), line);
  });
}

test("tags as a list, a JSON array or release-please's outputs", () => {
  const tags = (input) => parseTags(input).map((entry) => entry.tags);
  assert.deepEqual(tags("v1, v2\nv1"), [["v1"], ["v2"]]);
  assert.deepEqual(tags('["v1"]'), [["v1"]]);
  assert.deepEqual(tags('[{"name":"pkg","version":"1.0.0"}]'), [["pkg@1.0.0", "v1.0.0"]]);
  assert.deepEqual(parseTags('{"tag_name":"v3","packages/a--tag_name":"a-v1","sha":"x"}'), [
    { tags: ["v3"], path: "." },
    { tags: ["a-v1"], path: "packages/a" },
  ]);
  assert.deepEqual(parseTags(""), []);
});

for (const text of ["``Closes #12``", "`Closes\n#12`", "``a ` closes #12``", "  <!-- closes #12\ntext"])
  test(`${JSON.stringify(text)} is hidden`, () => assert.deepEqual(closingReferences(text, where), []));

for (const text of [
  "Strip `<!--` from titles.\n\nFixes #3",
  "Strip <!-- markers.\nFixes #3",
  "```\n<!--\n```\nFixes #3",
  "A stray ` here.\n\nFixes #3 and another ` there",
])
  test(`${JSON.stringify(text)} closes #3`, () => assert.deepEqual(closingReferences(text, where), [3]));

test("a stray backtick does not pair with one inside a fence", () => {
  assert.deepEqual(closingReferences("the ` char\n```\nfoo ` bar\nCloses #5\n```", where), []);
  assert.deepEqual(closingReferences("a stray ` here\n- item `x`\nCloses #5", where), [5]);
  assert.deepEqual(closingReferences("escaped \\`x\nCloses #5 and `y`", where), [5]);
  assert.deepEqual(closingReferences("C:\\\\`fixes #5`", where), []);
  assert.deepEqual(closingReferences("`a\n2. b fixes #5`", where), []);
  assert.deepEqual(closingReferences("`a\n1. b`\nfixes #5", where), [5]);
  assert.deepEqual(closingReferences(`Intro <!-- ${"x".repeat(5000)} fixes #7 -->`, where), []);
});

test("many openings of a comment are scanned in reasonable time", () => {
  const started = Date.now();
  assert.deepEqual(closingReferences(`${"x<!--".repeat(13000)}\nCloses #5`, where), [5]);
  assert.ok(Date.now() - started < 2000);
});

test("a pull request that is taken back, in any case and as a list item", () => {
  for (const text of ["Reverts owner/repo#5", "reverts #5", "> - Reverts Owner/Repo#5", "x\n\nReverts #5\n"]) {
    assert.deepEqual(revertedPulls(text, where), [5], text);
  }
  assert.deepEqual(revertedPulls("Reverts other/repo#5\nSee Reverts #6\n`Reverts #7`", where), []);
});
