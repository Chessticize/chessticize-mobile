# Chessticize Mobile Privacy Policy

Effective date: 2026-11-28

Chessticize Mobile is an offline-first chess training app. The current app does not
create Chessticize accounts, does not show ads, does not use analytics SDKs, and
does not send your training activity to Chessticize. Private platform-managed
copies and optional public game imports are described below.

## Data Collection

Chessticize Mobile does not collect data from the app.

Training data is stored locally on your device so the app can work offline. This
local data can include puzzle ratings, sprint history, puzzle attempts, review
queue state, imported games, extracted personal game puzzles, linked public
usernames, Play with Maia games and ratings, settings, and local notification
preferences. This data is not transmitted to Chessticize.

iCloud Sync defaults on and can be turned off in Settings. When enabled,
Chessticize Mobile stores incremental progress records in your
private iCloud account using Apple's CloudKit service so your Apple devices can
merge puzzle ratings, history, review queue state, runs, imported games and
extracted game puzzles, linked public usernames, Play with Maia ratings, and
selected preferences. Device-local preferences such as sync enablement and
language remain local to each device. Chessticize does not operate a sync server
and does not have a Chessticize account system for this data.

On iOS, Settings can prepare a support diagnostics package when you explicitly
request it. The package can contain a consistent snapshot of the app's local
progress database, a full read-only capture of current Progress V2 records from
your private CloudKit database when available, an optional legacy V1 snapshot
during migration, and diagnostic metadata such as app and iOS versions,
database health, sync status, timestamps, aggregate record counts, opaque token
fingerprints, and file checksums. It does not contain your Apple ID, iCloud
credentials, hardware identifiers, raw CloudKit change tokens, or the bundled
puzzle pack. Progress data can contain an app-generated sync ID needed to
reproduce merge behavior.

Chessticize does not upload or receive this package. After it is prepared, you
choose whether and where to send it through the iOS Share Sheet. The temporary
package is removed when the Share Sheet or diagnostics window closes. It is
also removed on the next app launch or after a one-hour lifetime while the app
remains running.

On Android, Android Progress Backup can copy the local progress database for
encrypted cloud restore or supported device-to-device transfer when those
features are available and enabled in Android settings. This operating-system
service is restore protection, not continuous synchronization. Chessticize does
not operate the backup service, does not receive this backup data, and does not
enable transfer between Android and iOS.

## Tracking

Chessticize Mobile does not track you across apps or websites owned by other
companies.

## Network Use

The current app is designed to work offline first. Bundled puzzles, local PGN
import, Stockfish analysis and Game Review, and Play with Maia (on-device
Maia-2) run on device without a network connection. iCloud Sync uses Apple's
iCloud and CloudKit network services only while it is enabled. Optional
user-triggered public game imports from Chess.com or Lichess use direct HTTPS
requests as described below. Development builds can connect to local developer
tooling, but release builds do not require Metro or a Chessticize server to
practice.

Preparing support diagnostics can contact Apple's CloudKit service to download
the latest private progress records. The package is not sent to Chessticize
unless you separately choose a destination that sends it to Chessticize.

Android Progress Backup may use Android or Google backup network services when
enabled in the device's system settings. The app does not operate that service
or add its own backup network connection.

### Optional Public Game Import

You can optionally import your own games for local analysis either by pasting
or loading `.pgn` files (100% offline) or by linking a public Chess.com or
Lichess username.

When you link a public username, your device requests public games directly from
Chess.com (`https://api.chess.com/pub/...`) or Lichess
(`https://lichess.org/api/...`) over read-only HTTPS. You can refresh manually,
and while auto-refresh is enabled, opening Games or returning to it can also
fetch newer games (you can turn auto-refresh off anytime in Settings). The app
sends no password, login token, cookies, or device identifiers, and does not
poll in the background while the app is closed. Chessticize does not operate a
proxy server and receives no telemetry from these requests. Chess.com or Lichess
receives only the requested public username and standard HTTPS request metadata
under their respective privacy policies. Imported games are stored and analyzed
on your device; on Apple devices with iCloud Sync enabled (on by default, off
anytime in Settings), imported games, their analysis, and personal puzzles are
also stored in your private iCloud database as described above and are never
sent to Chessticize.

## Store Ratings and Reviews

The app may invite you to rate it using the platform store's own review screen.
On Android, Google Play handles any star rating and review text you choose to
submit under its own terms and privacy rules. Submitted reviews can be public
on Google Play; reviews from a closed test track are shared privately with the
developer. You can delete a submitted review through your Google Play or Google
Account controls.

Chessticize checks invitation eligibility using local practice history and stores
the last request's app version and time locally. It does not send that practice
history to Google Play, and the review API does not tell the app whether you
submitted a rating or whether its review screen appeared.

## Notifications

If you enable review reminders, Chessticize Mobile schedules local notifications
on your device. There is no push notification server.

## Deleting Local Data

You can remove local app data by deleting Chessticize Mobile from your device.
Deleting the app removes the app's on-device storage, including local training
history, review queue state, settings, and locally cached progress.

Turning off iCloud Sync stops future sync attempts from the app. Data already
stored in iCloud is managed by your Apple ID and iCloud settings, and deleting
the app does not by itself delete existing iCloud records.

On Android, deleting the app removes its on-device storage, but Android may
retain an operating-system-managed backup according to the user's Android and
Google backup settings. A later installation or device transfer may restore
that progress database. Users manage that backup through Android settings.

## Contact

For privacy questions, email:

support@chessticize.com

You can also open an issue in the public repository:

https://github.com/Chessticize/chessticize-mobile
