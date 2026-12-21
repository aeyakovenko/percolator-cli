#!/usr/bin/env bash
# DEVNET ONLY. chain.sh new|ctl: the group C chain on ONE funder, serially: the kit regression (regress.sh), then t22p.
D=$(cd "$(dirname "$0")" && pwd); L=$1
"$D/regress.sh" "$L"
"$D/regress.sh" "$L" t22p
