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
  // Otherwise the version starts at the first number that stands on its own or behind a lone "v" or "r".
  return tag.replace(/(^|[^0-9A-Za-z])[vr]?[0-9].*$/, "$1");
}

const KEYWORD =
  /\b(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?)\b:?[ \t]+((?:https?:\/\/\S+\/issues\/|[\w.-]+\/[\w.-]+#|#)\d+)(?!\w)/gi;

// What a reader sees as code or does not see at all. An opening that is never closed hides the rest.
const HIDDEN = [
  /<!--[\s\S]*?(?:-->|$)/g,
  /^[ \t]*(`{3,}|~{3,})[\s\S]*?(?:^[ \t]*\1[`~]*[ \t]*$|(?![\s\S]))/gm,
  /^(?: {4}|\t).*$/gm,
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

/** The commits that stay after reverts: neither a revert nor what one of them took back closes anything. */
export function withoutReverted(commits) {
  const reverted = commits.flatMap((c) =>
    [...c.message.matchAll(/This reverts commit ([0-9a-f]{7,40})/g)].map((match) => match[1]),
  );
  return commits.filter((c) => !/^Revert\b/.test(c.message) && !reverted.some((sha) => c.sha.startsWith(sha)));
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
