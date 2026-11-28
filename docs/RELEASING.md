# Releasing Tandem

A `v*` tag builds Linux (AppImage) and Windows (signed NSIS installer) and publishes
them to a GitHub release.

1. Bump `version` in `package.json` (and `npm install` to update the lockfile).
2. Add a `## v<version>` section to `RELEASE_NOTES.md`. It becomes the release text.
3. Commit, then tag and push: `git tag v<version> && git push origin v<version>`.

`.github/workflows/release.yml` then:

- checks the tag matches `package.json` and that the notes have a section for it, then
  typechecks and runs the tests;
- creates a draft release, and each platform build uploads into it;
- verifies the Windows installer's signature is `Valid` (printing only the status);
- fills in the notes and publishes the draft only if every build passed.

## Windows signing

Signed with Azure Artifact Signing (account `darkharasho-signing`, profile
`public-trust`). The workflow passes the signing options to electron-builder on the
command line; nothing about the certificate is in `package.json`. Repo secrets:

| Secret | Set with |
| --- | --- |
| `AZURE_TENANT_ID`, `AZURE_CLIENT_ID`, `AZURE_CLIENT_SECRET` | `~/.claude/templates/windows-signing/set-azure-signing-secrets.sh tandem` |
| `AZURE_PUBLISHER_NAME` | `gh secret set AZURE_PUBLISHER_NAME -R darkharasho/tandem` (the certificate's publisher) |

Keep the publisher name out of release notes, commits and logs.

## Local builds

`npm run dist` builds an unsigned package for this platform into `release/`.

## The Claude Code binary

The agent SDK runs Claude Code from a platform package
(`@anthropic-ai/claude-agent-sdk-<platform>-<arch>`, an optional dependency installed
by `npm ci` on the build machine, so each platform builds its own). Electron can't
spawn a binary inside `app.asar`, so those packages are listed in `asarUnpack`, and
packaged builds hand the SDK the `app.asar.unpacked` path
(`electron/services/agent/claudeBinary.ts`).
