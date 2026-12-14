// Comment on the issues that the pull requests and commits of a release closed.
//
// A release that cannot be found, or a range that cannot be determined, is an error. A single commit or issue that
// cannot be read or written is a warning: the release is already out.

import { pathToFileURL } from "node:url";
import { createForge, detectProvider } from "./forge.js";
import { createClient } from "./http.js";
import { closingReferences, list, parseTags, releaseLine, render } from "./releases.js";
import { createRunner } from "./runner.js";

const BOTS = ["gitea-actions", "forgejo-actions"];
const TRUSTED = ["OWNER", "MEMBER", "COLLABORATOR"];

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

  const tags = parseTags(runner.input("tag") || (env.GITHUB_REF_TYPE === "tag" ? env.GITHUB_REF_NAME : ""));
  const previousTag = runner.input("previous-tag");
  if (previousTag && tags.length > 1) throw new Error("previous-tag works with a single tag only");

  return {
    tags,
    previousTag,
    tagPrefix: runner.input("tag-prefix"),
    repository: runner.input("repository") || env.GITHUB_REPOSITORY,
    token: runner.input("github-token"),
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
async function plan({ forge, settings, runner, releases, tag, problem }) {
  const release = releases.find((r) => r.tag_name === tag);
  if (!release) throw new Error(`No published release with the tag ${tag} in ${settings.repository}`);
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

  runner.group(`Looking up what changed from ${from} to ${tag}`);
  const commits = await forge.commits(from, tag);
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
async function announce({ forge, settings, runner, tag, release, previousTag, target }) {
  const { number, isPull, author } = target;
  const template = isPull
    ? settings.pullRequestComment
    : release.prerelease
      ? settings.prereleaseComment
      : settings.comment;
  const marker = `<!-- comment-released-issues:${tag} -->`;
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

  for (const comment of await forge.comments(number)) {
    if (!comment.body?.includes(marker)) continue;
    // Only a marker from a bot or a maintainer counts, so that nobody else can silence the comment.
    const user = comment.user ?? {};
    const bot = user.type === "Bot" || BOTS.includes(user.login);
    if (bot || TRUSTED.includes(await forge.association({ ...comment, user }))) {
      runner.info(`#${number} already has the comment for ${tag}`);
      return false;
    }
  }
  if (settings.dryRun) {
    runner.info(`Dry run: would comment on #${number}`);
    return true;
  }
  // An empty template switches the comment off and leaves the labels.
  if (template) await forge.comment(number, `${body}\n\n${marker}`);
  if (settings.addLabels.length > 0) await forge.addLabels(number, settings.addLabels);
  runner.info(`${template ? "Commented on" : "Labelled"} #${number}`);
  return true;
}

export async function run(env, { fetch, sleep, write } = {}) {
  const runner = createRunner(env, write);
  const done = [];
  let problems = 0;
  const problem = (message) => {
    problems++;
    runner.warning(message);
  };

  try {
    const settings = readSettings(runner);
    if (settings.tags.length === 0) {
      throw new Error("Set the tag input, or run this action on a release or tag event");
    }
    if (!settings.repository || !settings.token) throw new Error("repository and github-token must not be empty");

    const client = createClient({ token: settings.token, fetch, sleep });
    const forge = createForge({ ...settings, client });
    const releases = (await forge.releases()).filter((r) => !r.draft);

    // Everything is planned before anything is posted, so that the limit can stop a wrong range in time.
    const plans = [];
    for (const tag of settings.tags) {
      plans.push(await plan({ forge, settings, runner, releases, tag, problem }));
    }
    const total = plans.reduce((sum, p) => sum + p.targets.length, 0);
    if (total > settings.limit) {
      throw new Error(`${total} comments exceed max-comments (${settings.limit}); nothing was posted`);
    }

    for (const { tag, previousTag, release, targets } of plans) {
      const announced = { tag, previousTag, issues: [], pullRequests: [] };
      done.push(announced);
      for (const target of targets) {
        try {
          if (await announce({ forge, settings, runner, tag, release, previousTag, target })) {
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

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  process.exitCode = await run(process.env);
}
