#!/bin/bash

# Playwright runner reporting to QA Studio (SIT = dev site, RTP = staging)
# Usage: ./run-tests-qastudio.sh --env dev|staging [OPTIONS]
#
# Credentials (never passed on the command line): QA_STUDIO_API_URL, QA_STUDIO_API_KEY, QA_STUDIO_PROJECT_ID
# from the environment or from .env.qastudio (git-ignored)

set -eo pipefail
cd "$(dirname "$(readlink -f "$0")")"

TEST_ENVIRONMENT=""
BASE_URL_OPT=""
CUSTOM_SUFFIX="Browser Tests"
GREP_PATTERN=""
GROUP_NAME=""
RELEASE=""
LABELS=""
DRY_RUN=false
NO_WRITE=false
NO_UPLOAD=false
ENV_FILE=".env.qastudio"

RED='\033[0;31m'; GREEN='\033[0;32m'; YELLOW='\033[1;33m'; BLUE='\033[0;34m'; NC='\033[0m'
print_info()    { echo -e "${BLUE}[INFO]${NC} $1"; }
print_success() { echo -e "${GREEN}[SUCCESS]${NC} $1"; }
print_warning() { echo -e "${YELLOW}[WARNING]${NC} $1"; }
print_error()   { echo -e "${RED}[ERROR]${NC} $1"; }

show_help() {
    cat << EOF
Playwright runner reporting to QA Studio

USAGE:
    $0 --env dev|staging [OPTIONS]

OPTIONS:
    -e, --env dev|staging      Environment tested. dev = test type SIT (system integration test), staging = RTP (release test)
    -u, --base-url URL         Site to test (default: the address configured for the environment)
    -s, --suffix "Text"        Suffix for the run name (default: "Browser Tests")
    -g, --grep "pattern"       Only tests matching the pattern
    --release "1.2.3"          Release version: run name gets the prefix "[v1.2.3] " and the milestone "release:v1.2.3"
                               (unless --group is given)
    --group "Name"             QA Studio milestone the run is added to (created if missing)
    --labels "a,b"             Labels, written into the run description
    --no-write                 Run the tests; the reporter reads QA Studio but writes nothing
                               (dump of what would be sent: test-results/qastudio-dry-run.json)
    --no-upload                Run the tests without QA Studio even if the credentials are missing
    --dry-run                  Show the command without executing
    -h, --help                 Show this help

EXAMPLES:
    $0 --env dev --base-url http://172.20.0.5:8000 --no-write
    $0 --env staging --release 1.4.0
EOF
}

while [[ $# -gt 0 ]]; do
    case $1 in
        -e|--env)      TEST_ENVIRONMENT="$2"; shift 2 ;;
        -u|--base-url) BASE_URL_OPT="$2"; shift 2 ;;
        -s|--suffix)   CUSTOM_SUFFIX="$2"; shift 2 ;;
        -g|--grep)     GREP_PATTERN="$2"; shift 2 ;;
        --release)     RELEASE="$2"; shift 2 ;;
        --group)       GROUP_NAME="$2"; shift 2 ;;
        --labels)      LABELS="$2"; shift 2 ;;
        --no-write)    NO_WRITE=true; shift ;;
        --no-upload)   NO_UPLOAD=true; shift ;;
        --dry-run)     DRY_RUN=true; shift ;;
        -h|--help)     show_help; exit 0 ;;
        *) print_error "Unknown option: $1"; echo "Use -h or --help for usage information."; exit 1 ;;
    esac
done

case "$TEST_ENVIRONMENT" in
    dev)     export TEST_ENV=development; TEST_TYPE=SIT ;;
    staging) export TEST_ENV=staging;     TEST_TYPE=RTP ;;
    *) print_error "--env dev|staging is required"; exit 1 ;;
esac
[[ -n "$BASE_URL_OPT" ]] && export BASE_URL="$BASE_URL_OPT"

