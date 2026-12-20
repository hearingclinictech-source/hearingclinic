#!/bin/bash
# Export the company configuration from staging into config.json. Read only on staging.
#
# Usage: ./refresh_config.sh [output file]
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
out=${1:-$here/config.json}
host=ubuntu@hc-staging
key=$HOME/.ssh/personal-access

scp -q -i "$key" "$here/export_config.py" "$host:/tmp/export_config.py"
ssh -i "$key" "$host" 'cd ~/docker/frappe_docker
  docker cp /tmp/export_config.py frappe-backend-1:/tmp/export_config.py
  echo "exec(open(\"/tmp/export_config.py\").read(), {})" |
    docker compose -p frappe -f compose.custom.yaml exec -T backend bench --site crm.myhearingclinic.org console 2>/dev/null' \
  | grep -o 'CONFIG {.*' | sed 's/^CONFIG //' | python3 -I -m json.tool > "$out.new"
mv "$out.new" "$out"
echo "Written: $out"
