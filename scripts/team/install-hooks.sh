#!/bin/sh
# Switches on the repo's git guard (.githooks/pre-push: no direct pushes to main).
# Run by `pnpm install` through the "prepare" script. Never fails the install.
# Idempotent. Does nothing without git or outside a git work tree (Docker builds and CI copy
# the source without .git). Leaves a different core.hooksPath alone.
# Touches only `core.hooksPath` in the repo's shared git config; a relative path resolves from
# each worktree's own root, so every worktree uses its own tracked .githooks/.

command -v git >/dev/null 2>&1 || exit 0
git rev-parse --is-inside-work-tree >/dev/null 2>&1 || exit 0

current=$(git config --get core.hooksPath 2>/dev/null || true)
if [ -z "$current" ]; then
  if git config core.hooksPath .githooks 2>/dev/null; then
    echo "Installed the repo's git guard (direct pushes to main are blocked)."
  fi
elif [ "$current" != ".githooks" ]; then
  echo "This clone already uses its own git hooks folder, so the repo's push guard is off. To add it, copy .githooks/pre-push into that folder."
fi
exit 0
