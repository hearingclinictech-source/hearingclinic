# Testing and deployment guide

How code travels from your PC to the clinic: **dev** (system integration test, SIT) → **staging** (release test, RTP) → **production**. Every command is meant to be copied as it stands. A line like `<production-host>` is a placeholder you replace.

This repository is public. Passwords, API keys, customer data and the production host name never go into it. They live in git-ignored files (`.env`, `.tests.env`, `.env.qastudio`) and in your SSH config.

What the tests cover is in [TEST_OVERVIEW.md](TEST_OVERVIEW.md).

## 1. The three environments

| | Dev (SIT) | Staging (RTP) | Production |
|---|---|---|---|
| Where | Docker dev container on your PC (`frappe_docker_devcontainer-frappe-1`) | Server `hc-staging` | Server `<production-host>` |
| Site | `development.localhost` | `crm.myhearingclinic.org`, reached at `https://hc-staging.emu-mora.ts.net` | `crm.myhearingclinic.org` |
| Data | Test data you can rebuild any time | Copy of production plus test records | The clinic's real data |
| Tests run | Browser and backend | Browser only | None |
| Mail and scheduler | Mail muted | Mail muted, scheduler off | Both on |
| Code comes from | Your working copy | GitHub branch `develop` | GitHub branch `production` |

Rules that never bend:

1. **Backend tests (`bench run-tests`) only on dev, always with `--app hearingclinic`.** Without `--app`, ERPNext's test setup deletes all Item Prices and changes default settings.
2. **Nothing runs on production without a backup first**, and the staging release test must have passed on the exact commit you release.
3. **Nobody and nothing else touches a site while a test run is going.** Two Playwright runs on one site disturb each other. So do copying files into the dev app, or using the site in a browser.
4. **Commit and push are yours.** Nothing here pushes for you.

### Files you need (all git-ignored)

| File | Holds |
|---|---|
| `.env` or `.tests.env` (repo root or one folder up) | `TEST_ENV`, `ADMIN_USER`, `ADMIN_PASSWORD`, `STAGING_ADMIN_USER`, `STAGING_ADMIN_PASSWORD`, `STAGING_MANAGER_*`, `STAGING_SALES_*`, `STAGING_ACCOUNTANT_*`, `PROD_*` |
| `.env.qastudio` | QA Studio URL, project id and API key; optional `QA_STUDIO_VERSION_CMD` (see 2.7) |
| `scripts/test_site/config.json` | Company configuration for the dev test site, exported from staging (see 2.4) |
| `~/.ssh/config` | The host aliases `hc-staging` and your production host |

## 2. Dev: build, run, test

### 2.1 Start the dev container

In VS Code: open the folder `frappe_docker`, press `Ctrl+Shift+P`, choose **Dev Containers: Reopen in Container**. After a change to `.devcontainer/docker-compose.yml` choose **Dev Containers: Rebuild Container** instead.

Start the bench (the web server and workers) inside the container:

```bash
docker exec -d frappe_docker_devcontainer-frappe-1 bash -lc 'cd /workspace/development/frappe-bench && bench start'
```

Open a shell in the container when you need one:

```bash
docker exec -it -w /workspace/development/frappe-bench frappe_docker_devcontainer-frappe-1 bash -l
```

### 2.2 Find the site address

The container's address changes after every rebuild:

```bash
docker inspect -f '{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}' frappe_docker_devcontainer-frappe-1
```

The dev site is then `http://<that address>:8000`. Test against **this address**, not `http://localhost:8000`. VS Code's port forwarding doubles the time of every request, and the tests then lose their login or run into timeouts.

Check that it answers:

```bash
curl -s -o /dev/null -w "%{http_code} %{time_total}s\n" http://<address>:8000/login
```

### 2.3 Get your code into the dev site

The dev site runs the app from its own copy in the bench, `frappe_docker/development/frappe-bench/apps/hearingclinic`. That copy is a separate git clone, **not** your working copy, unless you have rebuilt the container with the bind mount line in `.devcontainer/docker-compose.yml` (`../../hearingclinic:/workspace/development/frappe-bench/apps/hearingclinic`).

Check which case you are in:

```bash
docker exec frappe_docker_devcontainer-frappe-1 mount | grep apps/hearingclinic || echo "separate copy: copy files by hand"
```

With a separate copy, copy each file you changed (run from the repo root; adjust the path):

```bash
A=~/Development/Projects/hearing-clinic/frappe_docker/development/frappe-bench/apps/hearingclinic
cp hearingclinic/hooks.py "$A/hearingclinic/hooks.py"
cp hearingclinic/hearingclinic/doc_events/delivery_note_checks.py "$A/hearingclinic/hearingclinic/doc_events/"
```

Python reloads after about 8 seconds. After a change to JavaScript, print formats or fixtures:

