import assert from "node:assert/strict";
import { test } from "node:test";
import { createForge } from "../src/forge.js";

test("on Gitea, a label of the organization is used and not shadowed by a new one", async () => {
  const posted = [];
  const client = {
    pages: async (url) => (url.includes("/orgs/") ? [{ name: "Released" }] : [{ name: "bug" }]),
    post: async (url, body) => posted.push([url.split("/repos/owner/repo/")[1], body]),
  };
  const forge = createForge({ provider: "gitea", client, apiUrl: "https://f/api/v1", repository: "owner/repo" });
  await forge.addLabels(1, ["released", "shipped"]);
  assert.deepEqual(posted, [
    ["labels", { name: "shipped", color: "#0e8a16" }],
    ["issues/1/labels", { labels: ["Released", "shipped"] }],
  ]);
});
