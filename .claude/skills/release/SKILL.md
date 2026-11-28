---
name: release
description: Release Tandem - bumps the version, writes release notes into a draft GitHub release, then pushes the tag so CI builds Linux, Windows and macOS and publishes them (installed apps auto-update from it). Usage: /release <patch|minor|major|x.y.z>
user_invocable: true
---

# /release

The same flow as Sai's `/release`: the notes go into a draft release **before** the
tag is pushed, so CI's electron-builder uploads into a release that already has them.
`.github/workflows/release.yml` does the builds, signing and publishing.

## Usage

```
/release patch
/release minor
/release 0.1.0      # an exact version (e.g. the first release)
```

## Steps

### 1. Validate

1. `git status --porcelain` must be empty, else abort: "Working tree is dirty. Commit or stash changes first."
2. `git branch --show-current` must be `main`, else abort: "Must be on the main branch to release."
3. `git pull --ff-only`; stop if it fails.

### 2. Test

`npm run typecheck && npm test`. If anything fails, stop and show the output.

### 3. Version

- `patch` / `minor` / `major`: bump from `package.json`'s version, or from the newest
  `v*` tag if that is higher.
- `x.y.z`: use it as given; refuse if the tag `v<x.y.z>` already exists (locally or on
  `origin`).
- `npm version <new> --no-git-tag-version --allow-same-version` (updates the lockfile too).
  Tell the user the old and new version.

### 4. Release notes

1. Previous release: `git describe --tags --abbrev=0 --match 'v[0-9]*'` (none → the root commit).
2. `git log <prev>..HEAD --pretty=format:"%h %s%n%b"`.
3. Write the notes **for people using the app**: what they can now do, and what got
   fixed. Group under `## What's New` and `## Bug Fixes` (omit empty sections). Skip
   internal changes (CI, refactors, tests, docs, release plumbing). No commit hashes.
4. Keep the owner's real name out (use `darkharasho`), and never mention the code-signing
   publisher. Grep the notes for the name before going on.

### 5. Commit and tag

```bash
git add package.json package-lock.json
git commit -m "release: v<NEW>"
git tag v<NEW>
git push            # the commit only, NOT the tag yet
```

### 6. Draft release, then the tag

```bash
gh release create v<NEW> --draft --target main --title "v<NEW>" --notes-file - <<'NOTES'
<RELEASE NOTES>
NOTES
gh release view v<NEW> --json body --jq '.body | length'   # must not be 0
git push origin v<NEW>
```

`--target main` is required because the tag isn't on the remote yet. If the body length
is 0, fix the notes before pushing the tag.

### 7. Watch CI

Show a live watcher card with `sai_watch_github_run` (load it via ToolSearch if it's
deferred): `{ owner: "darkharasho", repo: "tandem", branch: "v<NEW>", workflow: "release.yml" }`.
Fall back to `gh run list --workflow=release.yml --limit=1 --json url --jq '.[0].url'`.

CI then tests, builds the Linux AppImage, the signed Windows installer and the macOS
dmg/zip (signed and notarized when the Apple secrets are set), and publishes the draft
as the latest release once every build passed. Installed copies pick it up with their
next update check.

## Recovery

- `gh release create` failed: the tag isn't pushed, nothing is published. Fix it, then push the tag.
- A build failed: the release stays a draft. Fix, delete the draft and the tag
  (`gh release delete v<NEW> --cleanup-tag`, `git tag -d v<NEW>`), bump to a new patch
  version and release again, or re-run the failed jobs if the cause was transient.