```bash
docker exec -w /workspace/development/frappe-bench frappe_docker_devcontainer-frappe-1 bench --site development.localhost clear-cache
```

After a change to `patches.txt`, fixtures or doctypes also run a migration:

```bash
docker exec -w /workspace/development/frappe-bench frappe_docker_devcontainer-frappe-1 bench --site development.localhost migrate
```

Check that the app version matches the repo (`hearingclinic/__init__.py`):

```bash
docker exec -w /workspace/development/frappe-bench frappe_docker_devcontainer-frappe-1 bench version
```

### 2.4 A fresh test site (optional, destroys the dev site's data)

Needs `scripts/test_site/config.json`. It is not in git; export it from staging (read only on staging):

```bash
scripts/test_site/refresh_config.sh
```

Then build the site. `<load files folder>` holds `master-data/` and `test-data/`:

```bash
ADMIN_PASSWORD='<new dev admin password>' scripts/test_site/setup_test_site.sh "<load files folder>"
```

To get the front-desk staff account on the new site as well (same roles as on staging; it shows permission problems that Administrator never sees), add its login:

```bash
ADMIN_PASSWORD='<new dev admin password>' STAFF_USER='<staff email>' STAFF_PASSWORD='<staff password>' scripts/test_site/setup_test_site.sh "<load files folder>"
```

Afterwards start the bench again (2.1).

### 2.5 Browser tests (Playwright)

Run from the repo root. All specs:

```bash
TEST_ENV=development BASE_URL=http://<address>:8000 npx --no-install playwright test --workers=1 --reporter=list
```

One spec, or one test by name:

```bash
TEST_ENV=development BASE_URL=http://<address>:8000 npx --no-install playwright test hearingclinic/tests/e2e/10-device-exceptions.spec.ts --workers=1 --reporter=list
TEST_ENV=development BASE_URL=http://<address>:8000 npx --no-install playwright test --workers=1 --reporter=list -g "second delivery note"
```

A full run takes about 20 minutes on dev. The specs run in order inside each file: if one test fails, the later tests of that file are skipped. Screenshots and traces of failures are in `test-results/`.

### 2.6 Backend tests (Python)

Backend tests run **inside the container**, on dev only. They leave records behind, so back up first:

```bash
docker exec -w /workspace/development/frappe-bench frappe_docker_devcontainer-frappe-1 bench --site development.localhost backup
docker exec -w /workspace/development/frappe-bench frappe_docker_devcontainer-frappe-1 bench --site development.localhost run-tests --app hearingclinic
```

One test file:

```bash
docker exec -w /workspace/development/frappe-bench frappe_docker_devcontainer-frappe-1 bench --site development.localhost run-tests --app hearingclinic --module hearingclinic.hearingclinic.doc_events.test_delivery_note_checks
```

To put the site back after a run, either rebuild it (2.4) or restore the backup you just took:

```bash
docker exec -w /workspace/development/frappe-bench frappe_docker_devcontainer-frappe-1 bash -c 'f=$(ls -t sites/development.localhost/private/backups/*-database.sql.gz | head -1); bench --site development.localhost --force restore "$f" --db-root-password 123'
```

### 2.7 Report to QA Studio

QA Studio keeps the history of runs. Credentials are in `.env.qastudio`. Add `--no-write` first: it reads QA Studio, writes nothing and dumps what it would send into `test-results/`.

Browser tests (SIT on dev):

```bash
./run-tests-qastudio.sh --env dev --base-url http://<address>:8000 --no-write
./run-tests-qastudio.sh --env dev --base-url http://<address>:8000
```

