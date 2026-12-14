#!/usr/bin/env bats

setup() {
    ROOT="$(cd "${BATS_TEST_DIRNAME}/.." && pwd)"
    export FAKE_GH="${BATS_TEST_TMPDIR}" PATH="${ROOT}/test/bin:${PATH}" GITHUB_REPOSITORY=owner/repo
}

tags() {
    printf '%s\n' "$@" >"${FAKE_GH}/tags"
}

refs() {
    cat "${FAKE_GH}/refs" 2>/dev/null
}

@test "creates the minor and major tags of a first stable release" {
    tags v1.0.0
    run "${ROOT}/script/move-tags" v1.0.0
    [ "$status" -eq 0 ]
    [ "$(refs)" = $'create v1.0 sha-of-v1.0.0\ncreate v1 sha-of-v1.0.0' ]
}

@test "moves existing tags forward, comparing versions as numbers" {
    tags v1.9.0 v1.10.0 v1.9 v1.10 v1
    run "${ROOT}/script/move-tags" v1.10.0
    [ "$(refs)" = $'move v1.10 sha-of-v1.10.0\nmove v1 sha-of-v1.10.0' ]
}

@test "a patch for an older line leaves the major tag alone" {
    tags v1.4.0 v1.4.1 v1.5.0 v1.4 v1
    run "${ROOT}/script/move-tags" v1.4.1
    [ "$(refs)" = "move v1.4 sha-of-v1.4.1" ]
}

@test "there is no major tag before 1.0.0" {
    tags v0.1.0
    run "${ROOT}/script/move-tags" v0.1.0
    [ "$(refs)" = "create v0.1 sha-of-v0.1.0" ]
}

@test "a pre-release moves nothing" {
    tags v1.0.0-rc.1
    run "${ROOT}/script/move-tags" v1.0.0-rc.1
    [ "$status" -eq 0 ]
    [ -z "$(refs)" ]
}
