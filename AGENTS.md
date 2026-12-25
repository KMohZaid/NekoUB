# NekoUB Agent Instructions

Default branch: `react-native` · Android package ID: `dev.kmohzaid.nekoub`.

## Architecture & Verification Guardrails

- Keep `src/engine/`, `src/storage/`, and `src/plugins/` pure TypeScript with zero `react`, `react-native`, or `expo-*` imports so future CLI/Web/Desktop hosts can reuse the engine.
- Run `npm run typecheck && npm test` before every commit; all tests must pass.
- Keep secrets, `.env*`, keystores, passwords, bot tokens, and plaintext passphrases strictly out of git and docs.
- Offload signed release APK builds to GitHub Actions (`.github/workflows/android-release.yml`, manual `workflow_dispatch`) instead of building locally. Read `docs/RELEASE_GUIDE.md` when bumping versions, publishing releases, or updating `release-metadata/latest.json`.

## Commit Message Standards

Use Conventional Commits (`feat`, `fix`, `refactor`, `perf`, `test`, `ci`, `docs`, `chore`) with a clear scope:

```text
<type>(<scope>): <concise summary of the change>

- <what changed and why, in plain technical detail>
- <user-visible behavior, edge cases handled, or schema/config updates>
- <verification performed: tests added/updated, typecheck, CI build>
```

- Keep the subject line concise (<= 72 chars) and specific.
- Include a bulleted body on every non-trivial commit explaining **what** changed, **why** it changed, and **how** it was verified. Avoid vague one-liners like `fix bugs` or `update ui`.

## Changelog Writeup Standards (`CHANGELOG.md`)

`CHANGELOG.md` is read directly by users in **three places**: GitHub Releases, the Telegram release post, and the in-app **View Changelog** sheet (`release-metadata/latest.json`).

For every release:

1. Bump `app.json` (`expo.version` and `expo.android.versionCode` using `MMmmPP`, e.g., `3.0.1` -> `30001`) and `package.json` (`version`).
2. Add a matching `## [X.Y.Z] - YYYY-MM-DD` section at the top of `CHANGELOG.md`.
3. Write bullets that are **simple, clear, and detailed enough for everyday users**:
   - Lead with the user-facing benefit or fix in plain language, then explain where to find it or how it behaves.
   - Avoid raw internal file/class names as the main explanation (prefer *"Logs and Commands Handled count now stay saved across restarts and app updates instead of resetting to zero"* over *"Added SqliteTelemetryStore"*).
   - Cover every meaningful new feature, UI change, setting, and bug fix in that release so users know what changed without reading git commits.
   - Keep each bullet scannable (1–2 sentences) and free of raw HTML or broken markdown so it renders cleanly in GitHub, Telegram, and the mobile modal.
4. Keep the shared **"Use at Your Own Risk"** responsibility notice (`scripts/release-notice.mjs`) automatically included right below the changelog in all GitHub Release descriptions, Telegram release posts, and `release-metadata/latest.json` so users always see that they alone are responsible for any warning, ban, or account suspension from abusive use.
