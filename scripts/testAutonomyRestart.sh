#!/bin/sh
# Run with sh scripts/nasHeavy.sh sh scripts/testAutonomyRestart.sh
set -eu
bin=$(pg_config --bindir)
dir=$(mktemp -d /tmp/lh-autonomy-XXXXXXXX)
export AUTONOMY_TEST_SOCKET="$dir" TEST_SERVER_DB=0
cleanup() {
  if [ -f "$dir/data/postmaster.pid" ]; then
    "$bin/pg_ctl" -D "$dir/data" -m fast -w stop || return 1
  fi
  rm -rf -- "$dir"
}
trap cleanup EXIT
"$bin/initdb" -U autonomy_fixture -A trust --no-locale -E UTF8 -D "$dir/data" >/dev/null
start_fixture() {
  "$bin/pg_ctl" -D "$dir/data" -o "-h '' -k $dir -p 57546 -c shared_buffers=16MB" -l "$dir/fixture.log" -w start
}
start_fixture
# Minimal foreign-key and access-control fixtures. PGlite covers the complete schema.
"$bin/psql" -X -v ON_ERROR_STOP=1 -h "$dir" -p 57546 -U autonomy_fixture postgres <<'SQL'
create table users(id text primary key);
create table workspaces(id text primary key);
create table workspace_members(user_id text,workspace_id text,deleted_at timestamp);
create table channel_members(user_id text,channel_id text,status text);
create table agents(id text primary key,user_id text,workspace_id text,is_deleted boolean);
create table topics(like agents including all);
create table agent_operations(id text,parent_operation_id text,user_id text,workspace_id text,topic_id text,agent_id text,status text,updated_at timestamp);
create table agent_interventions(operation_id text,user_id text,workspace_id text,status text,interaction_kind text);
insert into users values ('u');
insert into agents values ('a','u');
insert into topics values ('t','u');
\i packages/database/migrations/9002_autonomy.sql
SQL
run_phase() {
  AUTONOMY_TEST_PHASE=$1 bunx vitest run --project server apps/server/src/services/autonomy/__tests__/restart.db.test.ts --maxWorkers=1
}
run_phase seed
"$bin/pg_ctl" -D "$dir/data" -m fast -w stop
start_fixture
run_phase recover
