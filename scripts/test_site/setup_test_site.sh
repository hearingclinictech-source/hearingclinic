#!/bin/bash
# Recreate the test site in the frappe_docker dev container. DESTROYS the site's data.
#
# Usage: ADMIN_PASSWORD=... [STAFF_USER=... STAFF_PASSWORD=...] ./setup_test_site.sh <load files folder> [frappe_docker folder]
# With STAFF_USER and STAFF_PASSWORD the front-desk staff account is created as well.
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
loadfiles=${1:?folder containing master-data/ and test-data/}
docker_dir=$(cd "${2:-$here/../../../frappe_docker}" && pwd)
: "${ADMIN_PASSWORD:?set ADMIN_PASSWORD for the new site}"
container=frappe_docker_devcontainer-frappe-1
site=development.localhost

[ -f "$here/config.json" ] || { echo "config.json is missing (it is not in git): run refresh_config.sh first" >&2; exit 1; }

work=$docker_dir/development/test_site
rm -rf "$work" && mkdir -p "$work"
cp "$here"/{config.json,load_config.py,load_data.py,load_staff_user.py} "$work"/
cp -r "$loadfiles/master-data" "$loadfiles/test-data" "$work"/

docker exec -i -e ADMIN_PASSWORD -e STAFF_USER="${STAFF_USER:-}" -e STAFF_PASSWORD="${STAFF_PASSWORD:-}" "$container" bash -l <<'INNER'
set -euo pipefail
cd /workspace/development/frappe-bench
site=development.localhost
work=/workspace/development/test_site
export CONFIG_JSON=$work/config.json LOADFILES=$work
run() { echo "exec(open('$work/$1').read(), {})" | bench --site $site console 2>&1 | grep -E "LOAD|Error|Traceback" || true; }

bench new-site $site --force --mariadb-root-password 123 --admin-password "$ADMIN_PASSWORD" \
  --mariadb-user-host-login-scope='%' >/dev/null
bench use $site >/dev/null
bench --site $site set-config allow_tests 1
bench --site $site set-config mute_emails 1
bench --site $site install-app erpnext >/dev/null
run load_config.py
bench --site $site install-app hearingclinic
run load_config.py
run load_data.py
if [ -n "${STAFF_USER:-}" ] && [ -n "${STAFF_PASSWORD:-}" ]; then run load_staff_user.py; fi
bench --site $site migrate >/dev/null
bench build >/dev/null
bench --site $site clear-cache
INNER
echo "Test site ready. Start it with: docker exec -d $container bash -lc 'cd /workspace/development/frappe-bench && bench start'"
