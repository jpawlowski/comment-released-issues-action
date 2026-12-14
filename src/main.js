// Comment on the issues that the pull requests and commits of a release closed.
//
// A release that cannot be found, or a range that cannot be determined, is an error. A single commit or issue that
// cannot be read or written is a warning: the release is already out.

import { createForge, detectProvider } from "./forge.js";
import { createClient } from "./http.js";
import { closingReferences, list, parseTags, releaseLine, render, withoutReverted } from "./releases.js";
import { createRunner } from "./runner.js";

const BOTS = ["gitea-actions", "forgejo-actions"];
const TRUSTED = ["OWNER", "MEMBER", "COLLABORATOR"];
// GitHub asks for at least a second between requests that write.
const PAUSE = 1000;

function readSettings(runner) {
  const { env } = runner;
  const flag = (name, fallback) => {
    const value = runner.input(name, fallback).toLowerCase();
    // A comment cannot be taken back, so a value that is neither of the two stops the run.
    if (value !== "true" && value !== "false") throw new Error(`${name} must be true or false, not ${value}`);
    return value === "true";
  };
  const apiUrl = runner.input("api-url") || env.GITHUB_API_URL || "https://api.github.com";
  const requested = runner.input("provider", "auto") || "auto";
  if (!["auto", "github", "gitea", "forgejo"].includes(requested)) {
    throw new Error(`provider must be auto, github, gitea or forgejo, not ${requested}`);
  }
  const provider = requested === "auto" ? detectProvider(apiUrl) : requested === "forgejo" ? "gitea" : requested;
  const limit = Number(runner.input("max-comments", "100"));
  if (!Number.isInteger(limit) || limit < 1) throw new Error("max-comments must be a positive number");

  // The workflow's own token goes only to the server that issued it.
  const server = (url) => new URL(url).origin;
  const elsewhere = server(apiUrl) !== server(env.GITHUB_API_URL || "https://api.github.com");
  const token = runner.input("github-token") || (elsewhere ? "" : runner.input("default-token"));
  if (!token) throw new Error(elsewhere ? "Set github-token for the server named by api-url" : "github-token is empty");

  const releases = parseTags(runner.input("tag") || (env.GITHUB_REF_TYPE === "tag" ? env.GITHUB_REF_NAME : ""));
  const previousTag = runner.input("previous-tag");
  if (previousTag && releases.length > 1) throw new Error("previous-tag works with a single tag only");

  return {
    releases,
    paths: runner
      .input("path")
      .split(/[,\n]+/)
      .map((path) => path.trim())
      .filter(Boolean),
    previousTag,
    tagPrefix: runner.input("tag-prefix"),
    repository: runner.input("repository") || env.GITHUB_REPOSITORY,
    token,
    provider,
    apiUrl,
    graphqlUrl: (!runner.input("api-url") && env.GITHUB_GRAPHQL_URL) || `${apiUrl.replace(/\/(v3\/?)?$/, "")}/graphql`,
    webUrl: env.GITHUB_SERVER_URL || "https://github.com",
    comment: runner.input("comment"),
    prereleaseComment: runner.input("prerelease-comment"),
    pullRequestComment: runner.input("pull-request-comment"),
    prereleases: flag("comment-on-prereleases", "true"),
    includePulls: flag("include-pull-requests", "false"),
    commitKeywords: flag("commit-keywords", "true"),
    skipAssociations: list(runner.input("skip-author-associations")),
    skipAuthors: list(runner.input("skip-authors")),
    skipBots: flag("skip-bots", "true"),
    skipLabels: list(runner.input("skip-labels")),
    addLabels: runner
      .input("add-labels")
      .split(/[,\n]+/)
      .map((l) => l.trim())
      .filter(Boolean),
    limit,
    dryRun: flag("dry-run", "false"),
    failOnError: flag("fail-on-error", "false"),
  };
}

/** The newest published release behind `release`, or null. */
async function previousRelease(forge, releases, release, tagPrefix) {
  const line = releaseLine(release.tag_name);
  // A stable release looks past pre-releases, so an issue announced in a pre-release is announced once more when
  // the change reaches everyone. Where only pre-releases came before, the range starts at the oldest of them.
  let fallback = null;
  for (const candidate of releases) {
    const tag = candidate.tag_name;
    if (tag === release.tag_name) continue;
    if (tagPrefix ? !tag.startsWith(tagPrefix) : releaseLine(tag) !== line) continue;
    try {
      if (!(await forge.isAncestor(tag, release.tag_name))) continue;
    } catch (error) {
      // Only "no common history" rules a release out. Any other failure would move the range further back.
      if (error.status === 404) continue;
      throw new Error(`Could not compare ${tag} with ${release.tag_name}: ${error.message}`);
    }
    if (release.prerelease || !candidate.prerelease) return tag;
    fallback = tag;
  }
  return fallback;
}

