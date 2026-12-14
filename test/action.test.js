import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { fakeGitHub, issue, release, simple } from "./fake-github.js";

const run = async (server, inputs = {}, env) => server.action({ tag: "v1.0.1", ...inputs }, env);

describe("what gets a comment", () => {
  test("only resolved issues that a user reported, once each", async () => {
    const server = fakeGitHub({
      releases: [release("v1.0.1"), release("v1.0.0")],
      ranges: { "v1.0.0...v1.0.1": ["aaa", "bbb"] },
      commits: { aaa: { pulls: { 20: [2, 3, 4, 5, 6] } }, bbb: { message: "fix: b\n\nfixes #2, closes #7" } },
      issues: {
        2: issue(2),
        3: issue(3, { author_association: "OWNER" }),
        4: issue(4, { user: { login: "renovate[bot]", type: "Bot" } }),
        5: issue(5, { state_reason: "not_planned" }),
        6: issue(6, { state: "open", state_reason: null }),
        7: issue(7, { pull_request: {} }),
      },
    });
    const result = await run(server);
    assert.equal(result.code, 0);
    assert.deepEqual(server.commented(), [2]);
    assert.match(server.body(2), /part of \[v1\.0\.1\]\(https:\/\/github\.com\/owner\/repo\/releases\/tag\/v1\.0\.1\)/);
  });

  test("nothing twice", async () => {
    const server = simple();
    await run(server);
    const second = await run(server);
    assert.deepEqual(server.commented(), [2]);
    assert.equal(second.outputs.count, "0");
  });

  test("a marker from somebody else does not silence the comment", async () => {
    const forged = {
      body: "<!-- comment-released-issues:v1.0.1 -->",
      author_association: "NONE",
      user: { login: "x" },
    };
    const server = simple({}, { comments: { 2: [forged] } });
    await run(server);
    assert.deepEqual(server.commented(), [2]);
  });

  for (const [inputs, changes, expected] of [
    [{ "skip-author-associations": "" }, { author_association: "OWNER" }, [2]],
    [{ "skip-author-associations": "owner, contributor" }, { author_association: "CONTRIBUTOR" }, []],
    [{ "skip-authors": "Reporter" }, {}, []],
    [{ "skip-labels": "wontannounce" }, { labels: [{ name: "WontAnnounce" }] }, []],
    [{ "skip-bots": "false" }, { user: { login: "some[bot]", type: "Bot" } }, [2]],
  ]) {
    test(`${JSON.stringify(inputs)} with ${JSON.stringify(changes)}`, async () => {
      const server = simple(changes);
      await run(server, inputs);
      assert.deepEqual(server.commented(), expected);
    });
  }

  test("commit keywords can be switched off", async () => {
    const server = fakeGitHub({
      releases: [release("v1.0.1"), release("v1.0.0")],
      ranges: { "v1.0.0...v1.0.1": ["aaa"] },
      commits: { aaa: { message: "fix: a\n\nfixes #2" } },
      issues: { 2: issue(2) },
    });
    await run(server, { "commit-keywords": "false" });
    assert.deepEqual(server.commented(), []);
  });

  test("pull requests on request, with their own text", async () => {
    const server = simple();
    const result = await run(server, { "include-pull-requests": "true" });
    assert.deepEqual(server.commented(), [2, 9]);
    assert.match(server.body(9), /^This pull request is part of/);
    assert.equal(result.outputs["pull-requests"], "[9]");
  });
});

describe("what is said", () => {
  test("own text with every placeholder, unknown ones left alone", async () => {
    const server = simple();
    await run(server, {
      comment: "{release_url} {release_name} {tag} {version} {previous_tag} {repository} @{author} {number} {nope}",
    });
    assert.equal(
      server.body(2).split("\n")[0],
      "https://github.com/owner/repo/releases/tag/v1.0.1 v1.0.1 v1.0.1 1.0.1 v1.0.0 owner/repo @reporter 2 {nope}",
    );
  });

  test("labels, alone when the comment is empty", async () => {
    const server = simple();
    await run(server, { comment: "", "add-labels": "released, shipped" });
    assert.deepEqual(server.posted, [{ number: 2, labels: ["released", "shipped"] }]);
  });
});

