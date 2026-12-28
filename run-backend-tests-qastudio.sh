#!/bin/bash

# Backend (bench run-tests) runner reporting to QA Studio, for the dev container (SIT).
# Counterpart of run-tests-qastudio.sh, which runs the browser tests.
# Usage: ./run-backend-tests-qastudio.sh [OPTIONS]
#
# Credentials (never passed on the command line): QA_STUDIO_API_URL, QA_STUDIO_API_KEY, QA_STUDIO_PROJECT_ID
# from the environment or from .env.qastudio (git-ignored)
#
# The tests leave records behind, so a backup of the dev site is taken first (restore it afterwards if needed).
# Never run this against staging or production.

set -eo pipefail
cd "$(dirname "$(readlink -f "$0")")"

CONTAINER="frappe_docker_devcontainer-frappe-1"
BENCH_DIR="/workspace/development/frappe-bench"
SITE="development.localhost"
CUSTOM_SUFFIX="Backend Tests"
GROUP_NAME=""
RELEASE=""
LABELS=""
NO_WRITE=false
NO_UPLOAD=false
NO_BACKUP=false
DRY_RUN=false
ENV_FILE=".env.qastudio"

RED='\033[0;31m'; GREEN='\033[0;32m'; YELLOW='\033[1;33m'; BLUE='\033[0;34m'; NC='\033[0m'
print_info()    { echo -e "${BLUE}[INFO]${NC} $1"; }
print_success() { echo -e "${GREEN}[SUCCESS]${NC} $1"; }
print_warning() { echo -e "${YELLOW}[WARNING]${NC} $1"; }
print_error()   { echo -e "${RED}[ERROR]${NC} $1"; }

show_help() {
    cat << EOF
Backend test runner reporting to QA Studio (SIT, dev container)

USAGE:
    $0 [OPTIONS]

OPTIONS:
    --container NAME       Dev container (default: $CONTAINER)
    --site NAME            Site (default: $SITE)
    -s, --suffix "Text"    Suffix for the run name (default: "Backend Tests")
    --release "1.2.3"      Release version: run name gets the prefix "[v1.2.3] " and the milestone "release:v1.2.3"
                           (unless --group is given)
    --group "Name"         QA Studio milestone the run is added to (created if missing)
    --labels "a,b"         Labels, written into the run description
    --no-write             Run the tests; QA Studio is read but nothing is written
                           (dump of what would be sent: test-results/qastudio-dry-run-backend.json)
    --no-upload            Run the tests without QA Studio
    --no-backup            Skip the backup of the site
    --dry-run              Show what would be done
    -h, --help             Show this help
EOF
}

while [[ $# -gt 0 ]]; do
    case $1 in
        --container)  CONTAINER="$2"; shift 2 ;;
        --site)       SITE="$2"; shift 2 ;;
        -s|--suffix)  CUSTOM_SUFFIX="$2"; shift 2 ;;
        --release)    RELEASE="$2"; shift 2 ;;
        --group)      GROUP_NAME="$2"; shift 2 ;;
        --labels)     LABELS="$2"; shift 2 ;;
        --no-write)   NO_WRITE=true; shift ;;
        --no-upload)  NO_UPLOAD=true; shift ;;
        --no-backup)  NO_BACKUP=true; shift ;;
        --dry-run)    DRY_RUN=true; shift ;;
        -h|--help)    show_help; exit 0 ;;
        *) print_error "Unknown option: $1"; echo "Use -h or --help for usage information."; exit 1 ;;
    esac
done

if [[ "$SITE" != *localhost* ]]; then
    print_error "Refusing to run backend tests on '$SITE': they change data. Dev sites only (name contains 'localhost')."
    exit 1
fi

