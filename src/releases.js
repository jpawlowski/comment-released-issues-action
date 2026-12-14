// Pure rules: which tags to announce, which releases belong together, which issues a text closes, and the comment.

/**
 * The tags named by the input: a list separated by spaces, commas or line breaks, a JSON array of tags or of
 * changesets' published packages, or the JSON outputs of release-please-action.
 */
export function parseTags(input) {
  const text = input.trim();
  if (text.startsWith("[") || text.startsWith("{")) {
    const value = JSON.parse(text);
    const found = Array.isArray(value)
      ? value.map((entry) => (typeof entry === "string" ? entry : `${entry.name}@${entry.version}`))
      : Object.entries(value)
          .filter(([key]) => key === "tag_name" || key.endsWith("--tag_name"))
          .map(([, tag]) => tag);
    return [...new Set(found)];
  }
  return [...new Set(text.split(/[\s,]+/).filter(Boolean))];
}

/** The part of a tag before its version, so that releases of one component compare only with each other. */
export function releaseLine(tag) {
  // The version starts at the first number that stands on its own or behind a lone "v" or "r".
  return tag.replace(/(^|[^0-9A-Za-z])[vr]?[0-9].*$/, "$1");
}

const KEYWORD =
  /\b(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?)\b:?[ \t]+((?:https?:\/\/\S+\/issues\/|[\w.-]+\/[\w.-]+#|#)\d+)/gi;

/** The issues of this repository that a commit message or pull request description closes by keyword. */
export function closingReferences(text, { repository, webUrl }) {
  // A template's commented-out "Closes #", or an example in a code block, closes nothing.
  const visible = String(text ?? "")
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/```[\s\S]*?```/g, "")
    .replace(/`[^`\n]*`/g, "");
  const own = repository.toLowerCase();
  const numbers = [];
  for (const [, reference] of visible.matchAll(KEYWORD)) {
    const url = `${webUrl}/${own}/issues/`.toLowerCase();
    const [, name, number] = reference.match(/^([\w.-]+\/[\w.-]+)?#(\d+)$/) ?? [];
    if (number) {
      if (!name || name.toLowerCase() === own) numbers.push(Number(number));
    } else if (reference.toLowerCase().startsWith(url)) {
      numbers.push(Number(reference.slice(url.length).match(/^\d+/)[0]));
    }
  }
  return numbers;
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
