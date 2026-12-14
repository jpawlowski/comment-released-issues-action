// The action against a running Gitea or Forgejo; test/integration/run.sh starts one and runs this.

import assert from "node:assert/strict";
import { test } from "node:test";
import { run } from "../../src/main.js";
import { defaultInputs } from "../defaults.js";
import { seed } from "./seed.js";

const { FORGE_URL, OWNER_TOKEN, REPORTER_TOKEN } = process.env;

test("comments on and labels exactly the reporter's resolved issues, once", async () => {
  const { repository, api } = await seed({ url: FORGE_URL, ownerToken: OWNER_TOKEN, reporterToken: REPORTER_TOKEN });
  const env = {
    ...defaultInputs(),
    GITHUB_API_URL: `${FORGE_URL}/api/v1`,
    GITHUB_SERVER_URL: FORGE_URL,
    INPUT_REPOSITORY: repository,
    INPUT_TAG: "v1.1.0",
    "INPUT_GITHUB-TOKEN": OWNER_TOKEN,
    "INPUT_ADD-LABELS": "released",
    "INPUT_FAIL-ON-ERROR": "true",
  };

  assert.equal(await run(env), 0);
  assert.equal(await run(env), 0);

  for (const [number, comments, labels] of [
    [1, 1, ["released"]], // closed by the merged pull request
    [2, 1, ["released"]], // closed by a commit message
    [3, 0, []], // reported by the maintainer
    [4, 0, []], // only mentioned
    [6, 0, []], // closed by a commit that was reverted
  ]) {
    const issue = await api(`/issues/${number}`);
    assert.equal(issue.comments, comments, `comments on #${number}`);
    assert.deepEqual(
      issue.labels.map((l) => l.name),
      labels,
      `labels of #${number}`,
    );
  }
});

for (const [path, announced] of [
  ["a.txt", 1], // the merged pull request
  ["b.txt", 2], // the direct commit
])
  test(`path ${path} announces only what changed it`, async () => {
    const { repository, api } = await seed({ url: FORGE_URL, ownerToken: OWNER_TOKEN, reporterToken: REPORTER_TOKEN });
    const env = {
      ...defaultInputs(),
      GITHUB_API_URL: `${FORGE_URL}/api/v1`,
      GITHUB_SERVER_URL: FORGE_URL,
      INPUT_REPOSITORY: repository,
      INPUT_TAG: "v1.1.0",
      "INPUT_GITHUB-TOKEN": OWNER_TOKEN,
      INPUT_PATH: path,
      "INPUT_FAIL-ON-ERROR": "true",
    };

    assert.equal(await run(env), 0);

    for (const number of [1, 2]) {
      assert.equal((await api(`/issues/${number}`)).comments, number === announced ? 1 : 0, `comments on #${number}`);
    }
  });
