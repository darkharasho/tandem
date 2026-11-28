# Releasing Tandem

Releases work like Sai's: run `/release <patch|minor|major|x.y.z>` in Claude Code on
`main` (`.claude/skills/release/SKILL.md`). It bumps the version, writes the notes into
a draft GitHub release, then pushes the `v<version>` tag.

`.github/workflows/release.yml` then:

- checks the tag matches `package.json`, typechecks and runs the tests;
- builds Linux (AppImage), Windows (NSIS installer, signed) and macOS (dmg + zip) and
  uploads each into the release, with the `latest*.yml` files auto-update reads;
- verifies the Windows installer's signature is `Valid` (printing only the status);
- publishes the draft as the latest release only if every build passed. A release with
  no notes falls back to GitHub's generated notes.

## Auto-updates

Packaged apps check the latest GitHub release 5 seconds after launch and every 4 hours
(`electron/services/updater.ts`, electron-updater). Updates download in the background;
the title bar then offers **Restart**, or the update installs on the next quit.

- Linux: only the AppImage updates. Tandem swaps the AppImage itself (sha512-verified,
  atomic rename, `.bak` kept) and relaunches it (`appImageRelaunch.ts`, from Sai).
- Windows: the NSIS installer, which electron-updater checks is signed by the same publisher.
- macOS: needs a signed build (Squirrel.Mac refuses unsigned updates).

## Signing

The certificates carry the owner's real name. Keep it out of the repo, release notes
and logs: the workflow masks it (from `AZURE_PUBLISHER_NAME`) in every build job.

**Windows** — Azure Artifact Signing (account `darkharasho-signing`, profile
`public-trust`). The workflow passes the options on the command line, so nothing about
the certificate is in `package.json`.

| Secret | Set with |
| --- | --- |
| `AZURE_TENANT_ID`, `AZURE_CLIENT_ID`, `AZURE_CLIENT_SECRET` | `~/.claude/templates/windows-signing/set-azure-signing-secrets.sh tandem` |
| `AZURE_PUBLISHER_NAME` | `gh secret set AZURE_PUBLISHER_NAME -R darkharasho/tandem` (the certificate's publisher) |

**macOS** — Developer ID signing and notarization, the same secrets as Sai:
`CSC_LINK` (base64 .p12), `CSC_KEY_PASSWORD`, `APPLE_ID`, `APPLE_APP_SPECIFIC_PASSWORD`,
`APPLE_TEAM_ID`. Without `CSC_LINK` and `APPLE_ID` the build is ad-hoc signed instead:
it runs after "Open Anyway", but won't auto-update.

The macOS build is Apple Silicon only (`macos-latest` is arm64, and the Claude Code
binary is per-architecture).

## Local builds

`npm run dist` builds an unsigned package for this platform into `release/`.

## The Claude Code binary

The agent SDK runs Claude Code from a platform package
(`@anthropic-ai/claude-agent-sdk-<platform>-<arch>`, an optional dependency installed
by `npm ci` on the build machine, so each platform builds its own). Electron can't
spawn a binary inside `app.asar`, so those packages are listed in `asarUnpack`, and
packaged builds hand the SDK the `app.asar.unpacked` path
(`electron/services/agent/claudeBinary.ts`).
