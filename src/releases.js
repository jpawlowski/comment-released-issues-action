// Pure rules: which tags to announce, which releases belong together, which issues a text closes, and the comment.

/**
 * The releases named by the input: a list of tags separated by spaces, commas or line breaks, a JSON array of tags
 * or of changesets' published packages, or the JSON outputs of release-please-action. Each comes with the names its
 * tag may have and, where the input says, the directory of its package.
 */
export function parseTags(input) {
  const text = input.trim();
  let entries;
  if (text.startsWith("[") || text.startsWith("{")) {
    const value = JSON.parse(text);
    if (Array.isArray(value)) {
      entries = value.map((entry) => {
        if (typeof entry === "string") return { tags: [entry] };
        // changesets tags the only package of a repository "v1.0.0", and one of several "name@1.0.0".
        const only = value.length === 1 ? [`v${entry.version}`] : [];
        return { tags: [`${entry.name}@${entry.version}`, ...only] };
      });
    } else {
      // release-please prefixes the outputs of a package with its directory, except for the root package.
      entries = Object.entries(value)
        .filter(([key]) => key === "tag_name" || key.endsWith("--tag_name"))
        .map(([key, tag]) => ({ tags: [tag], path: key === "tag_name" ? "." : key.slice(0, -"--tag_name".length) }));
    }
  } else {
    entries = text
      .split(/[\s,]+/)
      .filter(Boolean)
      .map((tag) => ({ tags: [tag] }));
  }
  return [...new Map(entries.map((entry) => [entry.tags[0], entry])).values()];
}

/** The part of a tag before its version, so that releases of one component compare only with each other. */
export function releaseLine(tag) {
  const scoped = tag.lastIndexOf("@");
  if (scoped > 0) return tag.slice(0, scoped + 1);
  // A full version wins over a digit in the name, as in "v8-engine-v1.0.0".
  const full = tag.match(/(?<![0-9A-Za-z])v?\d+\.\d+\.\d+/);
  if (full) return tag.slice(0, full.index);
  const short = tag.match(/^(.*[-_/])v\d+(\.\d+)*$/);
  if (short) return short[1];
  // Otherwise the version starts at the first number that stands on its own or behind a lone "v" or "r".
  return tag.replace(/(^|[^0-9A-Za-z])[vr]?[0-9].*$/, "$1");
}

