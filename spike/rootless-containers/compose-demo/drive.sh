#!/bin/sh
# Runs inside the chain: compose up, wait for the host-side test, show state, compose down.
cd $HOME/ws/compose-demo
PC="podman-compose --podman-path $HOME/sess/inner-podman-full.sh"
$PC build 2>&1 | grep -v level= | tail -8
$PC up -d 2>&1 | grep -v level= | tail -15
for i in $(seq 120); do [ -f $HOME/ws/host-test-done ] && break; sleep 1; done
$PC ps 2>&1 | grep -v level=
$PC logs app 2>&1 | grep -v level= | tail -6
$HOME/sess/inner-podman-full.sh port compose-demo_db_1
$PC down 2>&1 | grep -v level= | tail -3
echo drive: finished
