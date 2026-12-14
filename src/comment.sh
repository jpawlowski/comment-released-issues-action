#!/usr/bin/env bash

# Comment on the issues that the pull requests of a release closed.
#
# Reads TAG, REPOSITORY, GH_TOKEN, COMMENT, PRERELEASE_COMMENT, SKIP_ASSOCIATIONS and DRY_RUN; their defaults
# are in action.yml. Everything comes from the API, so no checkout is needed.
#
# A release that cannot be found is an error. A single commit or issue that cannot be read or commented on is a
# warning: the release is already out.

set -euo pipefail

# One workflow command, such as ::warning. Line breaks and "%" are escaped, so that text from an API answer
# or an input cannot end the command and start another.
annotate() {
    local level="$1" message="$2"
    message=${message//'%'/%25}
    message=${message//$'\r'/%0D}
    message=${message//$'\n'/%0A}
    echo "::${level} title=Comment on Released Issues::${message}"
}

fail() {
    annotate error "$1"
    exit 1
}

# The outputs and the job summary; called on every successful end of the run.
report() {
    local base="$1" list="$2" count=0 number summary verb="Commented on"
    for number in ${list}; do
        count=$((count + 1))
    done
    if [[ -n "${GITHUB_OUTPUT:-}" ]]; then
        {
            echo "issues=[${list// /,}]"
            echo "count=${count}"
            echo "previous-tag=${base}"
        } >>"${GITHUB_OUTPUT}"
    fi
    [[ -n "${GITHUB_STEP_SUMMARY:-}" ]] || return 0
    [[ "${DRY_RUN}" == false ]] || verb="Dry run: would comment on"
    summary="### Comment on Released Issues"$'\n\n'
    if [[ -z "${base}" ]]; then
        summary+="No published release before \`${TAG}\`, so no comments."
    else
        summary+="${verb} ${count} issue(s) for \`${base}\` → \`${TAG}\` in ${REPOSITORY}."
        for number in ${list}; do
            summary+=$'\n'"- ${REPOSITORY}#${number}"
        done
    fi
    echo "${summary}" >>"${GITHUB_STEP_SUMMARY}"
}

[[ -n "${TAG:-}" ]] || fail "Set the tag input, or run this action on a release event"
: "${REPOSITORY:?}" "${COMMENT:?}" "${PRERELEASE_COMMENT:?}" "${SKIP_ASSOCIATIONS?}" "${DRY_RUN:?}"
export REPOSITORY SKIP_ASSOCIATIONS
DRY_RUN="$(tr '[:upper:]' '[:lower:]' <<<"${DRY_RUN}")"
# A comment cannot be taken back, so a value that is neither of the two stops the run.
[[ "${DRY_RUN}" == true || "${DRY_RUN}" == false ]] || fail "dry-run must be true or false, not ${DRY_RUN}"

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
  | select((.repository.nameWithOwner | ascii_downcase) == (env.REPOSITORY | ascii_downcase))
  | select(.state == "CLOSED" and (.stateReason == "COMPLETED" or .stateReason == null))
  | select(.author.__typename != "Bot")
  | select(.authorAssociation as $a | env.SKIP_ASSOCIATIONS | ascii_upcase | gsub("\\s"; "") | split(",") | index($a) | not)
  | .number'

releases="$(gh api --paginate "repos/${REPOSITORY}/releases?per_page=100" \
    --jq '.[] | select(.draft | not) | [.tag_name, .prerelease, .html_url] | @tsv')"

prerelease=""
url=""
while IFS=$'\t' read -r name flag page; do
    if [[ "${name}" == "${TAG}" ]]; then
        prerelease="${flag}"
        url="${page}"
    fi
done <<<"${releases}"
[[ -n "${prerelease}" ]] || fail "No published release with the tag ${TAG} in ${REPOSITORY}"

# The part of a tag before its version: releases of one component compare only with each other.
line() {
    # The version starts at the first number that stands on its own or behind a lone "v" or "r".
    sed -E 's/(^|[^[:alnum:]])[vr]?[0-9].*$/\1/' <<<"$1"
}

# The newest published release behind TAG. A stable release looks past pre-releases, so an issue announced in
# a pre-release is announced once more when the change reaches everyone. Where only pre-releases came before,
# the range starts at the oldest of them.
base=""
errors="$(mktemp)"
trap 'rm -f "${errors}"' EXIT
tag_line="$(line "${TAG}")"
while IFS=$'\t' read -r candidate flag _; do
    [[ "${candidate}" != "${TAG}" && "$(line "${candidate}")" == "${tag_line}" ]] || continue
    # Only "no common history" rules a release out. Any other failure would move the range further back.
    # Page 2 leaves out the changed files, which the first page always carries.
    if ! status="$(gh api "repos/${REPOSITORY}/compare/${candidate}...${TAG}?per_page=1&page=2" \
        --jq .status 2>"${errors}")"; then
        grep -q "HTTP 404" "${errors}" && continue
        fail "Could not compare ${candidate} with ${TAG}: $(cat "${errors}")"
    fi
    [[ "${status}" == ahead ]] || continue
    base="${candidate}"
    # A pre-release on the way to a stable one is kept only until something better turns up.
    if [[ "${prerelease}" == true || "${flag}" == false ]]; then
        break
    fi
done <<<"${releases}"

if [[ -z "${base}" ]]; then
    annotate notice "No published release before ${TAG}: nothing to compare with, no comments"
    report "" ""
    exit 0
fi

commits="$(gh api --paginate "repos/${REPOSITORY}/compare/${base}...${TAG}?per_page=100" \
    --jq '.commits[].sha')"
issues=""
echo "::group::Looking up the commits from ${base} to ${TAG}"
while read -r sha; do
    [[ -n "${sha}" ]] || continue
    if found="$(gh api graphql -f query="${QUERY}" -f owner="${REPOSITORY%/*}" \
        -f name="${REPOSITORY#*/}" -f oid="${sha}" --jq "${FILTER}")"; then
        issues+="${found}"$'\n'
    else
        annotate warning "Could not look up the issues of commit ${sha}"
    fi
done <<<"${commits}"
echo "::endgroup::"

link="[${TAG}](${url})"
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
    if ! posted="$(gh api --paginate "repos/${REPOSITORY}/issues/${issue}/comments?per_page=100" \
        --jq "${TRUSTED}")"; then
        annotate warning "Could not read the comments of #${issue}, so none was added"
    elif [[ "${posted}" == *"${marker}"* ]]; then
        echo "#${issue} already has the comment for ${TAG}"
    elif [[ "${DRY_RUN}" == true ]]; then
        echo "Dry run: would comment on #${issue}"
        commented+="${commented:+ }${issue}"
    elif gh api "repos/${REPOSITORY}/issues/${issue}/comments" \
        -f body="${text}"$'\n\n'"${marker}" --silent; then
        echo "Commented on #${issue}"
        commented+="${commented:+ }${issue}"
    else
        annotate warning "Could not comment on #${issue}"
    fi
done <<<"$(sort -nu <<<"${issues}")"

report "${base}" "${commented}"
