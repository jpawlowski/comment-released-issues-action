# AI Agent Instructions

A composite GitHub Action: `action.yml` wires inputs and outputs, `src/comment.sh` does the work,
`script/move-tags` moves the version tags after a release, `test/*.bats` tests both against the stand-in
`test/bin/gh`.

`mise install` brings the tools; `script/check` runs what CI runs.

- The action runs in other people's repositories with `issues: write`: never interpolate an input into a script, pass
  it through `env`, and send annotations through `annotate`, which escapes them.
- `src/comment.sh` must keep working with bash 3.2, which macOS runners have.
- Anything that changes who gets a comment gets a test case.
- A renamed or removed input or output, or a changed default of who gets a comment, is a breaking change.
- Pin actions to a commit SHA with the version in a comment.
- Commit subjects follow Conventional Commits. Work reaches `main` through a squash-merged pull request.
- Never push to `main`, never merge a pull request, never publish a release, never move a tag unless asked.
