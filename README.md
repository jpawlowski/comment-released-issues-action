# Comment on Released Issues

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
      - uses: jpawlowski/comment-released-issues-action@v0
        with:
          tag: ${{ needs.release-please.outputs.tag_name }}
```

A release published with the workflow's own `GITHUB_TOKEN` starts no other workflow, so `on: release` does not fire
for it. Where a person or a different token publishes the release, `on: release` with `types: [published]` works and
`tag` can be left out.

No checkout is needed. If your release is created as a draft, run the action after it is published.

## Which issues get a comment

- Closed by a merged pull request of this release: a closing keyword such as `Closes #12`, or a link made in the
  pull request's sidebar. A plain mention does not count.
- Closed as completed, in this repository.
- Not opened by a bot, an owner, a member or a collaborator. GitHub reports a private organization member as a
  contributor to the workflow token, so such a member still gets the comment.

The range starts at the newest published release before this one. A stable release skips pre-releases, so an issue
announced in a beta is announced again. The first release comments on nothing. Running the action twice posts
nothing twice.

## Inputs

| Input | Default | Meaning |
| --- | --- | --- |
| `tag` | tag of the `release` event | Published release to announce |
| `github-token` | `github.token` | Needs `issues: write`, `contents: read`, `pull-requests: read` |
| `comment` | see [action.yml](action.yml) | `{release_link}` and `{tag}` are replaced |
| `prerelease-comment` | see [action.yml](action.yml) | The same for a pre-release |
| `skip-author-associations` | `OWNER,MEMBER,COLLABORATOR` | Empty to comment on everyone's issues |
| `dry-run` | `false` | List the issues, post nothing |

The output `issues` holds the numbers of the issues commented on.

## License

[Apache-2.0](LICENSE)
