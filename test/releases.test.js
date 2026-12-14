import assert from "node:assert/strict";
import { test } from "node:test";
import { closingReferences, parseTags } from "../src/releases.js";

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

test("tags as a list, a JSON array or release-please's outputs", () => {
  assert.deepEqual(parseTags("v1, v2\nv1"), ["v1", "v2"]);
  assert.deepEqual(parseTags('["v1"]'), ["v1"]);
  assert.deepEqual(parseTags('[{"name":"pkg","version":"1.0.0"}]'), ["pkg@1.0.0"]);
  assert.deepEqual(parseTags('{"tag_name":"v3","sha":"x"}'), ["v3"]);
  assert.deepEqual(parseTags(""), []);
});