const KEYWORD =
  /\b(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?)\b:?[ \t]+((?:https?:\/\/\S+\/issues\/|[\w.-]+\/[\w.-]+#|#)\d+)(?!\w)/gi;

// What a reader sees as code or does not see at all. Whatever opens first wins, so a quoted "<!--" inside code is
// code. A fence that is never closed hides the rest, as does an unclosed comment that starts a line.
const HIDDEN = new RegExp(
  [
    /^ {0,3}<!--[\s\S]*?(?:-->|(?![\s\S]))/,
    // Bounded, so that many openings without a closing cannot make the scan quadratic.
    /<!--[\s\S]{0,20000}?-->/,
    // A backtick fence has no backtick behind it on its line; that would be inline code.
    /^[ \t]*(?:(`{3,})(?=[^`\n]*$)|(~{3,}))[\s\S]*?(?:^[ \t]*\1\2[`~]*[ \t]*$|(?![\s\S]))/,
    // A code span ends at the next run of as many backticks, within its paragraph: a blank line, a fence, a heading,
    // a list item or a quote ends the paragraph, and an odd number of backslashes before the first backtick keeps it plain.
    /(?<![`])(?<!(?<!\\)(?:\\\\)*\\)(`+)(?!`)(?:(?!\n[ \t]*(?:\n|`{3,}|~{3,}|#{1,6}\s|[-*+]\s+\S|1[.)]\s+\S|>))[\s\S])*?(?<!`)\3(?!`)/,
  ]
    .map((pattern) => pattern.source)
    .join("|"),
  "gm",
);

/** The text without its indented code blocks: indented lines after a blank one, outside of a list. */
function withoutIndentedCode(text) {
  let inList = false;
  let blank = true;
  let code = false;
  return text
    .split("\n")
    .filter((line) => {
      if (line.trim() === "") {
        blank = true;
        return true;
      }
      const indented = /^(?: {4}|\t)/.test(line);
      code = indented && !inList && (blank || code);
      if (!indented) inList = /^ {0,3}(?:[-*+]|\d+[.)]) /.test(line);
      blank = false;
      return !code;
    })
    .join("\n");
}

/** The text as far as a reader sees it outside of code. */
function visible(text) {
  return withoutIndentedCode(
    String(text ?? "")
      .replaceAll("\r\n", "\n")
      .replace(HIDDEN, ""),
  );
}

/** The pull requests of this repository that a description takes back, as GitHub's Revert button words it. */
export function revertedPulls(text, { repository }) {
  return [...visible(text).matchAll(/^[ \t>*-]{0,6}reverts (?:([\w.-]+\/[\w.-]+))?#(\d+)/gim)]
    .filter(([, name]) => !name || name.toLowerCase() === repository.toLowerCase())
    .map(([, , number]) => Number(number));
}

/** The issues of this repository that a commit message or pull request description closes by keyword. */
export function closingReferences(text, { repository, webUrl }) {
  const own = repository.toLowerCase();
  const url = `${webUrl}/${own}/issues/`.toLowerCase();
  const numbers = [];
  for (const [, reference] of visible(text).matchAll(KEYWORD)) {
    const [, name, number] = reference.match(/^([\w.-]+\/[\w.-]+)?#(\d+)$/) ?? [];
    if (number) {
      if (!name || name.toLowerCase() === own) numbers.push(Number(number));
    } else if (reference.toLowerCase().startsWith(url)) {
      const rest = reference.slice(url.length);
      if (/^\d+$/.test(rest)) numbers.push(Number(rest));
    }
  }
  return numbers;
}

/**
 * The commits of the list that another one took back, each with the id of that revert. A revert that is itself
 * reverted takes back nothing. The order of the list does not matter: GitHub sends oldest first, Gitea newest.
 */
export function revertedCommits(commits) {
  const reverts = commits.map((commit) => ({
    sha: commit.sha,
    names: [...commit.message.matchAll(/This reverts commit ([0-9a-f]{7,40})/g)].map((match) => match[1]),
  }));
  const found = new Map();
  const revertOf = (sha) => {
    if (!found.has(sha)) {
      found.set(sha, undefined);
      const by = reverts.find((r) => r.names.some((name) => sha.startsWith(name)) && !revertOf(r.sha));
      found.set(sha, by?.sha);
    }
    return found.get(sha);
  };
  return new Map(commits.filter(({ sha }) => revertOf(sha)).map(({ sha }) => [sha, revertOf(sha)]));
}

/** A commit message as far as it speaks for itself: the subject of a revert only quotes what it takes back. */
export function ownWords(message) {
  return message.replace(/^(?:Revert "|revert(?:\([^)\n]*\))?!?:).*/, "");
}

/** Directories as the input writes them, "" for the whole repository. */
export function directory(path) {
  return path.replace(/^(?:\.\/|\/)+|\/+$/g, "").replace(/^\.$/, "");
}

export function render(template, values) {
  return template.replace(/\{(\w+)\}/g, (placeholder, name) => (name in values ? values[name] : placeholder));
}

/** A list input: separated by commas or line breaks. */
export function items(text) {
  return text
    .split(/[,\n]+/)
    .map((entry) => entry.trim())
    .filter(Boolean);
}

/** A list input, lower-cased for comparison. */
export const list = (text) => items(text.toLowerCase());

/** The version in a tag, without the name of its release line and a leading "v" or "r". */
export const versionOf = (tag) => tag.slice(releaseLine(tag).length).replace(/^[vr]/, "");
