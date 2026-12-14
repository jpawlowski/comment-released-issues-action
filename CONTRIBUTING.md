# Contributing

Open an issue first for anything larger than a small fix.

- `mise install` brings the pinned tools.
- `script/check` runs what CI runs: shellcheck, shfmt, actionlint, zizmor, the secret scan and the tests.
- Branch from `main` and open a pull request. The title is a
  [Conventional Commit](https://www.conventionalcommits.org/) subject, because pull requests are squash-merged and
  releases are built from those subjects.
