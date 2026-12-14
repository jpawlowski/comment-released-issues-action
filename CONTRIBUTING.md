# Contributing

Open an issue first for anything larger than a small fix.

- `mise install` brings the pinned tools. With [prek](https://github.com/j178/prek) installed separately, `prek install`
  sets up the git hooks, which scan for secrets on commit and run `script/check` before a push.
- `script/check` lints and runs the unit tests; `script/check test` runs the tests alone.
- `test/integration/run.sh` tests against a real Gitea and Forgejo and needs Docker.
- Branch from `main` and open a pull request. The title is a
  [Conventional Commit](https://www.conventionalcommits.org/) subject, because pull requests are squash-merged and
  releases are built from those subjects.

## Releases

Pushes to `main` with releasable commits open or update a release pull request. Merging it publishes `vX.Y.Z` with its
notes, moves `vX.Y` and, from 1.0.0 on, `vX`, and comments on the resolved issues. A breaking change carries `!` in its title.
