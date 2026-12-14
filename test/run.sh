#!/usr/bin/env bash

# Tests for comment.sh against a stand-in for gh that answers from files.

set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
failures=0

check() {
    local label="$1" expected="$2" actual="$3"
    if [[ "${expected}" == "${actual}" ]]; then
        echo "ok   ${label}"
    else
        echo "FAIL ${label}: expected '${expected}', got '${actual}'"
        failures=$((failures + 1))
    fi
}

# An issue as closingIssuesReferences reports it: closed, opened by a user. $2 overrides fields.
issue() {
    jq -cn --argjson number "$1" --argjson changes "${2:-{\}}" '{number: $number, state: "CLOSED",
        stateReason: "COMPLETED", authorAssociation: "NONE", author: {__typename: "User"},
        repository: {nameWithOwner: "owner/repo"}} + $changes'
}

# The answer for one commit: a merged pull request that closed the given issues.
commit() {
    local sha="$1"
    shift
    printf '%s\n' "$@" | jq -s '{data: {repository: {object: {associatedPullRequests:
        {nodes: [{merged: true, closingIssuesReferences: {nodes: .}}]}}}}}' >"${FAKE_GH}/commit-${sha}.json"
}

# The releases, newest first, as tag[:pre] words.
releases() {
    jq -n '[$ARGS.positional[] | rtrimstr(":pre") as $tag | {tag_name: $tag, prerelease: endswith(":pre"),
        draft: false, html_url: "https://github.com/owner/repo/releases/tag/\($tag)"}]' \
        --args "$@" >"${FAKE_GH}/releases.json"
}

# The commits between two tags.
range() {
    local base="$1" head="$2"
    shift 2
    printf '%s\n' "$@" | jq -R . | jq -s '{status: "ahead", commits: map({sha: .})}' \
        >"${FAKE_GH}/compare-${base}...${head}.json"
}

run() {
    TAG="$1" GITHUB_REPOSITORY=owner/repo GITHUB_OUTPUT="${FAKE_GH}/output" \
        COMMENT="Out: {release_link}" PRERELEASE_COMMENT="Beta {tag}" DRY_RUN="${DRY_RUN:-false}" \
        SKIP_ASSOCIATIONS="${SKIP_ASSOCIATIONS-OWNER,MEMBER,COLLABORATOR}" \
        PATH="${ROOT}/test/bin:${PATH}" "${BASH_UNDER_TEST:-bash}" "${ROOT}/comment.sh" >"${FAKE_GH}/log" 2>&1
}

posted() {
    local file numbers=()
    for file in "${FAKE_GH}"/posted-*; do
        [[ -e "${file}" ]] && numbers+=("${file##*-}")
    done
    echo "${numbers[*]}"
}

fresh() {
    FAKE_GH="$(mktemp -d)"
    export FAKE_GH
}

# v1.0.1 after v1.0.0, with one commit that closed issue 2; $1 overrides its fields.
one_issue() {
    fresh
    releases v1.0.1 v1.0.0
    range v1.0.0 v1.0.1 aaa
    commit aaa "$(issue 2 "${1:-}")"
}

fresh
releases v1.0.1 v1.0.0
range v1.0.0 v1.0.1 aaa bbb
commit aaa "$(issue 2)" \
    "$(issue 3 '{"authorAssociation": "OWNER"}')" \
    "$(issue 4 '{"author": {"__typename": "Bot"}}')" \
    "$(issue 5 '{"stateReason": "NOT_PLANNED"}')" \
    "$(issue 6 '{"state": "OPEN", "stateReason": null}')" \
    "$(issue 7 '{"repository": {"nameWithOwner": "other/repo"}}')" \
    "$(issue 8 '{"stateReason": "DUPLICATE"}')"
commit bbb "$(issue 2)"
run v1.0.1
check "only issues users reported and that are resolved" "2" "$(posted)"
check "one comment, with the release link" "1" \
    "$(grep -c 'Out: \[v1.0.1\](https://github.com/owner/repo/releases/tag/v1.0.1)' "${FAKE_GH}/posted-2")"
