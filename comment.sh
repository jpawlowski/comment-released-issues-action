#!/usr/bin/env bash

# Comment on the issues that the pull requests of a release closed.
#
# Reads TAG, GH_TOKEN, GITHUB_REPOSITORY, GITHUB_SERVER_URL, COMMENT, PRERELEASE_COMMENT, SKIP_ASSOCIATIONS
# and DRY_RUN. Everything comes from the API, so no checkout is needed.
#
# A release that cannot be found is an error. A single commit or issue that cannot be read or commented on is a
# warning: the release is already out.

set -euo pipefail

TAG="${TAG:?Set the tag input, or run this action on a release event}"
export GITHUB_REPOSITORY="${GITHUB_REPOSITORY:?}"
SKIP_ASSOCIATIONS="$(tr '[:lower:]' '[:upper:]' <<<"${SKIP_ASSOCIATIONS-OWNER,MEMBER,COLLABORATOR}")"
export SKIP_ASSOCIATIONS
COMMENT="${COMMENT:?}"
PRERELEASE_COMMENT="${PRERELEASE_COMMENT:?}"
DRY_RUN="$(tr '[:upper:]' '[:lower:]' <<<"${DRY_RUN:-false}")"
# A comment cannot be taken back, so a value that is neither of the two stops the run.
if [[ "${DRY_RUN}" != true && "${DRY_RUN}" != false ]]; then
    echo "::error::dry-run must be true or false, not ${DRY_RUN}"
    exit 1
fi

# shellcheck disable=SC2016  # GraphQL variables, not shell ones
QUERY='query($owner: String!, $name: String!, $oid: GitObjectID!) {
  repository(owner: $owner, name: $name) {
    object(oid: $oid) {
      ... on Commit {
        associatedPullRequests(first: 10) {
          nodes {
            merged
            closingIssuesReferences(first: 50) {
              nodes {
                number
                state
                stateReason
                authorAssociation
                author { __typename }
                repository { nameWithOwner }
              }
            }
          }
        }
      }
    }
  }
}'

# shellcheck disable=SC2016  # jq variables, not shell ones
FILTER='.data.repository.object.associatedPullRequests.nodes[]?
  | select(.merged) | .closingIssuesReferences.nodes[]
  | select(.repository.nameWithOwner == env.GITHUB_REPOSITORY)
  | select(.state == "CLOSED" and (.stateReason == "COMPLETED" or .stateReason == null))
  | select(.author.__typename != "Bot")
  | select(.authorAssociation as $a | env.SKIP_ASSOCIATIONS | split(",") | map(gsub("\\s"; "")) | index($a) | not)
  | .number'

releases="$(gh api --paginate "repos/${GITHUB_REPOSITORY}/releases?per_page=100" \
    --jq '.[] | select(.draft | not) | [.tag_name, .prerelease] | @tsv')"

prerelease=""
while IFS=$'\t' read -r name flag; do
    if [[ "${name}" == "${TAG}" ]]; then
        prerelease="${flag}"
    fi
done <<<"${releases}"
if [[ -z "${prerelease}" ]]; then
    echo "::error::No published release with the tag ${TAG}"
    exit 1
fi

# The part of a tag before its version: releases of one component compare only with each other.
line() {
    # A dotted version with whatever follows it, else a trailing number or date such as "v2" or "2026-12-14".
    sed -E -e 's/[0-9]+\.[0-9]+.*$//' -e t -e 's/[0-9]+([-.][0-9]+)*$//' <<<"$1"
}

# The newest published release behind TAG. A stable release looks past pre-releases, so an issue announced in
# a pre-release is announced once more when the change reaches everyone. Where only pre-releases came before,
# the range starts at the oldest of them.
base=""
oldest=""
errors="$(mktemp)"
trap 'rm -f "${errors}"' EXIT
while IFS=$'\t' read -r candidate flag; do
    [[ -n "${candidate}" && "${candidate}" != "${TAG}" ]] || continue
    [[ "$(line "${candidate}")" == "$(line "${TAG}")" ]] || continue
    # Only "no common history" rules a release out. Any other failure would move the range further back.
    if ! status="$(gh api "repos/${GITHUB_REPOSITORY}/compare/${candidate}...${TAG}?per_page=1" \
        --jq .status 2>"${errors}")"; then
        grep -q "HTTP 404" "${errors}" && continue
        echo "::error::Could not compare ${candidate} with ${TAG}: $(cat "${errors}")"
        exit 1
    fi
    [[ "${status}" == ahead ]] || continue
    if [[ "${prerelease}" == true || "${flag}" == false ]]; then
        base="${candidate}"
        break
    fi
    oldest="${candidate}"
done <<<"${releases}"
base="${base:-${oldest}}"

if [[ -z "${base}" ]]; then
    echo "::notice::No published release before ${TAG}: nothing to compare with, no comments"
    exit 0
fi

commits="$(gh api --paginate "repos/${GITHUB_REPOSITORY}/compare/${base}...${TAG}?per_page=100" \
    --jq '.commits[].sha')"
issues=""
while read -r sha; do
    [[ -n "${sha}" ]] || continue
    if found="$(gh api graphql -f query="${QUERY}" -f owner="${GITHUB_REPOSITORY%/*}" \
        -f name="${GITHUB_REPOSITORY#*/}" -f oid="${sha}" --jq "${FILTER}")"; then
        issues+="${found}"$'\n'
    else
        echo "::warning::Could not look up the issues of commit ${sha}"
    fi
done <<<"${commits}"

link="[${TAG}](${GITHUB_SERVER_URL:-https://github.com}/${GITHUB_REPOSITORY}/releases/tag/${TAG})"
if [[ "${prerelease}" == true ]]; then
    text="${PRERELEASE_COMMENT}"
else
    text="${COMMENT}"
fi
# Unquoted, because bash 3.2 (macOS runners) keeps quotes; bash 5.2 would otherwise expand "&".
shopt -u patsub_replacement 2>/dev/null || true
text=${text//'{release_link}'/$link}
text=${text//'{tag}'/$TAG}
marker="<!-- comment-released-issues:${TAG} -->"

# Only a marker from a bot or a maintainer counts, so that nobody else can silence the comment.
TRUSTED='.[] | select(.user.type == "Bot" or (.author_association | IN("OWNER", "MEMBER", "COLLABORATOR"))) | .body'

commented=""
while read -r issue; do
    [[ -n "${issue}" ]] || continue
    if ! posted="$(gh api --paginate "repos/${GITHUB_REPOSITORY}/issues/${issue}/comments?per_page=100" \
        --jq "${TRUSTED}")"; then
        echo "::warning::Could not read the comments of #${issue}, so none was added"
    elif [[ "${posted}" == *"${marker}"* ]]; then
        echo "#${issue} already has the comment for ${TAG}"
    elif [[ "${DRY_RUN}" == true ]]; then
        echo "Dry run: would comment on #${issue}"
        commented+="${commented:+ }${issue}"
    elif gh api "repos/${GITHUB_REPOSITORY}/issues/${issue}/comments" \
        -f body="${text}"$'\n\n'"${marker}" --silent; then
        echo "Commented on #${issue}"
        commented+="${commented:+ }${issue}"
    else
        echo "::warning::Could not comment on #${issue}"
    fi
done <<<"$(sort -nu <<<"${issues}")"

if [[ -n "${GITHUB_OUTPUT:-}" ]]; then
    echo "issues=${commented}" >>"${GITHUB_OUTPUT}"
fi
