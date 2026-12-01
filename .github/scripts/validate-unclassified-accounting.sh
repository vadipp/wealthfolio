#!/bin/sh
# Runs only inside the disposable non-root CI worker, with synthetic fixtures.
set -eu
[ "$(id -u)" != 0 ]
[ "$(cat /sys/fs/cgroup/memory.max)" = 6442450944 ]
[ "$(cat /sys/fs/cgroup/memory.high)" = 5368709120 ]
[ "$(cat /sys/fs/cgroup/memory.swap.max)" = 0 ]
[ "$(cat /sys/fs/cgroup/pids.max)" = 512 ]
[ "$(cat /sys/fs/cgroup/cpu.max)" = '200000 100000' ]
cargo fmt --all -- --check
cargo test --locked -p wealthfolio-portfolio-engine
cargo test --locked -p wealthfolio-core unclassified --lib
cargo test --locked -p wealthfolio-core portfolio::holdings --lib
cargo test --locked -p wealthfolio-storage-sqlite portfolio::snapshot --lib
mkdir -p dist
printf '%s\n' '<!DOCTYPE html><html></html>' > dist/index.html
cargo check --locked -p wealthfolio-app -p wealthfolio-server
cargo clippy --locked -p wealthfolio-portfolio-engine -p wealthfolio-core -p wealthfolio-storage-sqlite -p wealthfolio-app -p wealthfolio-server --all-targets --all-features -- -D warnings
cargo build --locked --release -p wealthfolio-server
cd /cache/target/release
sha256sum wealthfolio-server > wealthfolio-server.sha256