describe("safety", () => {
  test("a dry run posts nothing and still reports", async () => {
    const server = simple();
    const result = await run(server, { "dry-run": "TRUE", "add-labels": "released" });
    assert.deepEqual(server.posted, []);
    assert.equal(result.outputs.issues, "[2]");
    assert.match(result.summary, /Dry run: would comment on 1 issue/);
  });

  test("an unknown flag value stops before anything", async () => {
    const server = simple();
    const result = await run(server, { "dry-run": "yes" });
    assert.equal(result.code, 1);
    assert.deepEqual(server.calls, []);
  });

  test("more comments than max-comments posts none", async () => {
    const server = simple();
    const result = await run(server, { "max-comments": "1", "include-pull-requests": "true" });
    assert.equal(result.code, 1);
    assert.deepEqual(server.posted, []);
  });

  for (const failOnError of ["false", "true"]) {
    test(`a failed comment is a warning; fail-on-error ${failOnError}`, async () => {
      const server = simple({}, { fail: "POST https://api.github.com/repos/owner/repo/issues/2/comments" });
      const result = await run(server, { "fail-on-error": failOnError });
      assert.equal(result.code, failOnError === "true" ? 1 : 0);
      assert.match(result.log, /::warning .*#2/);
      // A write is never repeated: the first try may have been stored.
      assert.equal(server.calls.filter((c) => c.startsWith("POST") && c.endsWith("comments")).length, 1);
    });
  }

  test("a failed comparison stops instead of reaching further back", async () => {
    const server = fakeGitHub({
      releases: [release("v1.0.2"), release("v1.0.1"), release("v1.0.0")],
      ranges: { "v1.0.0...v1.0.2": ["aaa"] },
      fail: "v1.0.1...v1.0.2",
    });
    const result = await server.action({ tag: "v1.0.2" });
    assert.equal(result.code, 1);
    assert.deepEqual(server.posted, []);
  });

  test("text from a server cannot start a workflow command", async () => {
    const result = await run(simple({}, { fail: "compare" }));
    assert.doesNotMatch(result.log, /^::error::injected/m);
    assert.match(result.log, /%0A::error::injected|\\n::error::injected/);
  });
});

describe("which release", () => {
  test("a stable release announces again what a pre-release announced", async () => {
    const server = fakeGitHub({
      releases: [release("v1.1.0"), release("v1.1.0-beta.1"), release("v1.0.0")],
      ranges: { "v1.0.0...v1.1.0-beta.1": ["aaa"], "v1.0.0...v1.1.0": ["aaa"] },
      commits: { aaa: { pulls: { 9: [2] } } },
      issues: { 2: issue(2) },
    });
    await server.action({ tag: "v1.1.0-beta.1" });
    await server.action({ tag: "v1.1.0" });
    assert.match(server.posted[0].body, /pre-release/);
    assert.equal(server.posted.length, 2);
  });

  test("pre-releases can be left silent", async () => {
    const server = fakeGitHub({ releases: [release("v1.1.0-rc.1"), release("v1.0.0")] });
    const result = await server.action({ tag: "v1.1.0-rc.1", "comment-on-prereleases": "false" });
    assert.equal(result.code, 0);
    assert.equal(result.outputs.count, "0");
  });

  test("after only pre-releases the range starts at the oldest", async () => {
    const server = fakeGitHub({
      releases: [release("v1.0.0"), release("v1.0.0-beta.2"), release("v1.0.0-beta.1")],
      ranges: { "v1.0.0-beta.2...v1.0.0": [], "v1.0.0-beta.1...v1.0.0": [] },
    });
    const result = await server.action({ tag: "v1.0.0" });
    assert.equal(result.outputs["previous-tag"], "v1.0.0-beta.1");
  });

  for (const [tag, previous, other, inputs] of [
    ["v2", "v1"],
    ["2026-12-14.1", "2026-12-14"],
    ["v1.5.0", "1.4.0"],
    ["pkg@1.1.0", "pkg@1.0.0", "other@2.0.0"],
    ["lib-v1.1.0", "lib-v1.0.0", "cli-v2.0.0"],
    ["app_1.1", "app_1.0", "app_1.0-nightly", { "tag-prefix": "app_", "previous-tag": "app_1.0" }],
  ]) {
    test(`${tag} follows ${previous}`, async () => {
      const server = fakeGitHub({
        releases: [release(tag), ...(other ? [release(other)] : []), release(previous)],
        ranges: { [`${previous}...${tag}`]: [], ...(other ? { [`${other}...${tag}`]: [] } : {}) },
      });
      const result = await server.action({ tag, path: ".", ...inputs });
      assert.equal(result.outputs["previous-tag"], previous);
    });
  }

  test("several tags at once, and the tag of a tag push", async () => {
    const releases = [release("b-v1.1.0"), release("a-v1.1.0"), release("b-v1.0.0"), release("a-v1.0.0")];
    const ranges = { "a-v1.0.0...a-v1.1.0": [], "b-v1.0.0...b-v1.1.0": [] };
    const many = await fakeGitHub({ releases, ranges }).action({
      tag: '{"pkg/a--tag_name":"a-v1.1.0","pkg/b--tag_name":"b-v1.1.0","releases_created":"true"}',
    });
    assert.equal(many.outputs["previous-tag"], "a-v1.0.0 b-v1.0.0");
    const pushed = await fakeGitHub({ releases, ranges }).action(
      { path: "pkg/a" },
      { GITHUB_REF_TYPE: "tag", GITHUB_REF_NAME: "a-v1.1.0" },
    );
    assert.equal(pushed.outputs["previous-tag"], "a-v1.0.0");
  });

  test("changesets' root package is found by its v tag", async () => {
    const result = await run(simple(), { tag: '[{"name":"pkg","version":"1.0.1"}]' });
    assert.equal(result.outputs.issues, "[2]");
  });

  test("an unknown or missing tag fails", async () => {
    assert.equal((await run(simple(), { tag: "v9" })).code, 1);
    assert.equal((await simple().action({})).code, 1);
  });
});

describe("monorepo", () => {
  const monorepo = () =>
    fakeGitHub({
      releases: [release("b-v1.1.0"), release("a-v1.5.0"), release("b-v1.0.0")],
      ranges: { "b-v1.0.0...b-v1.1.0": ["aaa", "bbb"] },
      commits: {
        aaa: { message: "fix: a\n\nfixes #1", files: ["packages/a/x.js"] },
        bbb: { message: "fix: b\n\nfixes #2", files: ["packages/b/x.js"] },
      },
      issues: { 1: issue(1), 2: issue(2) },
    });

  test("only commits that change the package count", async () => {
    const server = monorepo();
    await server.action({ tag: "b-v1.1.0", path: "packages/b/" });
    assert.deepEqual(server.commented(), [2]);
  });

  test("release-please's outputs carry the path", async () => {
    const server = monorepo();
    await server.action({ tag: '{"packages/b--tag_name":"b-v1.1.0"}' });
    assert.deepEqual(server.commented(), [2]);
  });

  test("without a path nothing is guessed", async () => {
    const server = monorepo();
    assert.equal((await server.action({ tag: "b-v1.1.0" })).code, 1);
    assert.deepEqual(server.posted, []);
  });

  test("a merge of the main branch does not pull a package's change into another", async () => {
    const server = fakeGitHub({
      releases: [release("b-v1.1.0"), release("a-v1.5.0"), release("b-v1.0.0")],
      ranges: { "b-v1.0.0...b-v1.1.0": ["aaa", "bbb"] },
      commits: {
        aaa: { files: ["packages/a/x.js"], pulls: { 9: [1] } },
        bbb: { message: "Merge main, fixes #1", parents: 2, files: ["packages/b/x.js"], pulls: { 9: [1] } },
      },
      pullFiles: { 9: ["packages/a/x.js"] },
      issues: { 1: issue(1) },
    });
    await server.action({ tag: "b-v1.1.0", path: "./packages/b" });
    assert.deepEqual(server.commented(), []);
  });

  test("one path cannot serve several tags", async () => {
    const result = await monorepo().action({ tag: "b-v1.1.0 a-v1.5.0", path: "packages/b" });
    assert.equal(result.code, 1);
  });
});

describe("where the token goes and what gets written", () => {
  test("another server needs its own token", async () => {
    const server = simple();
    const result = await run(server, { "api-url": "https://git.example.org/api/v1" });
    assert.equal(result.code, 1);
    assert.deepEqual(server.calls, []);
  });

  test("an empty comment silences pre-releases and pull requests too", async () => {
    const server = fakeGitHub({
      releases: [release("v1.1.0-rc.1"), release("v1.0.0")],
      ranges: { "v1.0.0...v1.1.0-rc.1": ["aaa"] },
      commits: { aaa: { pulls: { 9: [2] } } },
      issues: { 2: issue(2), 9: issue(9, { pull_request: {} }) },
    });
    await server.action({ tag: "v1.1.0-rc.1", comment: "", "add-labels": "released", "include-pull-requests": "true" });
    assert.deepEqual(server.commented(), []);
    assert.equal(server.posted.length, 2);
  });

  test("labels that failed are added by the next run", async () => {
    const comments = {};
    const broken = simple({}, { comments, fail: "/issues/2/labels" });
    const first = await run(broken, { "add-labels": "released" });
    assert.equal(first.outputs.issues, "[2]");
    const fixed = simple({}, { comments });
    await run(fixed, { "add-labels": "released" });
    assert.deepEqual(fixed.posted, [{ number: 2, labels: ["released"] }]);
  });
});

test("a reverted pull request is not announced", async () => {
  const server = fakeGitHub({
    releases: [release("v1.0.1"), release("v1.0.0")],
    ranges: { "v1.0.0...v1.0.1": ["aaaaaaa1", "bbbbbbb2", "ccccccc3"] },
    commits: {
      aaaaaaa1: { message: "fix: a, fixes #2", pulls: { 9: [2] } },
      bbbbbbb2: { message: "Merge pull request #9", parents: 2, pulls: { 9: [2] } },
      ccccccc3: { message: 'Revert "a"\n\nThis reverts commit bbbbbbb2, reversing changes made to x.' },
    },
    issues: { 2: issue(2) },
  });
  await server.action({ tag: "v1.0.1" });
  assert.deepEqual(server.commented(), []);
});

test("a label that is already there is not written again", async () => {
  const server = simple({ labels: [{ name: "released" }] });
  const result = await server.action({ tag: "v1.0.1", comment: "", "add-labels": "released" });
  assert.deepEqual(server.posted, []);
  assert.equal(result.outputs.count, "0");
});

test("a label that failed alone is not counted", async () => {
  const server = simple({}, { fail: "/issues/2/labels" });
  const result = await server.action({ tag: "v1.0.1", comment: "", "add-labels": "released" });
  assert.equal(result.outputs.count, "0");
});

for (const [bodies, expected] of [
  [{ 10: "Reverts owner/repo#9" }, []],
  [{ 10: "Reverts owner/repo#9", 11: "Reverts owner/repo#10" }, [2]],
  [{ 10: "Reverts other/repo#9" }, [2]],
])
  test(`reverts by pull request: ${JSON.stringify(bodies)}`, async () => {
    const pulls = [9, ...Object.keys(bodies).map(Number)];
    const server = fakeGitHub({
      releases: [release("v1.0.1"), release("v1.0.0")],
      ranges: { "v1.0.0...v1.0.1": pulls.map((n) => `c${n}`) },
      commits: Object.fromEntries(pulls.map((n) => [`c${n}`, { pulls: { [n]: n === 9 ? [2] : [] } }])),
      bodies,
      issues: { 2: issue(2) },
    });
    await server.action({ tag: "v1.0.1" });
    assert.deepEqual(server.commented(), expected);
  });

test("a web address follows from the address of the API", async () => {
  const { webAddress } = await import("../src/main.js");
  for (const [api, web] of [
    ["https://api.github.com/", "https://github.com"],
    ["https://api.acme.ghe.com", "https://acme.ghe.com"],
    ["https://ghes.example.org/api/v3/", "https://ghes.example.org"],
    ["https://git.example.org/api/v1", "https://git.example.org"],
    ["https://api.example.org/api/v1", "https://api.example.org"],
  ]) {
    assert.equal(webAddress(api), web, api);
  }
});

test("on another server, an address in a commit message points at that server", async () => {
  const server = fakeGitHub({
    releases: [release("v1.0.1"), release("v1.0.0")],
    ranges: { "v1.0.0...v1.0.1": ["aaa"] },
    commits: { aaa: { message: "fixes https://git.example.org/owner/repo/issues/2" } },
    issues: { 2: issue(2) },
  });
  await server.action({
    tag: "v1.0.1",
    provider: "github",
    "api-url": "https://git.example.org",
    "github-token": "other",
  });
  assert.deepEqual(server.commented(), [2]);
});

test("a revert within a pull request leaves the pull request", async () => {
  const server = fakeGitHub({
    releases: [release("v1.0.1"), release("v1.0.0")],
    ranges: { "v1.0.0...v1.0.1": ["aaaaaaa1", "bbbbbbb2", "ccccccc3"] },
    commits: {
      aaaaaaa1: { message: "wip", pulls: { 9: [2] } },
      bbbbbbb2: { message: 'Revert "wip"\n\nThis reverts commit aaaaaaa1.', pulls: { 9: [2] } },
      ccccccc3: { message: "fix: a", pulls: { 9: [2] } },
    },
    issues: { 2: issue(2) },
  });
  await server.action({ tag: "v1.0.1" });
  assert.deepEqual(server.commented(), [2]);
});
