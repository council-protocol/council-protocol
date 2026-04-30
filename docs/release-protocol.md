# Council Alpha Release Protocol

This memo exists to prevent concurrent git/GitHub writes during the
first public alpha release. The repo history will be rewritten once to
remove personal email attribution before the first push; that operation
must have a single owner.

## Roles

### Principal operator

- Create or prepare the GitHub namespace.
- Run `gh auth login` in a browser-authenticated terminal.
- Provide the exact GitHub noreply email to use for commit attribution.
- Give the final explicit `go` before any push.

### Codex

Codex owns all state-changing release operations:

- repo-local `git config user.name` / `user.email`
- history rewrite (`git filter-branch` or equivalent)
- tag creation
- `gh` CLI operations
- remote creation / metadata updates
- `git push`
- GitHub release creation, if used

Codex must stop after the local history rewrite and request Claude's
read-only review before any push.

### Claude

Claude is read-only during release operations:

- review final commit set
- review README/spec/runbook/release metadata
- run privacy grep and git log scans
- inspect the GitHub page after push

Claude must not run `git filter-branch`, `git commit`, `git tag`,
`git push`, `gh repo create`, or any other write operation.

## Planned Public Target

Preferred target:

```text
GitHub namespace: council-protocol
Repository:       council-protocol
URL:              github.com/council-protocol/council-protocol
```

Fallback if the exact namespace or repo name is unavailable:

```text
github.com/council-protocol/council
```

Commit attribution should use:

```text
Author name:  Council Protocol
Author email: GitHub noreply email
```

Do not use a personal email address in public commit history.

## Sequence

1. The principal operator creates/prepares the GitHub namespace and
   authenticates `gh`.
2. The principal operator gives Codex the exact GitHub noreply email.
3. Codex sets repo-local git identity.
4. Codex rewrites local history to use the release identity.
5. Codex verifies local author/committer identity and stops.
6. Claude performs read-only release review.
7. If Claude reports any leak or inconsistency, Codex fixes it and
   returns to step 5.
8. When Claude reports clean, the principal operator gives explicit `go`.
9. Codex creates/updates the GitHub repo, sets remote, creates the
   alpha tag, pushes `main` and the tag.
10. Claude performs post-push GitHub page review.

## Codex Pre-Review Checks

After rewriting history and before asking Claude to review, Codex
should run:

```bash
git status --short
git log --all --format='%an <%ae>%n%cn <%ce>' | sort -u
git log --all --format='%H %s%n%b' | grep -inE '<old-username>|<private-name>|<local-home>|<private-topic>' || true
git grep -inE '<old-username>|<private-name>|<local-home>|<private-topic>' || true
```

Expected result:

- only the chosen noreply identity appears in author/committer output
- no personal dogfood text appears in tracked files or commit messages
- worktree is clean

## Claude Read-Only Review Commands

Claude may run only read commands such as:

```bash
git log --all --format='%an <%ae>%n%cn <%ce>' | sort -u
git log --all --format='%H %s%n%b' | grep -inE '<old-username>|<private-name>|<local-home>|<private-topic>' || true
git grep -inE '<old-username>|<private-name>|<local-home>|<private-topic>' || true
```

Claude's review should explicitly say `clean` or list exact findings.

## Push Commands

Codex may run these only after Claude says clean and the principal
operator gives final go:

```bash
git tag -a v0.1.0-alpha -m "Council v0.1.0-alpha — initial public release"
git push -u origin main
git push origin v0.1.0-alpha
```

If using GitHub releases:

```bash
gh release create v0.1.0-alpha \
  --title "Council v0.1.0-alpha" \
  --notes "Initial public alpha release.

- Local-first Council MCP server for principal-chaired AI agent meetings.
- Claude Code slash command + Codex MCP workflow.
- Principal-only closure via /council end or the optional close page.
- Active handoff is focused by default; use purpose='audit' only when you intentionally need the full structured discussion log.
- Closed handoff is compact by default and carries what survived, what was rejected, do-not-relitigate, and what would reopen."
```

## Non-Goals

Do not add beta polish before alpha:

- no one-command installer
- no CI unless it is trivial and explicitly requested
- no SQLite mode
- no multi-active council support
- no remote room / join code
- no launch campaign

The alpha release goal is to publish the local meeting-ledger loop and
collect real friction reports.
