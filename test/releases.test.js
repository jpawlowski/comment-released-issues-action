import assert from "node:assert/strict";
import { test } from "node:test";
import { closingReferences, parseTags, releaseLine, withoutReverted } from "../src/releases.js";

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

test("a revert takes back what it names", () => {
  const commits = [
    { sha: "aaaaaaaaaa", message: "fix: a\n\nfixes #1" },
    { sha: "bbbbbbbbbb", message: 'Revert "fix: a"\n\nfixes #1\n\nThis reverts commit aaaaaaaaaa.' },
    { sha: "cccccccccc", message: "fix: c" },
  ];
  assert.deepEqual(
    withoutReverted(commits).map((c) => c.sha),
    ["cccccccccc"],
  );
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