RELEASE_TAG=""
if [[ -n "$RELEASE" ]]; then
    if [[ ! "$RELEASE" =~ ^v?([0-9]+(\.[0-9]+)+)$ ]]; then
        print_error "--release must look like 1.2.3"; exit 1
    fi
    RELEASE_TAG="[v${BASH_REMATCH[1]}] "
    [[ -z "$GROUP_NAME" ]] && GROUP_NAME="release:v${BASH_REMATCH[1]}"
fi

# Read QA_STUDIO_* from .env.qastudio (parsed, not sourced) so the check below happens BEFORE the tests start
for VAR in QA_STUDIO_API_URL QA_STUDIO_API_KEY QA_STUDIO_PROJECT_ID; do
    if [[ -z "${!VAR:-}" && -f "$ENV_FILE" ]]; then
        VALUE=$(grep -E "^${VAR}=" "$ENV_FILE" | tail -1 | cut -d'=' -f2- | tr -d '\r"'"'") || true
        [[ -n "$VALUE" ]] && export "$VAR=$VALUE"
    fi
done
if [[ "$NO_UPLOAD" != "true" && ( -z "${QA_STUDIO_API_URL:-}" || -z "${QA_STUDIO_API_KEY:-}" || -z "${QA_STUDIO_PROJECT_ID:-}" ) ]]; then
    print_error "QA_STUDIO_API_URL / QA_STUDIO_API_KEY / QA_STUDIO_PROJECT_ID missing (environment or $ENV_FILE). Aborting before the tests start. Use --no-upload to run without QA Studio."
    exit 1
fi

source scripts/qastudio_run_info.sh
export QA_STUDIO_RUN_NAME="${RELEASE_TAG}SIT · $(date +"%Y-%m-%d") $CUSTOM_SUFFIX"
# First line: what was tested where (test type, environment, site, code, installed versions); then the labels
export QA_STUDIO_RUN_DESCRIPTION="Test type: SIT | Environment: dev | Site: $SITE | Repo: $(qastudio_repo_info) | Site versions: $(qastudio_site_versions dev "$CONTAINER" "$BENCH_DIR") | Suite: backend | Labels: backend${LABELS:+,$LABELS}"
export QA_STUDIO_ENVIRONMENT="dev"
[[ -n "$GROUP_NAME" ]] && export QA_STUDIO_MILESTONE="$GROUP_NAME"
print_info "Run name: $QA_STUDIO_RUN_NAME | site: $SITE${GROUP_NAME:+ | milestone: $GROUP_NAME}"

JUNIT_IN_CONTAINER="/tmp/hearingclinic-backend-junit.xml"
mkdir -p test-results
JUNIT_LOCAL="test-results/backend-junit.xml"

if [[ "$DRY_RUN" == "true" ]]; then
    print_info "DRY RUN: would back up $SITE, run 'bench --site $SITE run-tests --app hearingclinic --junit-xml-output ...' in $CONTAINER, then report $JUNIT_LOCAL"
    exit 0
fi

if [[ "$NO_BACKUP" != "true" ]]; then
    print_info "Backing up $SITE..."
    docker exec -w "$BENCH_DIR" "$CONTAINER" bench --site "$SITE" backup > /dev/null
fi

print_info "Running backend tests (always with --app: without it ERPNext deletes the Item Prices)..."
TESTS_OK=true
docker exec -w "$BENCH_DIR" "$CONTAINER" bench --site "$SITE" run-tests --app hearingclinic --junit-xml-output "$JUNIT_IN_CONTAINER" || TESTS_OK=false
docker cp "$CONTAINER:$JUNIT_IN_CONTAINER" "$JUNIT_LOCAL"

if [[ "$NO_UPLOAD" != "true" ]]; then
    ARGS=()
    [[ "$NO_WRITE" == "true" ]] && ARGS+=(--dry-run)
    python3 scripts/report_junit_to_qastudio.py "$JUNIT_LOCAL" "${ARGS[@]}" || true
fi

if [[ "$TESTS_OK" == "true" ]]; then print_success "Backend tests passed."; else print_error "Some backend tests failed."; exit 1; fi
