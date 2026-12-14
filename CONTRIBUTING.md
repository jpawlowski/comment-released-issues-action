# Contributing

Open an issue first for anything larger than a small fix.

- `mise install` brings the pinned tools.
- `script/check` runs what CI runs; `script/check test` runs the tests alone.
- `test/integration/run.sh` tests against a real Gitea and Forgejo and needs Docker.
- Branch from `main` and open a pull request. The title is a
  [Conventional Commit](https://www.conventionalcommits.org/) subject, because pull requests are squash-merged and
  releases are built from those subjects.

## Releases

Every push to `main` updates a release pull request. Merging it publishes `vX.Y.Z` with its notes, moves `vX.Y` and
`vX`, and comments on the resolved issues. A breaking change carries `!` in its title.
