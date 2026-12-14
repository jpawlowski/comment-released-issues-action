# Comment on Released Issues

[![CI](https://github.com/jpawlowski/comment-released-issues-action/actions/workflows/ci.yml/badge.svg)](https://github.com/jpawlowski/comment-released-issues-action/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/jpawlowski/comment-released-issues-action)](https://github.com/jpawlowski/comment-released-issues-action/releases)
[![License](https://img.shields.io/github/license/jpawlowski/comment-released-issues-action)](LICENSE)

A GitHub Action that tells the people who reported an issue that the release with the change is out.

GitHub closes an issue when its pull request is merged, which is usually well before anyone can install the change.
This action posts one comment on each such issue after the release is published.

## Usage

With [release-please](https://github.com/googleapis/release-please-action), run it as a job behind the release:

```yaml
jobs:
  release-please:
    runs-on: ubuntu-latest
    outputs:
      release_created: ${{ steps.release.outputs.release_created }}
      tag_name: ${{ steps.release.outputs.tag_name }}
    # ...

  comment:
    needs: release-please
    if: needs.release-please.outputs.release_created == 'true'
    runs-on: ubuntu-latest
    continue-on-error: true
    permissions:
      contents: read
      issues: write
      pull-requests: read
    steps:
      - uses: jpawlowski/comment-released-issues-action@v0.1.0 # x-release-please-version
        with:
          tag: ${{ needs.release-please.outputs.tag_name }}
```

A release published with the workflow's own `GITHUB_TOKEN` starts no other workflow, so `on: release` does not fire
for it. Where a person or a different token publishes the release, this is enough:

```yaml
on:
  release:
    types: [published]
```

`tag` can then be left out. No checkout is needed in either case. If your release is created as a draft, run the
action after it is published.

## Which issues get a comment

- Linked to a merged pull request of this release: a closing keyword such as `Closes #12` in the pull request's
  description, or a link made in its sidebar. A keyword only in a commit message closes the issue but links no
  pull request, so it gets no comment. Neither does a plain mention.
- Closed as completed, in the same repository.
- Not opened by a bot, an owner, a member or a collaborator. GitHub reports a private organization member as a
  contributor to the workflow token, so such a member still gets the comment.

The range starts at the newest published release before this one. A stable release skips pre-releases, so an issue
announced in a beta is announced again; where only pre-releases came before it, the range starts at the oldest of
them. Only tags with the same text before the version are compared, so `cli-v2.0.0` and `lib-v1.3.0` keep
separate ranges. The first release comments on nothing. Running the action twice posts nothing twice.

Try it first with `dry-run: "true"`: it lists the issues in the job summary and posts nothing.

## Inputs

| Input | Default | Meaning |
| --- | --- | --- |
| `tag` | tag of the `release` event | Published release to announce |
| `repository` | `github.repository` | Repository of the release and its issues |
| `github-token` | `github.token` | Token for that repository |
| `comment` | see [action.yml](action.yml) | `{release_link}` and `{tag}` are replaced |
| `prerelease-comment` | see [action.yml](action.yml) | The same for a pre-release |
| `skip-author-associations` | `OWNER,MEMBER,COLLABORATOR` | Empty to comment on everyone's issues |
| `dry-run` | `false` | `true` lists the issues and posts nothing |

## Outputs

| Output | Example | Meaning |
| --- | --- | --- |
| `issues` | `[12,34]` | Issues commented on, or listed in a dry run |
| `count` | `2` | How many that are |
| `previous-tag` | `v1.3.0` | Where the range started; empty when there was none |

## Permissions

`issues: write`, `contents: read`, `pull-requests: read`. The action sends requests to the GitHub API of the
repository it works on and nowhere else. It is tested on github.com only.

## Versions

| Reference | Gets | Moves |
| --- | --- | --- |
| `@<commit SHA> # vX.Y.Z` | exactly that code; recommended | never |
| `@vX.Y.Z` | that release | never |
| `@vX.Y` | its patch releases | with each patch |
| `@vX` | every compatible release | with each release; exists from 1.0.0 on |

Before 1.0.0 a new minor version may break, so there is no `@v0`. Renovate and Dependabot both update a SHA pin
that carries the version in a comment.

## License

[Apache-2.0](LICENSE)
