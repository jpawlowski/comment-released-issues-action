# Fixtures for comment.bats: what the stand-in for gh answers, and what was posted to it.

common_setup() {
    ROOT="$(cd "${BATS_TEST_DIRNAME}/.." && pwd)"
    export FAKE_GH="${BATS_TEST_TMPDIR}"
    export PATH="${ROOT}/test/bin:${PATH}"
    export REPOSITORY=owner/repo GITHUB_REPOSITORY=owner/repo
    export GITHUB_OUTPUT="${FAKE_GH}/output" GITHUB_STEP_SUMMARY="${FAKE_GH}/summary"
    export COMMENT="Out: {release_link}" PRERELEASE_COMMENT="Beta {tag}"
    export SKIP_ASSOCIATIONS=OWNER,MEMBER,COLLABORATOR DRY_RUN=false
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

# v1.0.1 after v1.0.0, with one commit that closed issue 2; $1 overrides its fields.
one_issue() {
    releases v1.0.1 v1.0.0
    range v1.0.0 v1.0.1 aaa
    commit aaa "$(issue 2 "${1:-}")"
}

# Runs the script under test; BASH_UNDER_TEST picks another bash, such as the 3.2 of macOS.
announce() {
    TAG="$1" run "${BASH_UNDER_TEST:-bash}" "${ROOT}/src/comment.sh"
}

# The numbers of the issues that got a comment, space-separated.
posted() {
    find "${FAKE_GH}" -name 'posted-*' | sed 's/.*posted-//' | sort -n | paste -sd ' ' -
}

comments_on() {
    cat "${FAKE_GH}/posted-$1"
}
