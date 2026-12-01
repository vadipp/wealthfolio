#!/bin/bash
# Runs only inside the disposable non-root CI worker, with synthetic fixtures.
set -euo pipefail
[ "$(id -u)" != 0 ]
[ "$(cat /sys/fs/cgroup/memory.max)" = 6442450944 ]
[ "$(cat /sys/fs/cgroup/memory.high)" = 5368709120 ]
[ "$(cat /sys/fs/cgroup/memory.swap.max)" = 0 ]
[ "$(cat /sys/fs/cgroup/pids.max)" = 512 ]
[ "$(cat /sys/fs/cgroup/cpu.max)" = '200000 100000' ]
# Public CI contains application source and synthetic fixtures only. Surface a
# bounded compiler diagnostic as a check annotation even without log access.
check() {
    local task_log task_result task_tail
    task_log=$(mktemp)
    if "$@" >"$task_log" 2>&1; then
        cat "$task_log"
        rm -f "$task_log"
    else
        task_result=$?
        cat "$task_log"
        task_tail=$(tail -n 80 "$task_log")
        task_tail=${task_tail//'%'/'%25'}
        task_tail=${task_tail//$'\r'/'%0D'}
        task_tail=${task_tail//$'\n'/'%0A'}
        printf '::error title=Accounting validation::%s\n' "$task_tail"
        rm -f "$task_log"
        return "$task_result"
    fi
}
check cargo fmt --all -- --check
check cargo test --locked -p wealthfolio-portfolio-engine
check cargo test --locked -p wealthfolio-core unclassified --lib
check cargo test --locked -p wealthfolio-core portfolio::holdings --lib
check cargo test --locked -p wealthfolio-storage-sqlite portfolio::snapshot --lib
mkdir -p dist
printf '%s\n' '<!DOCTYPE html><html></html>' > dist/index.html
check cargo check --locked -p wealthfolio-app -p wealthfolio-server
check cargo clippy --locked -p wealthfolio-portfolio-engine -p wealthfolio-core -p wealthfolio-storage-sqlite -p wealthfolio-connect -p wealthfolio-app -p wealthfolio-server --all-targets --all-features -- -D warnings
check cargo build --locked --release -p wealthfolio-server
cd /cache/target/release
sha256sum wealthfolio-server > wealthfolio-server.sha256