Backend tests (dev container only; it backs up the site first and needs `unittest-xml-reporting` in the container's bench environment):

```bash
./run-backend-tests-qastudio.sh --no-write
./run-backend-tests-qastudio.sh
```

If the reporter complains about `xmlrunner`, the container was rebuilt. Install it again:

```bash
docker exec -w /workspace/development/frappe-bench frappe_docker_devcontainer-frappe-1 env/bin/pip install unittest-xml-reporting
```

Options of both scripts: `--release 1.2.3` (version label), `--group`, `--labels`, `--grep` (a subset of tests), `--no-upload`.

What you see in QA Studio:

- **Run name:** `[v1.1.0] SIT · 2026-12-22 Browser Tests`. The test type comes first (SIT on dev, RTP on staging).
- **Environment field:** `dev` or `staging`.
- **First line of the description:** test type, environment, site, repo version and commit, and the installed Frappe, ERPNext and app versions. The commit tells apart two runs with the same version number.
- **Type and priority of each case** come from `hearingclinic/tests/classification.json` (by test file). Tests tagged `@smoke` get type SMOKE.

New tests appear in QA Studio without type and priority. After a run, set them once:

```bash
python3 scripts/sync_qastudio_classification.py
python3 scripts/sync_qastudio_classification.py --apply
```

The first command only shows what would change.

For the version line of a **staging** run, put this in `.env.qastudio` (no secret in it):

```bash
QA_STUDIO_VERSION_CMD='ssh -i ~/.ssh/personal-access ubuntu@hc-staging "cd ~/docker/frappe_docker && docker compose -p frappe -f compose.custom.yaml exec -T backend bench version"'
```

## 3. Staging: bring it to the new code and run the RTP

### 3.1 What staging is

Staging runs the app from a **Docker image built on the staging host** (`custom:15`). The image build clones the app from GitHub, branch `develop`, as listed in `~/docker/frappe_docker/apps.json`. So **staging only gets code you have pushed.**

```bash
ssh -i ~/.ssh/personal-access ubuntu@hc-staging
cd ~/docker/frappe_docker
cat apps.json
```

The right content is:

```json
[
  {
    "url": "https://github.com/frappe/erpnext.git",
    "branch": "v15.129.3"
  },
  {
    "url": "https://github.com/hearingclinictech-source/hearingclinic.git",
    "branch": "develop"
  }
]
```

ERPNext is pinned to a tag. Frappe is chosen by the `--build-arg=FRAPPE_BRANCH=...` line in `upgrade-customapp.sh` (currently `version-15`, which means 15.131.1 today). To make that exact too, change the line to `v15.131.1`.

### 3.2 Upgrade staging

1. **Push `develop`** (on your PC) and check that GitHub has your commit:

```bash
git push origin develop
git fetch origin && git log origin/develop --oneline -3
```

2. **Take a backup and tag the old image** (on the staging host). Replace `pre-1.1.0` with a name for this release:

```bash
cd ~/docker/frappe_docker
docker tag custom:15 custom:15-pre-1.1.0
docker compose -p frappe -f compose.custom.yaml exec -T backend bench --site crm.myhearingclinic.org backup --with-files
```

3. **Copy the backup out of the container.** The upgrade recreates the containers, so keep a copy on the host:

```bash
mkdir -p backups/pre-1.1.0
CID=$(docker compose -p frappe -f compose.custom.yaml ps -q backend)
B=/home/frappe/frappe-bench/sites/crm.myhearingclinic.org/private/backups
LATEST=$(docker exec "$CID" bash -c "ls -1t $B/*-database.sql.gz | head -1 | sed 's#.*/##; s#-database.sql.gz##'")
for f in database.sql.gz site_config_backup.json files.tar private-files.tar; do
  docker cp "$CID:$B/$LATEST-$f" backups/pre-1.1.0/
done
cp apps.json backups/pre-1.1.0/apps.json.before
```

4. **Check the backup:**

```bash
ls -lh backups/pre-1.1.0/
gzip -t backups/pre-1.1.0/*-database.sql.gz && echo "gzip ok"
zcat backups/pre-1.1.0/*-database.sql.gz | tail -2
```

The files are a few MB; the last line reads `-- Dump completed on ...`.

5. **Validate `apps.json`:**

```bash
python3 -m json.tool apps.json > /dev/null && echo "valid json"
git ls-remote --tags https://github.com/frappe/erpnext.git v15.129.3
```

6. **Run the upgrade.** It builds the image with `--no-cache` from GitHub, restarts the containers, migrates, builds the assets and clears the caches. It takes 5 to 10 minutes and staging is down meanwhile. Run it in `tmux` so a lost connection does not kill it:

```bash
tmux new -s upgrade
bash upgrade-customapp.sh 2>&1 | tee ~/upgrade.log
```

(Detach with `Ctrl+B` then `D`; come back with `tmux attach -t upgrade`.)

7. **Check the result:**

```bash
docker compose -p frappe -f compose.custom.yaml exec -T backend bench version
docker compose -p frappe -f compose.custom.yaml ps
curl -s -o /dev/null -w "%{http_code}\n" https://hc-staging.emu-mora.ts.net/login
```

`bench version` must show `hearingclinic` at the repo's version, `frappe 15.131.1` and `erpnext 15.129.3`. Every service shows `Up`. Staging staff and testers need a hard refresh (`Ctrl+Shift+R`) after a release, because the JavaScript changed.

Note: `rebuild_from_scratch.sh` on the staging host is old. It still installs the WhatsApp apps and holds passwords in plain text. Do not use it as it is.

### 3.3 Staging settings that must stay

Check them after every upgrade or refresh. Staging may hold real customer data, and nothing may reach real customers:

```bash
docker compose -p frappe -f compose.custom.yaml exec -T backend grep -E 'mute_emails|host_name' sites/crm.myhearingclinic.org/site_config.json
docker compose -p frappe -f compose.custom.yaml exec -T backend bench --site crm.myhearingclinic.org mariadb -e "select field, value from tabSingles where doctype='System Settings' and field='enable_scheduler'"
```

`mute_emails` is `1`, `host_name` is `https://hc-staging.emu-mora.ts.net` and `enable_scheduler` is `0`. To set them again:

```bash
docker compose -p frappe -f compose.custom.yaml exec -T backend bench --site crm.myhearingclinic.org set-config -p mute_emails 1
docker compose -p frappe -f compose.custom.yaml exec -T backend bench --site crm.myhearingclinic.org set-config host_name https://hc-staging.emu-mora.ts.net
docker compose -p frappe -f compose.custom.yaml exec -T backend bench --site crm.myhearingclinic.org disable-scheduler
```

### 3.4 Passwords on staging

The test accounts need the passwords from your `.env`. Set each one without typing the password into the command line history:

```bash
read -rs -p "Password for Administrator: " PW; echo
docker compose -p frappe -f compose.custom.yaml exec -T backend bench --site crm.myhearingclinic.org set-password Administrator "$PW"; unset PW
```

Repeat for every user the tests log in with: the users in `STAGING_ADMIN_USER`, `STAGING_MANAGER_USER`, `STAGING_SALES_USER` and `STAGING_ACCOUNTANT_USER` (an accountant that is disabled cannot log in). Check the logins afterwards from your PC without printing the password:

```bash
set -a; . ./.env; set +a
curl -s -o /dev/null -w "staging admin login: %{http_code}\n" -X POST https://hc-staging.emu-mora.ts.net/api/method/login -H 'Content-Type: application/json' -d "{\"usr\":\"$STAGING_ADMIN_USER\",\"pwd\":\"$STAGING_ADMIN_PASSWORD\"}"
```

`200` is good; `401` means the password is wrong.

### 3.5 Run the RTP

From your PC, in the repo root. Browser tests only: the backend tests must never run on staging.

```bash
TEST_ENV=staging npx --no-install playwright test --workers=1 --reporter=list
```

Or with the QA Studio report (dry run first):

```bash
./run-tests-qastudio.sh --env staging --no-write
./run-tests-qastudio.sh --env staging
```

Expect the run to take about as long as on dev. Staging has one CPU core and 4 GB, but on an idle site a page load measured the same as dev (about 0.15 s). The specs add their own test customers and invoices, so staging collects test records over time. Refresh it from production (section 4) when it gets cluttered.

### 3.6 Roll staging back

Only if an upgrade went wrong. Put the old image back, then the old data:

```bash
cd ~/docker/frappe_docker
docker tag custom:15-pre-1.1.0 custom:15
docker compose -f compose.custom.yaml -p frappe up -d --force-recreate
```

Copy the database dump back into the container's backup folder and restore it:

```bash
CID=$(docker compose -p frappe -f compose.custom.yaml ps -q backend)
B=/home/frappe/frappe-bench/sites/crm.myhearingclinic.org/private/backups
docker exec "$CID" mkdir -p $B/pre
docker cp backups/pre-1.1.0/. "$CID:$B/pre/"
PW=$(docker inspect frappe-db-1 --format '{{range .Config.Env}}{{println .}}{{end}}' | sed -n 's/^MYSQL_ROOT_PASSWORD=//p')
docker compose -p frappe -f compose.custom.yaml exec -T backend bash -c "bench --site crm.myhearingclinic.org --force restore $B/pre/*-database.sql.gz --db-root-password '$PW'"
```

## 4. Refresh staging with production data

When: before a release test that should run on current clinic data, and whenever staging is cluttered. It also rehearses the production upgrade: the production data is migrated by the new code on staging first. **Staging's own data (test records, test passwords) is replaced.**

### 4.1 Take a backup on production

On production this only adds files (it reads the data); still, do it outside opening hours. `bench backup` may delete the oldest automatic backups in that folder.

```bash
ssh <production-host>
docker exec frappe-backend-1 bench --site crm.myhearingclinic.org backup --with-files
docker exec frappe-backend-1 bash -c 'ls -lt sites/crm.myhearingclinic.org/private/backups | head -6'
```

### 4.2 Copy it to staging (from your PC)

The files go from production through your PC to staging without being stored on your PC. The folder on staging gets today's date.

```bash
K=~/.ssh/personal-access
PROD=<user>@<production-host>
STG=ubuntu@hc-staging
SITE=sites/crm.myhearingclinic.org/private/backups
STAMP=$(ssh -i $K $PROD "docker exec frappe-backend-1 bash -c 'ls -t $SITE/*-database.sql.gz | head -1'" | sed 's#.*/##; s#-database.sql.gz$##')
echo "$STAMP"
DAY=$(date +%Y%m%d)
ssh -i $K $PROD "docker exec frappe-backend-1 bash -c 'cd $SITE && tar -cf - ${STAMP}-database.sql.gz ${STAMP}-files.tar ${STAMP}-private-files.tar ${STAMP}-site_config_backup.json'" \
  | ssh -i $K $STG "set -e; d=~/docker/frappe_docker/backups/prod-$DAY; mkdir -p \$d; chmod 700 \$d; tar -C \$d -xf -; gzip -t \$d/*-database.sql.gz; ls -l \$d"
```

`echo "$STAMP"` must show a name like `20261230_090000-crm_myhearingclinic_org`. The last command lists four files and the dump passes the gzip check.

### 4.3 Restore on staging

On the staging host. First set a few shortcuts (the database root password is read from the running container, so you never type it):

```bash
cd ~/docker/frappe_docker
S=crm.myhearingclinic.org
D=$(command ls -d ~/docker/frappe_docker/backups/prod-2* | tail -1)
STAMP=$(command ls $D/*-database.sql.gz | sed 's#.*/##; s#-database.sql.gz$##')
B=/home/frappe/frappe-bench/sites/$S/private/backups/prod
PW=$(docker inspect frappe-db-1 --format '{{range .Config.Env}}{{println .}}{{end}}' | sed -n 's/^MYSQL_ROOT_PASSWORD=//p')
dc() { docker compose -f compose.custom.yaml -p frappe "$@"; }
be() { dc exec -T backend bench --site $S "$@" </dev/null; }
echo "$D $STAMP"; [ -n "$PW" ] && echo "root password found"
```

1. **Stop everything that could send mail or write in the background:**

```bash
dc stop scheduler queue-short queue-long
```

2. **Copy the backup into the container:**

```bash
dc exec -T backend mkdir -p $B </dev/null
for f in $D/*; do docker cp "$f" frappe-backend-1:$B/; done
dc exec -T -u root backend chown -R frappe: $B </dev/null
```

3. **Restore** (replaces the staging database; takes a few minutes):

```bash
be --force restore $B/${STAMP}-database.sql.gz --db-root-password "$PW" --with-public-files $B/${STAMP}-files.tar --with-private-files $B/${STAMP}-private-files.tar
```

4. **Silence everything outbound, immediately.** The restored data has production's email accounts and webhooks switched on:

```bash
be set-config -p mute_emails 1
be disable-scheduler
be mariadb -e "set sql_safe_updates=0; update \`tabEmail Account\` set enable_incoming=0, enable_outgoing=0; update tabWebhook set enabled=0; select enable_incoming, enable_outgoing, count(*) from \`tabEmail Account\` group by 1,2; select count(*) queued_mail from \`tabEmail Queue\` where status='Not Sent'"
```

The result shows only `0 0` rows. Clear the queue if `queued_mail` is not 0:

```bash
be mariadb -e "update \`tabEmail Queue\` set status='Cancelled' where status='Not Sent'"
```

5. **Check that the public files arrived.** If the folder is empty, unpack the archive:

```bash
dc exec -T backend bash -c "ls sites/$S/public/files | wc -l" </dev/null
dc exec -T backend tar -C sites --skip-old-files -xf - < $D/${STAMP}-files.tar
```

6. **Migrate** the production data to the code on staging. This is the rehearsal of the production upgrade. Watch for errors:

```bash
be migrate
be clear-cache
be clear-website-cache
dc down
dc up -d
```

7. **Restore the staging-only settings** (the host name and the settings from section 3.3):

```bash
be set-config host_name https://hc-staging.emu-mora.ts.net
be set-config -p mute_emails 1
be disable-scheduler
```

8. **Customer group** (needed while production still has customers in "All Customer Groups", which ERPNext now rejects; harmless otherwise):

```bash
be mariadb -e "update tabCustomer set customer_group='Individual' where customer_group='All Customer Groups'; select row_count()"
```

9. **Passwords.** The restore brought back production's users with **production passwords**. Anyone with a production account could log in to staging with it. Set the test accounts as in section 3.4. Staging is only reachable over Tailscale, which limits the exposure, but treat it as real clinic data: no exports, no screenshots with customer data in the repo.

10. **Check the result:**

```bash
dc exec -T backend bench version </dev/null
be mariadb -e "select count(*) customers from tabCustomer; select count(*) sales_invoices from \`tabSales Invoice\`; select count(*) delivery_notes from \`tabDelivery Note\`"
dc exec -T backend grep -E 'mute_emails|host_name' sites/$S/site_config.json </dev/null
dc exec -T backend bash -c "tail -n 30 sites/$S/logs/web.error.log 2>/dev/null" </dev/null
```

The counts are production's. Then run a first spec before the full RTP (3.5):

```bash
TEST_ENV=staging npx --no-install playwright test hearingclinic/tests/e2e/00-verify-env.spec.ts --workers=1 --reporter=list
```

### 4.4 Test customers (optional)

The specs create their own customers, so loading the 100 test customers is optional. They are useful for clicking around on staging. `scripts/test_site/load_data.py` loads them from the load files, but it also imports items, prices and packages, which already exist on a production copy. Use a copy of the script without those lines. The script refuses to run unless the site has `allow_tests` set, which staging has.

Copy the load files and the script into the container, run it, then clean up (from your PC):

```bash
scp -i ~/.ssh/personal-access scripts/test_site/load_data.py ubuntu@hc-staging:/tmp/load_data.py
scp -r -i ~/.ssh/personal-access "<load files folder>/test-data" ubuntu@hc-staging:/tmp/load-test-data
ssh -i ~/.ssh/personal-access ubuntu@hc-staging 'sed "/master-data/d" /tmp/load_data.py > /tmp/load_test_customers.py
  docker exec frappe-backend-1 mkdir -p /tmp/load && docker cp /tmp/load-test-data frappe-backend-1:/tmp/load/test-data && docker cp /tmp/load_test_customers.py frappe-backend-1:/tmp/load/load_test_customers.py
  echo "import os; os.environ[\"LOADFILES\"]=\"/tmp/load\"; exec(open(\"/tmp/load/load_test_customers.py\").read(), {})" | docker compose -p frappe -f ~/docker/frappe_docker/compose.custom.yaml exec -T backend bench --site crm.myhearingclinic.org console 2>&1 | grep -E "LOAD|Error|Traceback"'
```

Check the counts afterwards. This route has not been rehearsed from this guide; on 19 Dec the same data was loaded with an earlier version of these steps (customers, addresses, contacts, then the update file that links contacts to customers).

## 5. Release to production

Production runs the app from the GitHub branch `production`, built by the upgrade script on the production host in the same way as staging.

### 5.1 Before you start: the checklist

All of these must be true:

- [ ] The RTP passed on staging **on the commit you are about to release**, with no failures. (`git log -1 --oneline` on your PC equals the commit in the QA Studio run's description.)
- [ ] The SIT passed on dev for the same commit.
- [ ] `TEST_OVERVIEW.md` and this guide match what the release does.
- [ ] You know the new version number (see 5.2).
- [ ] It is outside opening hours and staff have been told: the site is down for about 10 minutes.
- [ ] Production's `apps.json` is as in 5.3 (**pinned ERPNext, no WhatsApp apps**), and its compose file has the proxy line (5.3).

Read-only checks against production data, because the new rules refuse some data staff may have half done. Run on the production host:

```bash
docker exec -i frappe-backend-1 bench --site crm.myhearingclinic.org mariadb -e "
select 'draft delivery notes' k, count(*) n from \`tabDelivery Note\` where docstatus=0;
select 'draft delivery notes with an extension row' k, count(distinct parent) n from \`tabDelivery Note Item\` where docstatus=0 and item_group='Warranty Extension';
select 'draft invoices with an extension row but no serial or start date' k, count(distinct parent) n from \`tabSales Invoice Item\` where docstatus=0 and item_group='Warranty Extension' and (ifnull(custom_warranty_serial_number,'')='' or custom_extension_start_date is null);
select 'customers with a duplicate NRIC (ignoring dashes and spaces)' k, count(*) n from (select upper(replace(replace(replace(replace(custom_nricpassport,'-',''),' ',''),char(9),''),char(10),'')) x from tabCustomer where ifnull(custom_nricpassport,'')<>'' and disabled=0 group by x having count(*)>1) t;
select 'duplicate customer ids' k, count(*) n from (select custom_customer_id from tabCustomer where ifnull(custom_customer_id,'')<>'' group by custom_customer_id having count(*)>1) t;
"
```

Draft notes or invoices in the first three rows need a decision with the staff (finish or delete them) before the release, or they cannot be saved. A duplicate NRIC means the customer cannot be edited until fixed. The known customer-ID pair (F-0340) can still be saved.

### 5.2 The version number

The version lives in `hearingclinic/__init__.py` and `package.json` on `develop`. **Only the deploy script changes it**, when you release. Rule: PATCH for bug fixes only (1.1.0 → 1.1.1), MINOR for new behaviour or rules (1.1.0 → 1.2.0), MAJOR when it needs a data migration or a new setup (1.x → 2.0.0). Show the current one:

```bash
grep __version__ hearingclinic/__init__.py
git tag --list 'v*' --sort=-v:refname | head -5
```

### 5.3 Set up production's build files (once, then check every time)

Edit on the production host in `~/docker/frappe_docker` (the folder with `compose.custom.yaml`). Keep a copy first:

```bash
cd ~/docker/frappe_docker
mkdir -p backups/pre-release && cp apps.json compose.custom.yaml upgrade-customapp.sh backups/pre-release/
```

`apps.json` must read exactly like this (ERPNext pinned to the tag, no WhatsApp apps, the app from branch `production`):

```json
[
  {
    "url": "https://github.com/frappe/erpnext.git",
    "branch": "v15.129.3"
  },
  {
    "url": "https://github.com/hearingclinictech-source/hearingclinic.git",
    "branch": "production"
  }
]
```

Check it:

```bash
python3 -m json.tool apps.json > /dev/null && echo "valid json"
git ls-remote --tags https://github.com/frappe/erpnext.git v15.129.3
```

The `frontend` service in `compose.custom.yaml` needs this line first in its `environment:` block. Without it the live connection (`/socket.io`) answers 403 behind the TLS proxy, and staff see no notifications or live updates:

```yaml
      TRUST_UPSTREAM_FORWARDED_PROTO: "on"
```

Check it:

```bash
grep -n "TRUST_UPSTREAM_FORWARDED_PROTO" compose.custom.yaml
```

Compare `upgrade-customapp.sh` with the one on staging. They should do the same: build with `--no-cache`, `down`, `up -d --force-recreate`, `migrate`, `bench build --app hearingclinic`, `clear-cache`, `clear-website-cache`, `down`, `up -d`. The project name is `frappe` on both hosts (`docker compose -p frappe ps` lists the services).

`.env` on production has `ERPNEXT_VERSION=v15.84.0`. Ignore it: with a container build the value has no effect.

### 5.4 Prepare the code (on your PC)

You must be on a clean `develop`, pushed. The script asks for the version and a commit message. It writes the version into `develop`, copies `develop` onto the `production` branch, tags `v<version>` and pushes branch and tag. **It does not touch any server.**

```bash
git status --short
./deploy_to_production.sh
```

Answer the two prompts (for example `1.2.0` and `release 1.2.0: warranty extension rules`). Check the result:

```bash
git fetch origin --tags
git log origin/production --oneline -1
git tag --list 'v*' --sort=-v:refname | head -3
git branch --show-current
```

You are back on `develop`. If `.env` files are untracked or ignored, the script leaves them alone.

### 5.5 Back up production and tag the old image

On the production host:

```bash
cd ~/docker/frappe_docker
docker tag custom:15 custom:15-pre-release
docker exec frappe-backend-1 bench --site crm.myhearingclinic.org backup --with-files
mkdir -p backups/pre-release
CID=$(docker compose -p frappe -f compose.custom.yaml ps -q backend)
B=/home/frappe/frappe-bench/sites/crm.myhearingclinic.org/private/backups
LATEST=$(docker exec "$CID" bash -c "ls -1t $B/*-database.sql.gz | head -1 | sed 's#.*/##; s#-database.sql.gz##'")
for f in database.sql.gz site_config_backup.json files.tar private-files.tar; do
  docker cp "$CID:$B/$LATEST-$f" backups/pre-release/
done
gzip -t backups/pre-release/*-database.sql.gz && zcat backups/pre-release/*-database.sql.gz | tail -2
ls -lh backups/pre-release/
```

Use a better folder name than `pre-release` if you keep several (for example `pre-1.2.0`). The last lines must read `-- Dump completed on ...`. Copy the folder off the server too (to your PC or another host) before you go on.

### 5.6 Upgrade production

On the production host, in `tmux`:

```bash
cd ~/docker/frappe_docker
tmux new -s upgrade
bash upgrade-customapp.sh 2>&1 | tee ~/upgrade.log
```

It builds the image from GitHub (`production` branch, ERPNext tag), migrates the data, builds the assets and restarts. Expect 5 to 10 minutes of downtime plus the migration time (the jump from the old Frappe/ERPNext versions to 15.131.1 / 15.129.3 is the big one; staging rehearsed it). **Do not set `mute_emails` or disable the scheduler on production.**

### 5.7 Check production

```bash
docker compose -p frappe -f compose.custom.yaml exec -T backend bench version
docker compose -p frappe -f compose.custom.yaml ps
docker compose -p frappe -f compose.custom.yaml exec -T backend bench --site crm.myhearingclinic.org doctor
docker compose -p frappe -f compose.custom.yaml exec -T backend grep -c mute_emails sites/crm.myhearingclinic.org/site_config.json
```

- `bench version`: hearingclinic = the new version, frappe 15.131.1, erpnext 15.129.3, **no WhatsApp apps**.
- `ps`: all services `Up`, with new "created" times.
- `doctor`: the scheduler is enabled and workers are running.
- `mute_emails` must **not** appear (count 0).

Then, in a browser:

- [ ] Log in; open a customer, a Sales Invoice and a Maintenance Schedule.
- [ ] Notifications work (bell icon updates; no 403 for `/socket.io` in the browser's network tab).
- [ ] Do a hard refresh (`Ctrl+Shift+R`) on every staff PC; tell staff.
- [ ] A normal sale works without being saved: open "New Sales Invoice" and "New Delivery Note" and leave them.
- [ ] Check the Error Log list for new entries for 15 minutes.

Do not run the E2E tests against production. They create invoices and customers.

### 5.8 Roll production back

Use this only if the new version does not work and cannot be fixed quickly. It brings back the old image and the old data (everything entered since the backup is lost, so decide fast):

```bash
cd ~/docker/frappe_docker
docker tag custom:15-pre-release custom:15
docker compose -f compose.custom.yaml -p frappe up -d --force-recreate
CID=$(docker compose -p frappe -f compose.custom.yaml ps -q backend)
B=/home/frappe/frappe-bench/sites/crm.myhearingclinic.org/private/backups
docker exec "$CID" mkdir -p $B/pre
docker cp backups/pre-release/. "$CID:$B/pre/"
PW=$(docker inspect frappe-db-1 --format '{{range .Config.Env}}{{println .}}{{end}}' | sed -n 's/^MYSQL_ROOT_PASSWORD=//p')
docker compose -p frappe -f compose.custom.yaml exec -T backend bash -c "bench --site crm.myhearingclinic.org --force restore $B/pre/*-database.sql.gz --db-root-password '$PW'"
docker compose -p frappe -f compose.custom.yaml exec -T backend bench --site crm.myhearingclinic.org clear-cache
```

The `production` branch and the tag on GitHub stay; fix forward with a new release.

## 6. Troubleshooting

| Symptom | Cause and fix |
|---|---|
| Browser test ends at `/login?#login`, or `page.waitForURL` times out | The session was lost or the page was too slow. Test against the container address, not `localhost:8000` (2.2). Nothing else may touch the site during the run. |
| `Cannot set properties of undefined (setting 'weight_per_unit')` | A screen script ran while the row was rebuilt (slow site). Rerun the spec on a quiet site. |
| `Execution context was destroyed` | The page reloaded during a step; same cause. |
| Many tests skipped after one failure | The specs of a file run in order. Fix or rerun the first failing test. |
| `bench version` on dev shows an old hearingclinic version | The dev app copy is stale. Copy the changed files, or `__init__.py` too (2.3). |
| `xmlrunner` missing when reporting backend tests | Container was rebuilt: install `unittest-xml-reporting` (2.7). |
| QA Studio reporting says 401 | The API key in `.env.qastudio` is wrong or expired. |
| Staging login returns 401 | Password in `.env` differs from staging's. Set it again (3.4). |
| `/socket.io` answers 403 | `TRUST_UPSTREAM_FORWARDED_PROTO: "on"` is missing in the compose file (5.3). |
| `migrate` fails on `Sales Invoice-value_add_card-link_filters` | Old format of the property setter. The patch `remove_value_add_card_link_filters` fixes it; check that the app code is current (build with `--no-cache`). |
| `migrate` fails on POS Profile write-off accounts | An older app version is running. Build from the current branch. |
| Restore says `Access denied` | Use the root password from the database container (4.3), not a guessed one. |
| After a restore, encrypted settings fail ("Encryption key is invalid") | Copy `encryption_key` from the backup's `site_config_backup.json` with `bench set-config encryption_key '<value>'`. Staging does not need these settings (mail is muted). |
| Site shows "does not exist" after a restore | The site name and `FRAPPE_SITE_NAME_HEADER` (`crm.myhearingclinic.org`) must match; check the frontend environment. |
| A Delivery Note cannot be submitted: "Serial number missing" | Intended: every hearing aid needs a serial number. |
| "A warranty extension cannot be added to a Delivery Note" | Intended: sell it with "Create Warranty Extension" on the customer's Maintenance Schedule. |
| "A warranty extension needs its device serial numbers and start date" | Intended: an extension invoice without them would create no visits. Use the button. |
| Email account "needs reauthorization" (Gmail OAuth) | Not a deployment problem. The OAuth connection needs `access_type=offline` and `prompt=consent` in the Connected App; authorize again from the Email Account. |

## 7. Reference

- **Versions on staging and the target for production:** Frappe 15.131.1, ERPNext 15.129.3, MariaDB 11.8.
- **Image names:** `custom:15` runs; `custom:15-pre-<release>` is the rollback.
- **Scripts in the repo:** `deploy_to_production.sh` (release the code), `run-tests-qastudio.sh` and `run-backend-tests-qastudio.sh` (tests and reports), `scripts/test_site/*` (dev test site), `scripts/sync_qastudio_classification.py`, `scripts/qastudio_run_info.sh`.
- **Scripts on the servers (not in the repo):** `upgrade-customapp.sh` (build, migrate, restart), `compose.custom.yaml`, `apps.json`.
- **Test counts and use cases:** [TEST_OVERVIEW.md](TEST_OVERVIEW.md).
