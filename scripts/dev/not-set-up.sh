#!/bin/sh
# Stands in for a command every project must provide and this one has not set up yet.
# Usage: not-set-up.sh <command name>. Replace the script in package.json with the real command.
echo "pnpm ${1:-<command>} is not set up yet, see TEMPLATE.md" >&2
exit 1
