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

// What a reader sees as code or does not see at all. An opening that is never closed hides the rest.
const HIDDEN = [
  /<!--[\s\S]*?(?:-->|$)/g,
  // A backtick fence has no backtick behind it on its line; that would be inline code.
  /^[ \t]*(?:(`{3,})(?=[^`\n]*$)|(~{3,}))[\s\S]*?(?:^[ \t]*\1\2[`~]*[ \t]*$|(?![\s\S]))/gm,
  // An indented block follows a blank line; an indented list item is part of its list.
  /(?<=^|\n[ \t]*\n)(?:(?: {4}|\t)(?![ \t]*(?:[-*+]|\d+\.) ).*(?:\n|$))+/g,
  /`[^`\n]*`/g,
];

/** The issues of this repository that a commit message or pull request description closes by keyword. */
export function closingReferences(text, { repository, webUrl }) {
  const visible = HIDDEN.reduce((rest, pattern) => rest.replace(pattern, ""), String(text ?? ""));
  const own = repository.toLowerCase();
  const url = `${webUrl}/${own}/issues/`.toLowerCase();
  const numbers = [];
  for (const [, reference] of visible.matchAll(KEYWORD)) {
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
 * The ids of the commits that a later commit of the list took back; the list is oldest first. A revert that is
 * itself reverted takes back nothing.
 */
export function revertedCommits(commits) {
  const named = [];
  const reverted = new Set();
  for (const { sha, message } of [...commits].reverse()) {
    if (named.some((prefix) => sha.startsWith(prefix))) reverted.add(sha);
    else named.push(...[...message.matchAll(/This reverts commit ([0-9a-f]{7,40})/g)].map((match) => match[1]));
  }
  return reverted;
}

/** A commit message as far as it speaks for itself: the subject of a revert only quotes what it takes back. */
export function ownWords(message) {
  return message.replace(/^Revert ".*/, "");
}

/** Directories as the input writes them, "" for the whole repository. */
export function directory(path) {
  return path.replace(/^(?:\.\/|\/)+|\/+$/g, "").replace(/^\.$/, "");
}

export function render(template, values) {
  return template.replace(/\{(\w+)\}/g, (placeholder, name) => (name in values ? values[name] : placeholder));
}

/** A list input: separated by commas or line breaks, lower-cased for comparison. */
export function list(text) {
  return text
    .split(/[,\n]+/)
    .map((entry) => entry.trim().toLowerCase())
    .filter(Boolean);
}