RELEASE_TAG=""
if [[ -n "$RELEASE" ]]; then
    if [[ ! "$RELEASE" =~ ^v?([0-9]+(\.[0-9]+)+)$ ]]; then
        print_error "--release must look like 1.2.3"; exit 1
    fi
    RELEASE_TAG="[v${BASH_REMATCH[1]}] "
    [[ -z "$GROUP_NAME" ]] && GROUP_NAME="release:v${BASH_REMATCH[1]}"
fi

# Read QA_STUDIO_* from .env.qastudio when not already in the environment (parsed, not sourced; commented lines ignored)
for VAR in QA_STUDIO_API_URL QA_STUDIO_API_KEY QA_STUDIO_PROJECT_ID QA_STUDIO_VERSION_CMD; do
    if [[ -z "${!VAR:-}" && -f "$ENV_FILE" ]]; then
        VALUE=$(grep -E "^${VAR}=" "$ENV_FILE" | tail -1 | cut -d'=' -f2- | tr -d '\r"'"'") || true
        [[ -n "$VALUE" ]] && export "$VAR=$VALUE"
    fi
done
if [[ -z "${QA_STUDIO_API_URL:-}" || -z "${QA_STUDIO_API_KEY:-}" || -z "${QA_STUDIO_PROJECT_ID:-}" ]]; then
    MISSING=""
    for VAR in QA_STUDIO_API_URL QA_STUDIO_API_KEY QA_STUDIO_PROJECT_ID; do [[ -z "${!VAR:-}" ]] && MISSING="$MISSING $VAR"; done
    if [[ "$NO_UPLOAD" != "true" ]]; then
        print_error "Missing:$MISSING (environment or $ENV_FILE). Aborting before the tests start, as results could not be uploaded."
        print_error "Use --no-upload to run the tests anyway."
        exit 1
    fi
    print_warning "Missing:$MISSING. Running WITHOUT QA Studio upload (--no-upload)."
fi
[[ "$NO_WRITE" == "true" ]] && export QA_STUDIO_DRY_RUN=1

source scripts/qastudio_run_info.sh
RUN_NAME="${RELEASE_TAG}${TEST_TYPE} · $(date +"%Y-%m-%d") $CUSTOM_SUFFIX"
export QA_STUDIO_RUN_NAME="$RUN_NAME"
# First line: what was tested where (test type, environment, site, code, installed versions); then the labels
export QA_STUDIO_RUN_DESCRIPTION="Test type: ${TEST_TYPE} | Environment: ${TEST_ENVIRONMENT} | Site: ${BASE_URL:-default for $TEST_ENVIRONMENT} | Repo: $(qastudio_repo_info) | Site versions: $(qastudio_site_versions "$TEST_ENVIRONMENT" frappe_docker_devcontainer-frappe-1 /workspace/development/frappe-bench) | Suite: browser | Labels: browser${LABELS:+,$LABELS}"
export QA_STUDIO_ENVIRONMENT="$TEST_ENVIRONMENT"
[[ -n "$GROUP_NAME" ]] && export QA_STUDIO_MILESTONE="$GROUP_NAME"

print_info "Run name: $RUN_NAME | environment: $TEST_ENVIRONMENT${BASE_URL:+ | site: $BASE_URL}"
[[ -n "$GROUP_NAME" ]] && print_info "Milestone: $GROUP_NAME"

mkdir -p test-results
CMD=(npx --no-install playwright test --config playwright.qastudio.config.ts --workers=1)
[[ -n "$GREP_PATTERN" ]] && CMD+=(--grep "$GREP_PATTERN")

if [[ "$DRY_RUN" == "true" ]]; then
    print_info "DRY RUN: Would run: TEST_ENV=$TEST_ENV ${CMD[*]}"
    exit 0
fi

# Without upload the reporter has no credentials and only warns; use the normal config instead
[[ "$NO_UPLOAD" == "true" && -z "${QA_STUDIO_API_KEY:-}" ]] && CMD=(npx --no-install playwright test --workers=1 ${GREP_PATTERN:+--grep "$GREP_PATTERN"})

print_info "Running Playwright..."
if "${CMD[@]}"; then
    print_success "Tests passed."
else
    print_error "Some tests failed."
    exit 1
fi
