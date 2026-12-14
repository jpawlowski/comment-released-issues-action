#!/usr/bin/env bats

setup() {
    load helpers
    common_setup
}

@test "comments once on each resolved issue a user reported" {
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
    announce v1.0.1
    [ "$status" -eq 0 ]
    [ "$(posted)" = "2" ]
    comments_on 2 | grep -F "Out: [v1.0.1](https://github.com/owner/repo/releases/tag/v1.0.1)"
}

@test "posts nothing twice" {
    one_issue
    announce v1.0.1
    announce v1.0.1
    [ "$(comments_on 2 | grep -c 'comment-released-issues:v1.0.1 ')" -eq 1 ]
}

@test "reports the issues, their number and the previous tag as outputs" {
    releases v1.0.1 v1.0.0
    range v1.0.0 v1.0.1 aaa
    commit aaa "$(issue 12)" "$(issue 3)"
    announce v1.0.1
    grep -qxF "issues=[3,12]" "${GITHUB_OUTPUT}"
    grep -qxF "count=2" "${GITHUB_OUTPUT}"
    grep -qxF "previous-tag=v1.0.0" "${GITHUB_OUTPUT}"
    grep -qF "owner/repo#12" "${GITHUB_STEP_SUMMARY}"
}

@test "a dry run lists the issues and posts nothing" {
    one_issue
    DRY_RUN=true announce v1.0.1
    [ -z "$(posted)" ]
    grep -qxF "issues=[2]" "${GITHUB_OUTPUT}"
    grep -qF "would comment on 1 issue(s)" "${GITHUB_STEP_SUMMARY}"
}

@test "an unknown dry-run value stops before posting" {
    one_issue
    DRY_RUN=yes announce v1.0.1
    [ "$status" -eq 1 ]
    [ -z "$(posted)" ]
}

@test "author associations are matched in any case" {
    one_issue '{"authorAssociation": "OWNER"}'
    SKIP_ASSOCIATIONS="owner, member" announce v1.0.1
    [ -z "$(posted)" ]
}

@test "an empty skip list comments on everyone" {
    one_issue '{"authorAssociation": "OWNER"}'
    SKIP_ASSOCIATIONS="" announce v1.0.1
    [ "$(posted)" = "2" ]
}

@test "the repository matches in any case" {
    one_issue
    REPOSITORY=Owner/Repo announce v1.0.1
    [ "$(posted)" = "2" ]
}

@test "a stable release announces again what a pre-release announced" {
    releases v1.1.0 v1.1.0-beta.1:pre v1.0.0
    range v1.0.0 v1.1.0-beta.1 aaa
    range v1.0.0 v1.1.0 aaa
    commit aaa "$(issue 2)"
    announce v1.1.0-beta.1
    comments_on 2 | grep -qx "Beta v1.1.0-beta.1"
    announce v1.1.0
    comments_on 2 | grep -q "^Out: "
}

@test "a stable release after only pre-releases starts at the oldest" {
    releases v1.0.0 v1.0.0-beta.2:pre v1.0.0-beta.1:pre
    range v1.0.0-beta.2 v1.0.0 bbb
    range v1.0.0-beta.1 v1.0.0 aaa bbb
    commit aaa "$(issue 2)"
    commit bbb "$(issue 3)"
    announce v1.0.0
    [ "$(posted)" = "2 3" ]
}

@test "the first release comments on nothing and still sets the outputs" {
    releases v0.1.0
    announce v0.1.0
    [ "$status" -eq 0 ]
    [ -z "$(posted)" ]
    grep -qxF "issues=[]" "${GITHUB_OUTPUT}"
    grep -qxF "count=0" "${GITHUB_OUTPUT}"
}

@test "an unknown tag fails" {
    releases v0.1.0
    announce v9.9.9
    [ "$status" -eq 1 ]
    [[ "$output" == *"::error title="*"v9.9.9"* ]]
}

@test "a missing tag fails" {
    releases v0.1.0
    announce ""
    [ "$status" -eq 1 ]
}

# Each line: the releases newest first, the one announced, the one the range must start at.
@test "finds the previous release for the usual tag shapes" {
    local newest previous other
    while read -r newest previous other; do
        releases "${newest}" ${other:+"${other}"} "${previous}"
        range "${previous}" "${newest}" aaa
        [ -z "${other}" ] || range "${other}" "${newest}" bbb
        : >"${GITHUB_OUTPUT}"
        announce "${newest}"
        grep -qxF "previous-tag=${previous}" "${GITHUB_OUTPUT}" || {
            echo "${newest}: expected ${previous}, got $(cat "${GITHUB_OUTPUT}")"
            return 1
        }
    done <<'CASES'
v2 v1
2026-12-14 2026-12-01
2026-12-14.1 2026-12-14
s3-v2-rc1 s3-v1
v1.5.0 1.4.0
lib-v1.1.0 lib-v1.0.0 cli-v2.0.0
CASES
}

@test "a failed comparison stops instead of reaching further back" {
    releases v1.0.2 v1.0.1 v1.0.0
    range v1.0.0 v1.0.2 aaa
    commit aaa "$(issue 2)"
    FAKE_FAIL="v1.0.1...v1.0.2" announce v1.0.2
    [ "$status" -eq 1 ]
    [ -z "$(posted)" ]
}

@test "text from an API answer cannot issue a workflow command" {
    releases v1.0.1 v1.0.0
    range v1.0.0 v1.0.1 aaa
    FAKE_FAIL="v1.0.0...v1.0.1" announce v1.0.1
    [ "$status" -eq 1 ]
    ! grep -q '^::error::injected' <<<"$output"
    [[ "$output" == *"%0A::error::injected"* ]]
}

@test "gh debug output does not disturb the comparison" {
    one_issue
    GH_DEBUG=1 announce v1.0.1
    [ "$(posted)" = "2" ]
}

@test "a commit that cannot be looked up is a warning" {
    releases v1.0.1 v1.0.0
    range v1.0.0 v1.0.1 aaa bbb
    commit bbb "$(issue 2)"
    FAKE_FAIL=aaa announce v1.0.1
    [ "$status" -eq 0 ]
    [[ "$output" == *"::warning title="*"commit aaa"* ]]
    [ "$(posted)" = "2" ]
}

@test "a comment that cannot be posted is a warning, and the next issue still gets one" {
    releases v1.0.1 v1.0.0
    range v1.0.0 v1.0.1 aaa
    commit aaa "$(issue 2)" "$(issue 3)"
    FAKE_FAIL_POST=issues/2/comments announce v1.0.1
    [ "$status" -eq 0 ]
    [[ "$output" == *"::warning title="*"#2"* ]]
    [ "$(posted)" = "3" ]
    grep -qxF "issues=[3]" "${GITHUB_OUTPUT}"
}