check "output lists the issues" "issues=2" "$(cat "${FAKE_GH}/output")"
run v1.0.1
check "a second run posts nothing" "1" "$(grep -c 'comment-released-issues:v1.0.1 ' "${FAKE_GH}/posted-2")"

fresh
releases v1.1.0 v1.1.0-beta.1:pre v1.0.0
range v1.0.0 v1.1.0-beta.1 aaa
range v1.0.0 v1.1.0 aaa
commit aaa "$(issue 2)"
run v1.1.0-beta.1
check "pre-release text" "1" "$(grep -c '^Beta v1.1.0-beta.1$' "${FAKE_GH}/posted-2")"
run v1.1.0
check "the stable release announces it again" "1" "$(grep -c '^Out: ' "${FAKE_GH}/posted-2")"

fresh
releases v0.1.0
run v0.1.0
check "the first release comments on nothing" "" "$(posted)"

fresh
releases v0.1.0
status=0
run v9.9.9 || status=$?
check "an unknown tag fails" "1" "${status}"

one_issue
DRY_RUN=true run v1.0.1
check "a dry run posts nothing" "" "$(posted)"

fresh
releases v1.0.0 v1.0.0-beta.2:pre v1.0.0-beta.1:pre
range v1.0.0-beta.2 v1.0.0 bbb
range v1.0.0-beta.1 v1.0.0 aaa bbb
commit aaa "$(issue 2)"
commit bbb "$(issue 3)"
run v1.0.0
check "a stable release after only pre-releases starts at the oldest" "2 3" "$(posted)"

fresh
releases lib-v1.1.0 cli-v2.0.0 lib-v1.0.0
range lib-v1.0.0 lib-v1.1.0 aaa
range cli-v2.0.0 lib-v1.1.0 bbb
commit aaa "$(issue 2)"
commit bbb "$(issue 3)"
run lib-v1.1.0
check "another component's release does not start the range" "2" "$(posted)"

fresh
releases v1.0.2 v1.0.1 v1.0.0
range v1.0.0 v1.0.2 aaa
commit aaa "$(issue 2)"
status=0
FAKE_FAIL="v1.0.1...v1.0.2" run v1.0.2 || status=$?
check "a failed comparison stops instead of reaching further back" "1:" "${status}:$(posted)"

one_issue
status=0
DRY_RUN=yes run v1.0.1 || status=$?
check "an unknown dry-run value posts nothing" "1:" "${status}:$(posted)"

one_issue '{"authorAssociation": "OWNER"}'
SKIP_ASSOCIATIONS=owner run v1.0.1
check "associations are matched in any case" "" "$(posted)"

fresh
releases v2 v1
range v1 v2 aaa
commit aaa "$(issue 2)"
GH_DEBUG=1 run v2
check "tags without dots compare, with gh debugging on" "2" "$(posted)"

fresh
releases 2026-12-14 2026-12-01
range 2026-12-01 2026-12-14 aaa
commit aaa "$(issue 2)"
run 2026-12-14
check "date tags compare" "2" "$(posted)"

fresh
releases 2026-12-14.1 2026-12-14
range 2026-12-14 2026-12-14.1 aaa
commit aaa "$(issue 2)"
run 2026-12-14.1
check "a suffixed date tag stays on the same line" "2" "$(posted)"

fresh
releases s3-v2-rc1:pre s3-v1
range s3-v1 s3-v2-rc1 aaa
commit aaa "$(issue 2)"
run s3-v2-rc1
check "a suffixed integer version stays on the same line" "2" "$(posted)"

fresh
releases v1.5.0 1.4.0
range 1.4.0 v1.5.0 aaa
commit aaa "$(issue 2)"
run v1.5.0
check "adding a v to the tags keeps the line" "2" "$(posted)"

exit "$((failures > 0))"
