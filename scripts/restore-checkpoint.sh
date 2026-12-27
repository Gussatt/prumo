#!/usr/bin/env bash
set -euo pipefail

REPO_ROOT="/home/antigravity/Gussatt/prumo"
WORKTREE_ROOT="/home/antigravity/Gussatt/prumo-worktrees"
TAG="${1:-checkpoint/pre-feature-loop-r2}"

echo "Restoring Prumo to deterministic checkpoint: ${TAG}..."

if ! git -C "${REPO_ROOT}" rev-parse --verify "${TAG}" >/dev/null 2>&1; then
  echo "Error: tag '${TAG}' not found in ${REPO_ROOT}." >&2
  exit 1
fi

# 1. Remove all worktrees under WORKTREE_ROOT
if [ -d "${WORKTREE_ROOT}" ]; then
  for wt in "${WORKTREE_ROOT}"/*; do
    if [ -e "${wt}" ]; then
      echo "Removing worktree: ${wt}"
      rm -f "${wt}/node_modules" || true
      git -C "${REPO_ROOT}" worktree remove --force "${wt}" 2>/dev/null || rm -rf "${wt}"
    fi
  done
  rmdir "${WORKTREE_ROOT}" 2>/dev/null || true
fi

# 2. Prune stale worktree metadata
git -C "${REPO_ROOT}" worktree prune

# 3. Reset main branch cleanly to the checkpoint tag
git -C "${REPO_ROOT}" checkout main
git -C "${REPO_ROOT}" reset --hard "${TAG}"

# 4. Delete all feat/* branches created by the autonomous loop
while IFS= read -r branch; do
  [ -z "${branch}" ] && continue
  echo "Deleting branch: ${branch}"
  git -C "${REPO_ROOT}" branch -D "${branch}"
done < <(git -C "${REPO_ROOT}" branch --list "feat/*" | sed 's/^[* ]*//')

CHECKPOINT_SHA="$(git -C "${REPO_ROOT}" rev-parse --short HEAD)"
echo "Done. Repository restored to ${TAG} (${CHECKPOINT_SHA})."
