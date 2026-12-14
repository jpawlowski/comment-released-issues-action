# AI Agent Instructions

A JavaScript action without dependencies: `action.yml` declares inputs and outputs, `src/index.js` starts it,
`src/main.js` and `src/releases.js`
(the pure rules) decide who gets what, `src/forge.js` holds what differs between GitHub and Gitea or Forgejo, `script/move-tags.js` moves the version
tags after a release.

`mise install` brings the tools; `script/check` lints and runs the unit tests. `test/action.test.js` runs the action
against the in-memory `test/fake-github.js`; `test/integration/run.sh` runs the action against a real Gitea and Forgejo in Docker.

- No dependencies: the repository is what runs, with `issues: write`, in other people's workflows.
- Send text to the log through `src/runner.js`, which keeps it from starting a workflow command.
- Repeat a write request only after a rate limit; after anything else the comment may have been stored.
- Anything that changes who gets a comment gets a test case. A difference between the forges gets one in
  `test/integration/`, and is done when `test/integration/run.sh` passes (Docker; `script/check` does not run it).
- A renamed or removed input or output, or a changed default of who gets a comment, is a breaking change: put `!` in the
  pull request title.
- Pin actions to a commit SHA with the version in a comment.
- Commit subjects follow Conventional Commits. Work reaches `main` through a squash-merged pull request.
- Push to `main`, merge a pull request, publish a release or move a tag only when asked for that step.
