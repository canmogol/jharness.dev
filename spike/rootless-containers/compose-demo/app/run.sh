#!/bin/sh
# The demo app: waits for Postgres by its service name, writes a row, tries the internet directly.
until pg_isready -q -h db -U postgres; do sleep 1; done
psql -h db -U postgres -c "create table if not exists hits (at timestamptz default now(), who text)" -c "insert into hits (who) values ('app')"
wget -q -T5 -O /dev/null https://example.com/ && echo "app: direct internet OPEN" || echo "app: direct internet blocked"
nc -z -w3 1.1.1.1 443 && echo "app: direct tcp OPEN" || echo "app: direct tcp blocked"
echo "app: done"; sleep 3600
