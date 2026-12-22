#!/bin/bash
# Helpers for the QA Studio runner scripts (source this file).

# "1.1.0 @ 28e82b4" (+ " +uncommitted changes") of the repository being tested
qastudio_repo_info() {
    local version sha dirty=""
    version=$(grep -E '^__version__' hearingclinic/__init__.py | cut -d'"' -f2)
    sha=$(git rev-parse --short HEAD 2>/dev/null || echo "?")
    git diff-index --quiet HEAD -- 2>/dev/null || dirty=" +uncommitted changes"
    echo "${version} @ ${sha}${dirty}"
}

# "frappe 15.131.1, erpnext 15.129.3, hearingclinic 1.1.0" as installed on the tested site, or "not recorded".
# Dev: asked from the dev container. Other sites: QA_STUDIO_VERSION_CMD (a command that prints `bench version`
# for that site, e.g. an ssh command; keep it in .env.qastudio), otherwise not recorded.
# $1 = environment (dev|staging), $2 = container, $3 = bench dir
qastudio_site_versions() {
    local out=""
    if [[ "$1" == "dev" ]]; then
        out=$(docker exec -w "$3" "$2" bench version 2>/dev/null || true)
    elif [[ -n "${QA_STUDIO_VERSION_CMD:-}" ]]; then
        out=$(bash -c "$QA_STUDIO_VERSION_CMD" 2>/dev/null || true)
    fi
    out=$(echo "$out" | grep -E '^(frappe|erpnext|hearingclinic) ' | sed -E 's/ +/ /g' | paste -sd, - | sed 's/,/, /g')
    echo "${out:-not recorded}"
}
