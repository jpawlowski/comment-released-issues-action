# AI Agent Instructions

A composite GitHub Action: `action.yml` wires the inputs, `comment.sh` does the work, `test/run.sh` tests it against
the stand-in `test/bin/gh`.

`script/check` runs what CI runs; `mise install` brings the tools.

- The action runs in other people's repositories with `issues: write`: never interpolate an input into a script, pass
  it through `env`.
- Anything that changes who gets a comment gets a test case.
- A renamed or removed input, or a changed default of who gets a comment, is a breaking change.
- Pin actions to a commit SHA with the version in a comment.
- Commit subjects follow Conventional Commits. Work reaches `main` through a squash-merged pull request.
- Never push to `main`, never merge a pull request, never publish a release unless asked.
