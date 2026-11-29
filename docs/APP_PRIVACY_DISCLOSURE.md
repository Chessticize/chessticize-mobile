# App Store Privacy Disclosure

This document records the App Store Connect privacy answers for Chessticize
Mobile 2.0. Re-audit these answers before every App Store submission, especially
after changing sync, accounts, telemetry, crash reporting, remote packs, or
cloud analysis.

## App Privacy Questionnaire

Recommended App Store Connect answer for 2.0:

- Data collection: **Data Not Collected**
- Tracking: **No**
- Privacy policy URL:
  `https://github.com/Chessticize/chessticize-mobile/blob/main/docs/PRIVACY_POLICY.md`

Rationale:

- The app has no accounts, ads, analytics SDK, tracking SDK, or remote telemetry.
- Puzzle data, Stockfish, and the Maia-2 policy model are bundled with the app.
- Sprint history, puzzle attempts, ratings, review queue state, imported games,
  extracted game puzzles, linked public usernames, Play with Maia games and
  ratings, settings, and reminder preferences are stored locally on device so
  offline practice, Game Review, and Maia play work without a network connection.
- iCloud Sync defaults on and can be turned off by the user. When enabled, it
  stores incremental progress records (puzzle ratings, history, review queue,
  runs, imported games, extracted game puzzles, linked public usernames, Play
  with Maia ratings, and selected preferences) in the user's private iCloud
  account through Apple's CloudKit service. Device-local settings such as sync
  enablement and language stay local on each device. Chessticize does not
  operate a sync server, does not receive this data, and does not use it for
  tracking or analytics.
- The user can explicitly prepare a local support diagnostics package containing
  a consistent local progress database snapshot, a private CloudKit progress
  snapshot when available, and bounded diagnostic metadata. Chessticize does not
  upload or receive this package automatically; the user controls any handoff
  through the iOS Share Sheet. This user-controlled on-device processing does not
  change the `Data Not Collected` answer.
- The user can also optionally link a public Chess.com
  (`https://api.chess.com/pub/...`) or Lichess (`https://lichess.org/api/...`)
  username to fetch public games directly from that service, or import local
  `.pgn` files/text entirely offline. After linking a username, the user can
  refresh manually, and while auto-refresh is enabled, opening Games or
  returning to it can also fetch newer games (auto-refresh can be turned off
  anytime in Settings). Remote imports use direct, read-only HTTPS requests with
  `credentials: "omit"` (no cookies, no password or OAuth tokens, no device
  identifiers, no background polling while closed, and zero Chessticize servers
  or telemetry). Imported games are stored and analyzed on device and, when
  iCloud Sync is enabled (on by default, off anytime in Settings), are also
  stored in the user's private CloudKit database; Chessticize never receives
  them.
- Stockfish Game Review/analysis and Maia-2 inference (difficulty ratings and
  Play with Maia) run on device.
- Review reminders are local notifications and do not use a push notification
  server.
- Development builds can connect to local Metro tooling; release builds must not
  depend on Metro or a Chessticize server for practice.

If a future release adds a Chessticize-operated backend, remote packs, accounts,
telemetry, or crash reporting, this answer must be updated before submission.

## iOS Privacy Manifest

The app target includes `apps/mobile/ios/ChessticizeMobile/PrivacyInfo.xcprivacy`
with:

- `NSPrivacyTracking = false`
- empty `NSPrivacyCollectedDataTypes`
- required-reason API entries currently needed by React Native and SQLite
  dependencies:
  - `NSPrivacyAccessedAPICategoryFileTimestamp` reason `C617.1`
  - `NSPrivacyAccessedAPICategoryUserDefaults` reason `CA92.1`
  - `NSPrivacyAccessedAPICategorySystemBootTime` reason `35F9.1`

Run the iOS build after dependency changes because CocoaPods can aggregate
additional privacy manifest reasons from pods.

## Export Compliance

`apps/mobile/ios/ChessticizeMobile/Info.plist` sets
`ITSAppUsesNonExemptEncryption` to `false`.

The 2.0 app does not implement custom encryption and relies only on standard
operating-system HTTPS/TLS for optional user-triggered read-only public game
imports from Chess.com and Lichess; offline practice, local history, local
review queue, PGN import, on-device Stockfish Game Review, and Play with Maia
do not require network access.

## Release Gate

Before submission:

1. Build the release app from the public tagged source commit.
2. Confirm the release app can start and run a sprint in airplane mode.
3. Confirm the test-only puzzle source switch is hidden in the release build.
4. Search the release diff for new SDKs, network clients, telemetry, accounts,
   cloud sync, crash reporting, or permission prompts.
5. Confirm iCloud Sync still uses only the app's private CloudKit container and
   does not introduce a Chessticize-operated data collection path.
6. Confirm support diagnostics are prepared only after explicit user action,
   exclude account credentials and hardware identifiers, and are handed off only
   through the user-controlled iOS Share Sheet.
7. Re-run the privacy regression test:

   ```sh
   pnpm --filter ChessticizeMobile test -- iosPrivacy.test.js
   ```
