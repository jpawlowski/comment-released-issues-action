// A GitHub that answers the calls of the action from a description of releases, commits and issues.

import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { run } from "../src/main.js";
import { defaultInputs } from "./defaults.js";

export const issue = (number, changes = {}) => ({
  number,
  state: "closed",
  state_reason: "completed",
  author_association: "NONE",
  user: { login: "reporter", type: "User" },
  labels: [],
  ...changes,
});

export const release = (tag, changes = {}) => ({
  tag_name: tag,
  name: tag,
  prerelease: /-(alpha|beta|rc)/.test(tag),
  draft: false,
  html_url: `https://github.com/owner/repo/releases/tag/${tag}`,
  ...changes,
});

/**
 * releases: newest first. ranges: "base...head" to commit ids; a pair not named shares no history.
 * commits: id to { message, files, parents, pulls: { number: [linked issue numbers] } }. A pull request's files are
 * those of its commits unless pullFiles names them. issues: number to issue.
 * fail: substring of "METHOD url" whose calls fail with 502.
 */
export function fakeGitHub({
  releases,
  ranges = {},
  commits = {},
  pullFiles = {},
  bodies = {},
  issues = {},
  comments = {},
  fail,
}) {
  const posted = [];
  const calls = [];
  const reply = (status, data, headers = {}) =>
    new Response(data === undefined ? "" : JSON.stringify(data), { status, headers });

  async function fetch(url, { method, body, headers }) {
    calls.push(`${method} ${url}`);
    if (fail && `${method} ${url}`.includes(fail)) return reply(502, { message: "Server Error\n::error::injected" });
    const sent = body && JSON.parse(body);
    const { pathname } = new URL(url);
    assert.ok(headers.authorization.length > "token ".length);
    if (pathname === "/user") return reply(403, { message: "Resource not accessible by integration" });

    if (pathname === "/graphql") {
      const repository = {};
      for (const [, alias, sha] of sent.query.matchAll(/(c\d+): object\(oid: "(\w+)"\)/g)) {
        const nodes = Object.entries(commits[sha]?.pulls ?? {}).map(([number, linked]) => ({
          number: Number(number),
          merged: true,
          body: bodies[number] ?? "",
          closingIssuesReferences: {
            nodes: linked.map((n) => ({ number: n, repository: { nameWithOwner: "owner/repo" } })),
          },
        }));
        repository[alias] = { associatedPullRequests: { nodes } };
      }
      return reply(200, { data: { repository } });
    }
    const path = pathname.replace("/repos/owner/repo/", "");
    if (path === "releases") return reply(200, releases);
    const [, commit] = path.match(/^commits\/(\w+)$/) ?? [];
    if (commit) return reply(200, { files: (commits[commit]?.files ?? []).map((filename) => ({ filename })) });
    if (path.startsWith("compare/")) {
      const ids = ranges[decodeURIComponent(path.slice("compare/".length))];
      if (!ids) return reply(404, { message: "Not Found" });
      return reply(200, {
        status: "ahead",
        commits: ids.map((sha) => ({
          sha,
          commit: { message: commits[sha]?.message ?? sha },
          parents: Array(commits[sha]?.parents ?? 1).fill({}),
        })),
      });
    }
    const [, of] = path.match(/^pulls\/(\d+)\/commits$/) ?? [];
    if (of) {
      return reply(
        200,
        Object.keys(commits)
          .filter((sha) => commits[sha].pulls?.[of])
          .map((sha) => ({ sha })),
      );
    }
    const [, pull] = path.match(/^pulls\/(\d+)\/files$/) ?? [];
    if (pull) {
      const files = pullFiles[pull] ?? Object.values(commits).flatMap((c) => (c.pulls?.[pull] ? (c.files ?? []) : []));
      return reply(
        200,
        files.map((filename) => ({ filename })),
      );
    }
    const [, number, action] = path.match(/^issues\/(\d+)(?:\/(\w+))?$/) ?? [];
    if (!number) return reply(404, { message: `unexpected ${path}` });
    if (!action) return issues[number] ? reply(200, issues[number]) : reply(404, { message: "Not Found" });
    if (action === "labels") {
      posted.push({ number: Number(number), labels: sent.labels });
      return reply(200, []);
    }
    comments[number] ??= [];
    if (method === "POST") {
      comments[number].push({ body: sent.body, user: { login: "github-actions[bot]", type: "Bot" } });
      posted.push({ number: Number(number), body: sent.body });
      return reply(201, {});
    }
    return reply(200, comments[number]);
  }

  /** Run the action against this server with the shipped defaults and the given inputs. */
  async function action(inputs = {}, env = {}) {
    const directory = mkdtempSync(join(tmpdir(), "crit-"));
    const output = join(directory, "output");
    const summary = join(directory, "summary");
    writeFileSync(output, "");
    writeFileSync(summary, "");
    const log = [];
    const code = await run(
      {
        ...defaultInputs(),
        GITHUB_API_URL: "https://api.github.com",
        GITHUB_SERVER_URL: "https://github.com",
        GITHUB_REPOSITORY: "owner/repo",
        GITHUB_OUTPUT: output,
        GITHUB_STEP_SUMMARY: summary,
        "INPUT_DEFAULT-TOKEN": "token",
        INPUT_REPOSITORY: "owner/repo",
        ...env,
        ...Object.fromEntries(Object.entries(inputs).map(([k, v]) => [`INPUT_${k.toUpperCase()}`, v])),
      },
      { fetch, sleep: async () => {}, write: (line) => log.push(line) },
    );
    const outputs = {};
    for (const [, name, , value] of readFileSync(output, "utf8").matchAll(/^([\w-]+)<<(EOF-\S+)\n([\s\S]*?)\n\2$/gm)) {
      outputs[name] = value;
    }
    return { code, log: log.join("\n"), outputs, summary: readFileSync(summary, "utf8") };
  }

  return {
    action,
    posted,
    calls,
    /** The numbers that got a comment. */
    commented: () => posted.filter((p) => p.body !== undefined).map((p) => p.number),
    body: (number) => posted.find((p) => p.number === number && p.body !== undefined)?.body,
  };
}

/** v1.0.1 after v1.0.0 with one commit whose pull request closed issue 2. */
export const simple = (changes = {}, extra = {}) =>
  fakeGitHub({
    releases: [release("v1.0.1"), release("v1.0.0")],
    ranges: { "v1.0.0...v1.0.1": ["aaa"] },
    commits: { aaa: { message: "fix: a (#9)", pulls: { 9: [2] } } },
    issues: { 2: issue(2, changes), 9: issue(9, { pull_request: {}, state_reason: null }) },
    ...extra,
  });