/** The directories whose commits belong to this release; empty for the whole repository. */
function releasePaths(settings, releases, tag, derived) {
  const given = settings.paths.length > 0 ? settings.paths : derived ? [derived] : [];
  const directories = given.map((path) => path.replace(/^\.\/|\/+$/g, ""));
  if (directories.length > 0) return directories.includes(".") ? [] : directories;
  // Without it, a change to one package of a monorepo would be announced as part of another one.
  const line = releaseLine(tag);
  if (line && releases.some((r) => releaseLine(r.tag_name) !== line)) {
    throw new Error(
      `${tag} is one of several release lines of this repository: set path to the directory of its package, ` +
        `or to "." if the release contains the whole repository`,
    );
  }
  return [];
}

async function touching(forge, commits, paths, problem) {
  if (paths.length === 0) return commits;
  const found = [];
  for (const commit of commits) {
    try {
      const files = await forge.files(commit.sha);
      if (files.some((file) => paths.some((path) => file === path || file.startsWith(`${path}/`)))) found.push(commit);
    } catch (error) {
      problem(`Could not read the files of commit ${commit.sha}: ${error.message}`);
    }
  }
  return found;
}

/** Why this issue or pull request gets no comment, or null if it gets one. */
async function skipReason(forge, settings, item, isPull) {
  const login = item.user?.login ?? "";
  if (Boolean(item.pull_request) !== isPull) return isPull ? "not a pull request" : "a pull request";
  if (item.state !== "closed") return "not closed";
  if (!isPull && item.state_reason && item.state_reason !== "completed") return `closed as ${item.state_reason}`;
  if (settings.skipBots && (item.user?.type === "Bot" || login.endsWith("[bot]") || BOTS.includes(login))) {
    return "opened by a bot";
  }
  if (settings.skipAuthors.includes(login.toLowerCase())) return `opened by ${login}`;
  const label = (item.labels ?? []).find((l) => settings.skipLabels.includes(l.name.toLowerCase()));
  if (label) return `labelled ${label.name}`;
  if (settings.skipAssociations.length > 0) {
    const association = String(await forge.association(item)).toLowerCase();
    if (settings.skipAssociations.includes(association)) return `opened by ${association}`;
  }
  return null;
}

/** The candidates of one release: what would get which comment. */
async function plan({ forge, settings, runner, releases, wanted, problem }) {
  const release = wanted.tags.map((name) => releases.find((r) => r.tag_name === name)).find(Boolean);
  if (!release) {
    throw new Error(`No published release with the tag ${wanted.tags.join(" or ")} in ${settings.repository}`);
  }
  const tag = release.tag_name;
  const result = { tag, previousTag: "", release, targets: [] };

  if (release.prerelease && !settings.prereleases) {
    runner.notice(`${tag} is a pre-release and comment-on-prereleases is false, so no comments`);
    return result;
  }
  const from = settings.previousTag || (await previousRelease(forge, releases, release, settings.tagPrefix));
  if (!from) {
    runner.notice(`No published release before ${tag}: nothing to compare with, no comments`);
    return result;
  }
  result.previousTag = from;
  const paths = releasePaths(settings, releases, tag, wanted.path);

  runner.group(`Looking up what changed from ${from} to ${tag}`);
  const commits = await touching(forge, withoutReverted(await forge.commits(from, tag)), paths, problem);
  const { pulls, issues, texts } = await forge.linked(commits, problem);
  if (settings.commitKeywords) texts.push(...commits.map((c) => c.message));
  for (const text of texts) {
    for (const number of closingReferences(text, settings)) issues.add(number);
  }
  runner.info(`${commits.length} commit(s), ${pulls.size} pull request(s), ${issues.size} closed issue reference(s)`);

  const candidates = [...issues].map((number) => ({ number, isPull: false }));
  if (settings.includePulls) candidates.push(...[...pulls].map((number) => ({ number, isPull: true })));
  candidates.sort((a, b) => a.number - b.number);

  for (const { number, isPull } of candidates) {
    try {
      const item = await forge.issue(number);
      const reason = await skipReason(forge, settings, item, isPull);
      if (reason) runner.info(`#${number} gets no comment: ${reason}`);
      else result.targets.push({ number, isPull, author: item.user?.login ?? "" });
    } catch (error) {
      problem(`Could not read #${number}: ${error.message}`);
    }
  }
  runner.endGroup();
  return result;
}

