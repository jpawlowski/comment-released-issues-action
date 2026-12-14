# Comment on Released Issues

[![CI](https://github.com/jpawlowski/comment-released-issues-action/actions/workflows/ci.yml/badge.svg)](https://github.com/jpawlowski/comment-released-issues-action/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/jpawlowski/comment-released-issues-action)](https://github.com/jpawlowski/comment-released-issues-action/releases)
[![License](https://img.shields.io/github/license/jpawlowski/comment-released-issues-action)](LICENSE)

Tell the people who reported an issue that the release with the change is out. An issue is closed when its pull
request is merged, usually well before anyone can install the change; this action comments once the release is
published.

- Works with any release tool: it only needs the tag.
- GitHub, Gitea and Forgejo.
- Sensible without configuration, adjustable where it matters.
- No dependencies.

## Usage

```yaml
permissions:
  contents: read
  issues: write
  pull-requests: read

steps:
  - uses: jpawlowski/comment-released-issues-action@v0.1.0 # x-release-please-version
    with:
      tag: v1.2.3
```

No checkout is needed. Run it **after** the release is published; a draft is not found. Try it first with
`dry-run: "true"`, which lists the issues in the job summary and posts nothing.

### With your release tool

A release published with the workflow's own `GITHUB_TOKEN` starts no other workflow. So run the action as a job
behind the one that releases, and hand it the tag:

```yaml
comment:
  needs: release
  if: needs.release.outputs.released == 'true' # whatever your release job reports
  runs-on: ubuntu-latest
  continue-on-error: true
  permissions:
    contents: read
    issues: write
    pull-requests: read
  steps:
    - uses: jpawlowski/comment-released-issues-action@v0.1.0 # x-release-please-version
      with:
        tag: ${{ needs.release.outputs.tag }}
```

| Release tool                                                            | `tag`                                                                                                                       |
| ----------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| [release-please](https://github.com/googleapis/release-please-action)   | `${{ steps.release.outputs.tag_name }}`                                                                                     |
| release-please, several packages                                        | `${{ toJSON(steps.release.outputs) }}`; the package directories come with it                                                |
| [semantic-release](https://github.com/cycjimmy/semantic-release-action) | `${{ steps.semantic.outputs.new_release_git_tag }}`; semantic-release comments by itself unless its `successComment` is off |
| [changesets](https://github.com/changesets/action), one package         | `${{ steps.changesets.outputs.publishedPackages }}`                                                                         |
| A tag pushed by hand, GoReleaser                                        | leave it out: the pushed tag is used                                                                                        |
| `on: release` with `types: [published]`                                 | leave it out: the event's release is used                                                                                   |

The release tool has to publish a release on the server, not only a tag.

### Monorepos

A release of one package contains only the commits that change it, so give its directory as `path`. With
changesets or tags pushed by hand, run one job per package, for example as a matrix:

```yaml
with:
  tag: ${{ matrix.tag }} # ui@1.4.0
  path: ${{ matrix.path }} # packages/ui
```

A tag such as `ui@1.4.0` or `ui-v1.4.0` beside other release lines needs `path`; `.` says that the release holds
the whole repository. Set it from the first release on: until a second package has been released, nothing shows
that the repository is a monorepo. A pull request counts if its own files are in `path`.

### Gitea and Forgejo

Name the action by its full URL, as `uses: https://github.com/jpawlowski/comment-released-issues-action@v0.1.0`. <!-- x-release-please-version -->
The server type is detected from the API address; `provider` overrides it. The runner has to know
`using: node24`, which current Forgejo and Gitea runners do. The tests call both servers' APIs; they do not
run a workflow on their runners.

Two differences from GitHub:

- These servers list no linked issues, so closing keywords in pull request descriptions and commit messages are
  read.
- They report no author association. It is derived from the permission on the repository; without admin rights for
  the token, a maintainer who is only a member of an organisation team may not be recognised.

## Which issues get a comment

- Closed by the release: linked to one of its merged pull requests, or named with a closing keyword such as
  `Closes #12` in a commit message (`commit-keywords`) or, on Gitea and Forgejo, a pull request description. A
  plain mention does not count, and neither does a reverted commit or pull request. In a fork that merges its upstream, set
  `commit-keywords: false`, or upstream's `fixes #N` counts for the fork's own issue N.
- Closed as completed, in the same repository.
- Not opened by a bot, an owner, a member or a collaborator. GitHub reports a private organization member as a
  contributor to the workflow token, so such a member still gets the comment unless named in `skip-authors`.

The range starts at the newest published release before this one. A stable release skips pre-releases, so an issue
announced in a beta is announced again; where only pre-releases came before it, the range starts at the oldest of
them. Only tags with the same text before the version are compared, so `cli-v2.0.0` and `lib-v1.3.0` keep
separate ranges; `tag-prefix` and `previous-tag` override that. The first release comments on nothing. Running the
action twice posts nothing twice.

## Your own words

```yaml
with:
  comment: |
    Hi @{author}, this is fixed in {release_link}. 🎉

    Please update and tell us if the problem is still there.
  add-labels: released
```

Placeholders: `{release_link}`, `{release_url}`, `{release_name}`, `{tag}`, `{version}`, `{previous_tag}`,
`{repository}`, `{author}`, `{number}`. An empty `comment` adds the labels only; an empty `prerelease-comment` or
`pull-request-comment` switches off that one.

## Inputs

All are optional.

| Input                      | Default                      | Meaning                                                |
| -------------------------- | ---------------------------- | ------------------------------------------------------ |
| `tag`                      | release or tag of the event  | One or several tags                                    |
| `path`                     | whole repository             | Directory of the released package in a monorepo        |
| `previous-tag`             | previous published release   | Where the range starts                                 |
| `tag-prefix`               | guessed from the tag         | Compare only with tags that start with this            |
| `comment-on-prereleases`   | `true`                       | Whether a pre-release announces anything               |
| `comment`                  | see [action.yml](action.yml) | Comment on an issue                                    |
| `prerelease-comment`       | see [action.yml](action.yml) | The same for a pre-release                             |
| `pull-request-comment`     | see [action.yml](action.yml) | Comment on a pull request                              |
| `add-labels`               | none                         | Labels to add                                          |
| `include-pull-requests`    | `false`                      | Also announce on the merged pull requests              |
| `commit-keywords`          | `true`                       | Count closing keywords in commit messages              |
| `skip-author-associations` | `OWNER,MEMBER,COLLABORATOR`  | Empty comments on everyone                             |
| `skip-authors`             | none                         | Logins that get no comment                             |
| `skip-bots`                | `true`                       | Skip what bots opened                                  |
| `skip-labels`              | none                         | Skip what carries one of these labels                  |
| `dry-run`                  | `false`                      | Post nothing                                           |
| `max-comments`             | `100`                        | Above this, post nothing at all                        |
| `fail-on-error`            | `false`                      | Fail the step on a single failed lookup or comment     |
| `repository`               | current repository           | Repository of the release                              |
| `github-token`             | the workflow's token         | Token for that repository; required for another server |
| `provider`                 | `auto`                       | `github`, `gitea` or `forgejo`                         |
| `api-url`                  | the runner's                 | API of another server                                  |

## Outputs

| Output          | Example                | Meaning                                            |
| --------------- | ---------------------- | -------------------------------------------------- |
| `issues`        | `[12,34]`              | Issues announced, or listed in a dry run           |
| `pull-requests` | `[15]`                 | Pull requests announced                            |
| `count`         | `3`                    | How many of both                                   |
| `previous-tag`  | `v1.3.0`               | Where the range started; empty when there was none |
| `releases`      | `[{"tag":"v1.4.0",…}]` | The same, per tag                                  |

## Permissions

`issues: write`, `contents: read`, `pull-requests: read`; `pull-requests: write` to comment on or label pull
requests. The action talks to the API of your server and to nothing else: it follows no redirect, and it sends the
workflow's token only to the server that issued it.

## Versions

| Reference                | Gets                           | Moves                                   |
| ------------------------ | ------------------------------ | --------------------------------------- |
| `@<commit SHA> # vX.Y.Z` | exactly that code; recommended | never                                   |
| `@vX.Y.Z`                | that release                   | never                                   |
| `@vX.Y`                  | its patch releases             | with each patch                         |
| `@vX`                    | every compatible release       | with each release; exists from 1.0.0 on |

Before 1.0.0 a new minor version may break, so there is no `@v0`. Renovate and Dependabot both update a SHA pin
that carries the version in a comment.

## License

[Apache-2.0](LICENSE)
