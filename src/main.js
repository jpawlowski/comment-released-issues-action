// Comment on the issues that the pull requests and commits of a release closed.
//
// A release that cannot be found, or a range that cannot be determined, is an error. A single commit or issue that
// cannot be read or written is a warning: the release is already out.

import { createForge, detectProvider } from "./forge.js";
import { createClient } from "./http.js";
import {
  closingReferences,
  directory,
  items,
  list,
  ownWords,
  parseTags,
  releaseLine,
  render,
  revertedCommits,
  revertedPulls,
  versionOf,
} from "./releases.js";
import { createRunner } from "./runner.js";

const BOTS = ["gitea-actions", "forgejo-actions"];
const TRUSTED = ["OWNER", "MEMBER", "COLLABORATOR"];

const isBot = (user) => user?.type === "Bot" || user?.login?.endsWith("[bot]") || BOTS.includes(user?.login);

/** The address of the web interface behind an API address: GitHub Enterprise Server, Gitea and Forgejo, or api.<host>. */
export function webAddress(apiUrl) {
  const url = apiUrl.replace(/\/+$/, "");
  const root = url.replace(/\/api\/v\d+$/, "");
  return root === url ? root.replace("//api.", "//") : root;
}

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
  const paths = items(runner.input("path"));
  // One list for several releases would hand each the changes of all of them.
  if (paths.length > 0 && releases.length > 1) throw new Error("path works with a single tag only");

  return {
    releases,
    paths,
    previousTag,
    tagPrefix: runner.input("tag-prefix"),
    repository: runner.input("repository") || env.GITHUB_REPOSITORY,
    token,
    provider,
    apiUrl,
    graphqlUrl: (!runner.input("api-url") && env.GITHUB_GRAPHQL_URL) || `${apiUrl.replace(/\/(v3\/?)?$/, "")}/graphql`,
    // Where the issues of an address in a commit message have to be, to be the ones commented on.
    webUrl: elsewhere ? webAddress(apiUrl) : env.GITHUB_SERVER_URL || "https://github.com",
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
    addLabels: items(runner.input("add-labels")),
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

/** The directories whose changes belong to this release; empty for the whole repository. */
function releasePaths(settings, runner, releases, tag, derived) {
  const given = settings.paths.length > 0 ? settings.paths : derived ? [derived] : [];
  const directories = given.map(directory);
  if (directories.length > 0) return directories.includes("") ? [] : directories;
  // Without it, a change to one package of a monorepo would be announced as part of another one.
  const line = releaseLine(tag);
  if (line && releases.some((r) => releaseLine(r.tag_name) !== line)) {
    throw new Error(
      `${tag} is one of several release lines of this repository: set path to the directory of its package, ` +
        `or to "." if the release contains the whole repository`,
    );
  }
  if (line && line !== "v") runner.info(`Counting the whole repository for ${tag}; in a monorepo, set path`);
  return [];
}

/** The closed issue numbers and the pull requests that belong to the range from one release to the next. */
async function changes({ forge, settings, commits, paths, problem }) {
  const reverted = revertedCommits(commits);
  const changesPaths = (files) =>
    files.some((file) => paths.some((path) => file === path || file.startsWith(`${path}/`)));
  // A pull request is judged by its own files: a commit of it that merged the main branch in carries the changes
  // of other packages.
  const belongs = async (what, files) => {
    if (paths.length === 0) return true;
    try {
      return changesPaths(await files());
    } catch (error) {
      problem(`Could not read the files of ${what}: ${error.message}`);
      return false;
    }
  };

  const pulls = [];
  const issues = new Set();
  const close = (text) => {
    for (const number of closingReferences(text, settings)) issues.add(number);
  };
  // What was taken back closes nothing, neither by itself nor through the pull request that brought it.
  const dead = new Set(reverted.keys());
  // A revert is always the newer pull request, so newest first settles it before what it takes back.
  const takenBack = new Set();
  const linked = [...(await forge.linked(commits, problem))].sort(([a], [b]) => b - a);
  for (const [number, pull] of linked) {
    const own = new Set(pull.shas);
    if (reverted.size > 0) {
      try {
        for (const sha of await forge.pullCommits(number)) own.add(sha);
      } catch (error) {
        problem(`Could not read the commits of #${number}: ${error.message}`);
      }
    }
    // A revert inside the same pull request is part of its work, not the end of it.
    if (takenBack.has(number) || [...own].some((sha) => reverted.has(sha) && !own.has(reverted.get(sha)))) {
      for (const sha of own) dead.add(sha);
      continue;
    }
    for (const target of revertedPulls(pull.description, settings)) takenBack.add(target);
    if (!(await belongs(`#${number}`, () => forge.pullFiles(number)))) continue;
    pulls.push(number);
    for (const issue of pull.issues) issues.add(issue);
    close(pull.body);
  }
  if (settings.commitKeywords) {
    for (const commit of commits) {
      if (dead.has(commit.sha) || (commit.merge && paths.length > 0)) continue;
      const message = ownWords(commit.message);
      if (closingReferences(message, settings).length === 0) continue;
      if (await belongs(`commit ${commit.sha}`, () => forge.files(commit.sha))) close(message);
    }
  }
  return { pulls, issues };
}

/** Why this issue or pull request gets no comment, or null if it gets one. */
async function skipReason(forge, settings, item, isPull) {
  const login = item.user?.login ?? "";
  if (Boolean(item.pull_request) !== isPull) return isPull ? "not a pull request" : "a pull request";
  if (item.state !== "closed") return "not closed";
  if (!isPull && item.state_reason && item.state_reason !== "completed") return `closed as ${item.state_reason}`;
  if (settings.skipBots && isBot(item.user)) return "opened by a bot";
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
  const paths = releasePaths(settings, runner, releases, tag, wanted.path);

  runner.group(`Looking up what changed from ${from} to ${tag}`);
  const commits = await forge.commits(from, tag);
  const { pulls, issues } = await changes({ forge, settings, commits, paths, problem });
  if (paths.length > 0 && pulls.length === 0 && issues.size === 0) {
    runner.info(`Nothing that closes an issue changes ${paths.join(", ")}`);
  }
  runner.info(`${commits.length} commit(s), ${pulls.length} pull request(s), ${issues.size} closed issue reference(s)`);

  const candidates = [...issues].map((number) => ({ number, isPull: false }));
  if (settings.includePulls) candidates.push(...pulls.map((number) => ({ number, isPull: true })));
  candidates.sort((a, b) => a.number - b.number);

  for (const { number, isPull } of candidates) {
    try {
      const item = await forge.issue(number);
      const reason = await skipReason(forge, settings, item, isPull);
      if (reason) runner.info(`#${number} gets no comment: ${reason}`);
      else {
        const labels = (item.labels ?? []).map((l) => l.name.toLowerCase());
        result.targets.push({ number, isPull, author: item.user?.login ?? "", labels });
      }
    } catch (error) {
      problem(`Could not read #${number}: ${error.message}`);
    }
  }
  runner.endGroup();
  return result;
}

/** Post the comment and labels of one target. Returns whether it counts as announced now. */
async function announce({ forge, settings, runner, problem, tag, release, previousTag, target }) {
  const { number, isPull, author } = target;
  // An empty comment switches all comments off and leaves the labels; the other two switch off only themselves.
  const template = !settings.comment
    ? ""
    : isPull
      ? settings.pullRequestComment
      : release.prerelease
        ? settings.prereleaseComment
        : settings.comment;
  const missing = settings.addLabels.filter((name) => !target.labels.includes(name.toLowerCase()));
  if (!template && missing.length === 0) return false;

  const marker = `<!-- comment-released-issues:${tag} -->`;
  const label = async () => {
    if (missing.length === 0 || settings.dryRun) return true;
    try {
      await forge.addLabels(number, missing);
      return true;
    } catch (error) {
      problem(`Could not label #${number}: ${error.message}`);
      return false;
    }
  };

  for (const comment of await forge.comments(number)) {
    if (!comment.body?.includes(marker)) continue;
    // Only a marker from a bot, a maintainer or the token's own user counts, so that nobody else can silence
    // the comment.
    const user = comment.user ?? {};
    const own = isBot(user) || (user.login && user.login === (await forge.self()));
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
      version: versionOf(tag),
      previous_tag: previousTag,
      repository: settings.repository,
      author,
      number,
    });
    await forge.comment(number, `${body}\n\n${marker}`);
  }
  if (!(await label()) && !template) return false;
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

    for (const { tag, previousTag, release, targets } of plans) {
      const announced = { tag, previousTag, issues: [], pullRequests: [] };
      done.push(announced);
      for (const target of targets) {
        try {
          const context = { forge, settings, runner, problem, tag, release, previousTag, target };
          if (await announce(context)) {
            announced[target.isPull ? "pullRequests" : "issues"].push(target.number);
          }
        } catch (error) {
          problem(`Could not comment on #${target.number}: ${error.message}`);
        }
      }
    }
    report(runner, settings, done);
    return problems > 0 && settings.failOnError ? 1 : 0;
  } catch (error) {
    runner.error(error.message);
    return 1;
  }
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