/** Post the comment and labels of one target. Returns whether it counts as announced now. */
async function announce({ forge, settings, runner, self, sleep, problem, tag, release, previousTag, target }) {
  const { number, isPull, author } = target;
  // An empty comment switches all comments off and leaves the labels; the other two switch off only themselves.
  const template = !settings.comment
    ? ""
    : isPull
      ? settings.pullRequestComment
      : release.prerelease
        ? settings.prereleaseComment
        : settings.comment;
  if (!template && settings.addLabels.length === 0) return false;

  const marker = `<!-- comment-released-issues:${tag} -->`;
  const label = async () => {
    if (settings.addLabels.length === 0 || settings.dryRun) return;
    try {
      await forge.addLabels(number, settings.addLabels);
      await sleep(PAUSE);
    } catch (error) {
      problem(`Could not label #${number}: ${error.message}`);
    }
  };

  for (const comment of await forge.comments(number)) {
    if (!comment.body?.includes(marker)) continue;
    // Only a marker from a bot, a maintainer or the token's own user counts, so that nobody else can silence
    // the comment.
    const user = comment.user ?? {};
    const own = user.type === "Bot" || BOTS.includes(user.login) || (self && user.login === self);
    if (own || TRUSTED.includes(await forge.association({ ...comment, user }))) {
      runner.info(`#${number} already has the comment for ${tag}`);
      // The labels may have failed on the run that posted it.
      await label();
      return false;
    }
  }
  if (settings.dryRun) {
    runner.info(`Dry run: would comment on #${number}`);
    return true;
  }
  if (template) {
    const name = release.name || tag;
    const body = render(template, {
      release_link: `[${name}](${release.html_url})`,
      release_url: release.html_url,
      release_name: name,
      tag,
      version: tag.slice(releaseLine(tag).length).replace(/^[vr]/, ""),
      previous_tag: previousTag,
      repository: settings.repository,
      author,
      number,
    });
    await forge.comment(number, `${body}\n\n${marker}`);
    await sleep(PAUSE);
  }
  await label();
  runner.info(`${template ? "Commented on" : "Labelled"} #${number}`);
  return true;
}

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export async function run(env, { fetch, sleep = wait, write } = {}) {
  const runner = createRunner(env, write);
  const done = [];
  let problems = 0;
  const problem = (message) => {
    problems++;
    runner.warning(message);
  };

  try {
    const settings = readSettings(runner);
    if (settings.releases.length === 0) {
      throw new Error("Set the tag input, or run this action on a release or tag event");
    }
    if (!settings.repository) throw new Error("repository must not be empty");

    const client = createClient({ token: settings.token, fetch, sleep });
    const forge = createForge({ ...settings, client });
    const releases = (await forge.releases()).filter((r) => !r.draft);

    // Everything is planned before anything is posted, so that the limit can stop a wrong range in time.
    const plans = [];
    for (const wanted of settings.releases) {
      plans.push(await plan({ forge, settings, runner, releases, wanted, problem }));
    }
    const total = plans.reduce((sum, p) => sum + p.targets.length, 0);
    if (total > settings.limit) {
      throw new Error(`${total} comments exceed max-comments (${settings.limit}); nothing was posted`);
    }

    const self = total > 0 ? await forge.self() : null;
    for (const { tag, previousTag, release, targets } of plans) {
      const announced = { tag, previousTag, issues: [], pullRequests: [] };
      done.push(announced);
      for (const target of targets) {
        try {
          const context = { forge, settings, runner, self, sleep, problem, tag, release, previousTag, target };
          if (await announce(context)) {
            announced[target.isPull ? "pullRequests" : "issues"].push(target.number);
          }
        } catch (error) {
          problem(`Could not comment on #${target.number}: ${error.message}`);
        }
      }
    }
    report(runner, settings, done);
  } catch (error) {
    runner.error(error.message);
    return 1;
  }
  return problems > 0 && runner.input("fail-on-error").toLowerCase() === "true" ? 1 : 0;
}

function report(runner, settings, done) {
  const unique = (key) => [...new Set(done.flatMap((r) => r[key]))].sort((a, b) => a - b);
  const issues = unique("issues");
  const pulls = unique("pullRequests");
  runner.output("issues", JSON.stringify(issues));
  runner.output("pull-requests", JSON.stringify(pulls));
  runner.output("count", issues.length + pulls.length);
  runner.output(
    "previous-tag",
    done
      .map((r) => r.previousTag)
      .filter(Boolean)
      .join(" "),
  );
  runner.output("releases", JSON.stringify(done));

  const verb = settings.dryRun ? "Dry run: would comment on" : "Commented on";
  const lines = ["### Comment on Released Issues", ""];
  for (const { tag, previousTag, issues: i, pullRequests: p } of done) {
    if (!previousTag) {
      lines.push(`\`${tag}\`: no comments.`, "");
      continue;
    }
    lines.push(`${verb} ${i.length} issue(s) and ${p.length} pull request(s) for \`${previousTag}\` → \`${tag}\`.`, "");
    lines.push(...[...i, ...p].map((number) => `- ${settings.repository}#${number}`), "");
  }
  runner.summary(lines.join("\n"));
}
