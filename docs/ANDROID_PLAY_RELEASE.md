# Android Play Release Candidate

This runbook builds and audits the current production-upload-signed Android App
Bundle. Builds 1 through 4 remain immutable audit records. Version code 1 was
uploaded to Play before a later protected source-publication workflow defect was
fixed. Version code 2 produced a valid signed candidate, but exact-tag Android
validation found a stale adaptive E2E dependency on a deliberately removed
public control. Version code 3 fixed that stale UI dependency, but exact-tag API
24 validation exposed a launch/package-manager state race in the evidence
harness. Version code 4 became the published Android 1.1 release. Version code 5
stopped before the AAB build because a generic doctor checked an emulator-only
runtime library. Version code 6 completed the Android 1.2 release operation for
the current Play track: corresponding source, Play delivery, owner
physical-device smoke under the former policy, and the Play-signed GitHub APK
mirror are complete. Version code 7 is the Android 1.2.1 ordinary-delta release
currently in Play review with corresponding source and the Play-signed GitHub
binary release published. Version code 8 completed the Android 1.3 source,
signed-candidate, Play-generated APK, and GitHub mirror path. Version code 9 is
the immutable Android 1.3.1 release submitted to Closed testing with its public
corresponding source and Play-signed GitHub APK mirror complete. Version code 10
is the immutable Android 1.3.2 release submitted to Closed testing with
corresponding source and the Play-signed GitHub APK mirror complete. Version
code 11 is the source-published Android 1.3.3 candidate retained while the
upload-key reset is pending. Version code 12 is the source-published Android
1.3.4 candidate retained for the same reason. Version code 13 is the immutable
RC1 source identity that was invalidated before signing or Play upload. Version
code 14 completed the Android 1.3.5 source, signed-candidate, Play-generated APK,
and GitHub mirror path. Version code 15 completed the Android 1.4 source,
signed-candidate, Production, Play-generated APK, and GitHub mirror path.
Version code 16 completed the Android 1.4.1 source, signed-candidate,
Play-generated APK, and GitHub mirror path. Version code 17 is the immutable
Android 1.4.2 candidate in Google Play Production review with corresponding
source published; its Play-generated APK mirror is still pending. Version code
18 is the immutable Android 1.5.0 candidate submitted to Google Play Production
review with corresponding source published; its Play-generated APK mirror is
still pending. Version code 19 is the immutable Android 1.5.1 candidate
submitted to Google Play Production
review with corresponding source published; its Play-generated APK mirror is
still pending. Version code 20 is reserved for Android 1.5.2.
This runbook deliberately separates
repository-owned checks from owner-only Play Console evidence. Missing signing material,
protected-environment setup, or any console result is a blocker; never replace
it with a debug key, a scratch key, an emulator claim, or a hand-edited passing
JSON file.

The build-1 source-publication gate is complete. The public source release
[`android-v1.1.0-build-1`](https://github.com/Chessticize/chessticize-mobile/releases/tag/android-v1.1.0-build-1)
was published on 2026-07-19 and retains this immutable audit evidence:

- annotated tag target: `2c4c17a53773db407dc0f865d912976188235708`;
- protected source-publication workflow run:
  [`29703293904`](https://github.com/Chessticize/chessticize-mobile/actions/runs/29703293904);
- retained source-publication artifact: ID `8447113926`, name
  `android-source-publication-29703293904`, archive SHA-256
  `cf07dc2d83d0b6ba2d5d402f95d6a957fa68c28d88d9f4fda45bbcc716b3e872`;
- public `android-source-manifest.json` asset: ID `482719712`, SHA-256
  `77c3d891ba1dda1fe17b2b385b20efa96a49634ae4226a720d0c07f2d78162a7`.

Do not move the build-1 tag, rebuild its AAB, replace either artifact, or reuse
version code 1.

Build 2 is an immutable failed-validation candidate and was never distributed:

- annotated tag: `android-v1.1.0-build-2`, targeting
  `585ad836d7a01d3969f5aeb5e9af976956850e97`;
- successful protected candidate workflow run:
  [`29704109543`](https://github.com/Chessticize/chessticize-mobile/actions/runs/29704109543);
- retained candidate artifact: ID `8447504169`, name
  `android-signed-release-candidate-585ad836d7a01d3969f5aeb5e9af976956850e97`,
  archive SHA-256
  `6b9c07b67743b4599366704de6e417d792a871ab7ee08ea2205803c52edf6935`;
- signed AAB: 440,335,589 bytes, SHA-256
  `3923be1602d7518255efca6d09799d5ed09cdf86fe11d678951ba3a2bf6adcad`;
- source manifest SHA-256
  `d81fe076b6493cfdfc1fd314ce8196f953938a966aa2019140e31b14d01d39f7`;
- exact-tag Android matrix run:
  [`29704116081`](https://github.com/Chessticize/chessticize-mobile/actions/runs/29704116081),
  which completed 7/8 jobs successfully; only adaptive public UI failed because
  the E2E still waited for `session-accessible-moves-open` after that control
  was intentionally removed.

No build-2 source release was created and its AAB was not uploaded to Play. Do
not move or reuse its tag, artifact, or version code, and do not resume its
legacy publication phases.

Build 3 is also an immutable failed-validation candidate and was never
distributed:

- annotated tag: `android-v1.1.0-build-3`, targeting
  `925d3d763008af102eb732797693dee0552cee71`;
- successful protected candidate workflow run:
  [`29705924044`](https://github.com/Chessticize/chessticize-mobile/actions/runs/29705924044);
- retained candidate artifact: ID `8448037753`, archive SHA-256
  `74f259c9f0175ca5cd374f09f408ca1a6a33df0219ecad7473910880f0618ab6`;
- signed AAB: 440,335,573 bytes, SHA-256
  `87924938fd0994436e3a3421f08f58679cae7ddeddeb3eebd7ba056b651de791`;
- source manifest SHA-256
  `96d3ac5ed2d4774e07c5702a26e5107b247699a32699006a90de35fd76f5d0fe`;
- exact-tag Android matrix run:
  [`29705924909`](https://github.com/Chessticize/chessticize-mobile/actions/runs/29705924909),
  whose API 24 backup-policy job
  [`88244129794`](https://github.com/Chessticize/chessticize-mobile/actions/runs/29705924909/job/88244129794)
  failed because the installed package still reported `stopped=true` and
  `notLaunched=true` when `bmgr backupnow` ran, so Android returned the
  framework-level `Backup is not allowed` before the fail-closed BackupAgent
  policy could execute;
- exact-tag iOS workflow run:
  [`29705926506`](https://github.com/Chessticize/chessticize-mobile/actions/runs/29705926506),
  which passed Mobile JS plus the complete `flows` and `practice` suites.

The API 24 evidence contract still requires the exact single `Transport
rejected package` result and does not accept `Backup is not allowed`. No build-3 source release was created and its AAB was not uploaded to Play. Do not
move or reuse its tag, artifact, or version code, and do not resume its source
or binary publication phases.

Build 4 is the immutable published Android 1.1 release:

- annotated tag: `android-v1.1.0-build-4`, targeting
  `b6c604eec716cff02355fd931ba246317f3bbb9e`;
- successful protected candidate workflow run:
  [`29707311997`](https://github.com/Chessticize/chessticize-mobile/actions/runs/29707311997);
- public corresponding-source release:
  [`android-v1.1.0-build-4`](https://github.com/Chessticize/chessticize-mobile/releases/tag/android-v1.1.0-build-4);
- Play-generated universal APK SHA-256:
  `c53265becfdfcef2f3579f5cd1903a196d9ebab66e2a143ef66623af5c8f6a3d`.

Do not move the build-4 tag, rebuild its AAB, replace its public artifacts, or
reuse version code 4.

Build 5 is an immutable failed candidate and was never distributed:

- annotated tag: `android-v1.2.0-build-5`, targeting
  `f4c5c589309ab6c1fbd1e89227da26000ba7b5e9`;
- failed protected candidate workflow run:
  [`30065085901`](https://github.com/Chessticize/chessticize-mobile/actions/runs/30065085901);
- the generic Android doctor stopped on missing emulator-only `libpulse.so.0`
  before Gradle built an AAB.

No build-5 GitHub source Release or Play upload was created. Do not move or
reuse its tag or version code.

Build 6 is the immutable Android 1.2 release for the current Play track:

- annotated tag: `android-v1.2.0-build-6`, targeting
  `9526eb1da16d043dcfbbdb2a903e927d1056f799`;
- protected candidate workflow run:
  [`30065810499`](https://github.com/Chessticize/chessticize-mobile/actions/runs/30065810499);
- retained candidate artifact: ID `8586432221`;
- signed AAB: 440,381,305 bytes, SHA-256
  `af6ce299eaed4ce9c826378ec90c605bc0928e52261df9ee40ebee0e3a23e0ed`;
- source-publication recovery run:
  [`30066568119`](https://github.com/Chessticize/chessticize-mobile/actions/runs/30066568119);
- public corresponding-source release:
  [`android-v1.2.0-build-6`](https://github.com/Chessticize/chessticize-mobile/releases/tag/android-v1.2.0-build-6);
- public source-manifest SHA-256:
  `20882c243f53ba5962c18a3557463e04c2b0394e7c40bb224e714d42fdf906d7`;
- Play Closed testing Alpha submission passed Play quick checks, and the owner
  installed the Play-delivered `1.2` build `6` on a physical device and
  confirmed the required smoke on 2026-07-24. Recheck the live Console before
  relying on a later review, promotion, or Production state;
- successful APK-mirror workflow run:
  [`30118284864`](https://github.com/Chessticize/chessticize-mobile/actions/runs/30118284864);
- Play-signed universal APK: 359,752,647 bytes, SHA-256
  `dc7e7f77ffd06ce7b4c109ca2a731e7575b1fe056201b2a667de4ee4e49f2746`,
  asset ID `488711898`;
- Play app-signing certificate SHA-256:
  `318a4453d4052c90364d3abfe376dce9c06a04ab70db7ce1d5d43ba995cff900`;
- checksum asset ID `488711885`, SHA-256
  `8c42960d31b5f674fc4541c2b60560cbe02539128eb40ae587b9e22b0c305cac`;
- retained receipt:
  `android-apk-mirror-9526eb1da16d043dcfbbdb2a903e927d1056f799`,
  recording phase `play-apk-mirrored` and the exact source, AAB, Play download,
  signer, release, and public-asset identities.

Do not move the build-6 tag, rebuild its AAB, replace its public source
manifest or mirrored assets, or reuse version code 6. The public Release has
exactly the required source manifest, Play-signed APK, and checksum.

Build 7 is the Android 1.2.1 ordinary-delta GitHub binary release:

- annotated tag: `android-v1.2.1-build-7`, targeting
  `9028826447330d67ab4c34f64a3fb7d1b5b05229`;
- primary user-visible change: keep Practice, History, Review, and new Run
  startup responsive with large puzzle histories;
- validation scope: exact-head fast checks plus the protected signed-candidate
  and corresponding-source job; no physical-device gate;
- protected candidate workflow run:
  [`30123127230`](https://github.com/Chessticize/chessticize-mobile/actions/runs/30123127230);
- signed AAB SHA-256:
  `1267e260d0a77bddc11475aefb2a8dbc926347395793ca4e36db3ed9048e3f11`;
- public corresponding-source release:
  [`android-v1.2.1-build-7`](https://github.com/Chessticize/chessticize-mobile/releases/tag/android-v1.2.1-build-7);
- public source-manifest SHA-256:
  `f06491e90802fd38d4598fbe5dcf6e651ad6d9b8c029415d837b6e24f505139d`;
- successful APK-mirror workflow run:
  [`30126025819`](https://github.com/Chessticize/chessticize-mobile/actions/runs/30126025819);
- Play-signed universal APK: 359,785,415 bytes, SHA-256
  `ce756d365d42d8714a1841233dddcfb388c80dbb59e1c3a08d86f8509521afe9`,
  asset ID `488818447`;
- Play app-signing certificate SHA-256:
  `318a4453d4052c90364d3abfe376dce9c06a04ab70db7ce1d5d43ba995cff900`;
- checksum asset ID `488818430`, SHA-256
  `c0c7fbcd1df6e90ec3052874f2e32eea67ae45e5d015d62bbe5ed21b75089327`;
- retained receipt artifact ID `8609270415`, named
  `android-apk-mirror-9028826447330d67ab4c34f64a3fb7d1b5b05229`;
- current state: GitHub binary publication is complete with exactly the source
  manifest, Play-signed APK, and checksum. Closed testing Alpha build
  `7 (1.2.1)` was last observed in Play review; track review continues
  independently and must not be reported as published until the Console says so.

Build 8 is the immutable Android 1.3 GitHub binary release:

- annotated tag: `android-v1.3.0-build-8`, targeting
  `ef01d57dfb56507e664ca3d30ca02caf7ee9a4c2`;
- primary user-visible changes: Tactical Profiles and focused Practice Runs,
  configurable puzzle timing with clearer Sprint guidance and outcomes, and
  optional move sound and haptic feedback;
- validation scope: exact-head fast checks, the complete shared `flows` and
  `practice` suites, the applicable released-fixture migration and Android
  compatibility matrix, and the protected signed-candidate/source job;
- protected candidate workflow run:
  [`30327113087`](https://github.com/Chessticize/chessticize-mobile/actions/runs/30327113087);
- retained signed-candidate artifact: ID `8676306128`;
- signed AAB: 443,830,745 bytes, SHA-256
  `1dd6cc41fb16f264745853de5548920ec257c4033e9415b2c92b354e12bc0dff`;
- public corresponding-source release:
  [`android-v1.3.0-build-8`](https://github.com/Chessticize/chessticize-mobile/releases/tag/android-v1.3.0-build-8);
- public source-manifest SHA-256:
  `7d20cd235ef0f13e119c855e432036264ec4cca059b70e03bd8f139ce27f48c0`;
- successful APK-mirror workflow run:
  [`30329668716`](https://github.com/Chessticize/chessticize-mobile/actions/runs/30329668716);
- Play-signed universal APK: 363,340,916 bytes, SHA-256
  `29cbfb529a38e215cd7fc6763284618288031c624cbf65cce0e381eafe3bbea0`,
  asset ID `492299790`;
- Play app-signing certificate SHA-256:
  `318a4453d4052c90364d3abfe376dce9c06a04ab70db7ce1d5d43ba995cff900`;
- checksum asset ID `492299783`, SHA-256
  `6f13cf54459af94262bc8a6b7cfd94418c3f1491832227a738c2288bbbeb7cb6`;
- retained mirror receipt artifact: ID `8676909725`, named
  `android-apk-mirror-ef01d57dfb56507e664ca3d30ca02caf7ee9a4c2`;
- current state: corresponding source and GitHub binary publication are
  complete. Recheck the live Play track before reporting review or publication
  state.

Do not move the build-8 tag, rebuild its AAB, replace its public assets, or
reuse version code 8.

Build 9 is the immutable Android 1.3.1 release:

- annotated tag: `android-v1.3.1-build-9`, targeting
  `91c617a087716995812365d950ea727268e5a914`;
- primary user-visible changes: improve Training Focus with balanced results,
  Accuracy trends, and personal solve-time comparisons; fix a crash during
  deep Stockfish Analysis; and show History dates in the device's local
  calendar;
- validation scope: full native validation because the delta since the
  previous public source tag includes a storage migration and Stockfish native
  lifecycle repair;
- protected candidate workflow run:
  [`30513359957`](https://github.com/Chessticize/chessticize-mobile/actions/runs/30513359957);
- signed AAB: 443,868,568 bytes, SHA-256
  `d73f49e15328c715054119b87e0779a1441074a761d901f9d4be91ed6e72b762`;
- public source-manifest SHA-256:
  `00e6b1d2a4446eacd7b68217a083d32977802cc073f382e70a6ae1d027f59886`;
- public corresponding-source release:
  [`android-v1.3.1-build-9`](https://github.com/Chessticize/chessticize-mobile/releases/tag/android-v1.3.1-build-9);
- Play Closed testing / Alpha accepted the exact retained AAB as version code
  9 and passed quick checks; the last recorded authoritative state was
  `Your changes are now in review`;
- successful APK-mirror workflow run:
  [`30515227189`](https://github.com/Chessticize/chessticize-mobile/actions/runs/30515227189);
- Play-signed universal APK: 363,390,068 bytes, SHA-256
  `8446a2dcef43ab5efe84a03a2bd92d0a5cd59e6568beeda6075af21d26e37bb9`;
- Play app-signing certificate SHA-256:
  `318a4453d4052c90364d3abfe376dce9c06a04ab70db7ce1d5d43ba995cff900`.

Do not move the build-9 tag, rebuild its AAB, replace its public source manifest
or mirrored assets, or reuse version code 9. Refresh the live Play track before
reporting a later review or publication state.

Build 10 is the immutable Android 1.3.2 release:

- annotated tag: `android-v1.3.2-build-10`, targeting
  `d61999ed4fbc1cd64f1e89eb5302178d8d7d6345`;
- primary user-visible changes: reduce app size while retaining all 1.4 million
  bundled puzzles, and simplify the Home Review card by hiding zero and
  duplicate counts;
- bundled Core Pack: immutable `core-pack-v4`, 227,487,744 bytes, SHA-256
  `74a81e54729dd1f4f9adee375c728e22ac758d3211e2da81d3b5bd702380083b`;
- validation scope: full native validation because the accumulated delta
  includes the new bundled Core Pack plus global Android launch-fixture and
  shared Detox infrastructure changes;
- protected candidate workflow run:
  [`30597901912`](https://github.com/Chessticize/chessticize-mobile/actions/runs/30597901912);
- signed AAB: 337,464,192 bytes, SHA-256
  `f07f024542fcd26b19ee6dfdd355ba62543445823be2886cd272809f91681e81`;
- public corresponding-source release:
  [`android-v1.3.2-build-10`](https://github.com/Chessticize/chessticize-mobile/releases/tag/android-v1.3.2-build-10);
- public source-manifest SHA-256:
  `b5cca4eded2364a3629c3bc999b47ba097e098722e4241178f30efb28d6125fc`;
- Play Closed testing / Alpha accepted `10 (1.3.2)` and made it available to
  selected testers;
- successful APK-mirror workflow run:
  [`30600516055`](https://github.com/Chessticize/chessticize-mobile/actions/runs/30600516055);
- Play-signed universal APK: 256,975,988 bytes, SHA-256
  `167a2a1d1bc86737ea2344e934b268c2de7d606567382798ab12f49f09a31f41`;
- Play app-signing certificate SHA-256:
  `318a4453d4052c90364d3abfe376dce9c06a04ab70db7ce1d5d43ba995cff900`.

Do not move the build-10 tag, rebuild its AAB, replace its public source
manifest or mirrored assets, or reuse version code 10. Refresh the live Play
track before reporting a later review or publication state.

Build 11 is the retained Android 1.3.3 candidate:

- annotated tag: `android-v1.3.3-build-11`, targeting
  `d097eba49a0247ac1e31bb2f280b660321a903b5`;
- primary user-visible changes: fix completed-puzzle Replay reset and Analysis
  exit behavior, clarify Tactical Progress filters, and keep solved prompts
  stable across Sprint, Review, and Replay;
- bundled Core Pack: unchanged immutable `core-pack-v4`, 227,487,744 bytes,
  SHA-256
  `74a81e54729dd1f4f9adee375c728e22ac758d3211e2da81d3b5bd702380083b`;
- validation scope: full native validation because the accumulated delta
  spans multiple user journeys and includes shared Detox infrastructure
  changes;
- successful signed-candidate and corresponding-source run:
  [`30649284101`](https://github.com/Chessticize/chessticize-mobile/actions/runs/30649284101);
- signed AAB SHA-256:
  `d9cf7e8e58c5111af2227f64abf2f4406406e0827e0f05b68695c6c69cb9c172`;
- public corresponding-source release:
  [`android-v1.3.3-build-11`](https://github.com/Chessticize/chessticize-mobile/releases/tag/android-v1.3.3-build-11).

Build 11 was not uploaded to Play because the upload-key reset remained
pending. Its source tag, retained AAB, and source release are immutable.

Build 12 is the retained Android 1.3.4 candidate:

- annotated tag: `android-v1.3.4-build-12`, targeting
  `30398c0b7584733e3fcc0f0e8e67320a25db2be8`;
- primary user-visible change: keep Practice navigation readable in wide,
  compact windows and improve adaptive layouts at compact landscape sizes;
- bundled Core Pack: unchanged immutable `core-pack-v4`, 227,487,744 bytes,
  SHA-256
  `74a81e54729dd1f4f9adee375c728e22ac758d3211e2da81d3b5bd702380083b`;
- validation scope: exact-head fast checks plus the M1-built signed-artifact
  verification. No Android native or persistence boundary changed;
- signed AAB: 337,476,058 bytes, SHA-256
  `6aba906bfb7477491629a37c581067ab04581cf9c30515d74f0c9f98ee0bba27`;
- public corresponding-source release:
  [`android-v1.3.4-build-12`](https://github.com/Chessticize/chessticize-mobile/releases/tag/android-v1.3.4-build-12).

Build 12 was not uploaded to Play because the upload-key reset remained
pending. Its source tag, signed AAB, and source release are immutable.

Build 13 is the invalidated Android 1.3.5 RC1 source identity:

- annotated tag: `android-v1.3.5-build-13`, targeting
  `a9e15d82f43302786902541249eec25a02e43381`;
- primary user-visible change: keep the chessboard steady in Arrow Duel Replay
  and show follow-up guidance immediately after a wrong choice;
- bundled Core Pack: unchanged immutable `core-pack-v4`, 227,487,744 bytes,
  SHA-256
  `74a81e54729dd1f4f9adee375c728e22ac758d3211e2da81d3b5bd702380083b`;
- validation scope was exact-head fast checks plus protected signed-artifact
  verification because no Android native, persistence, dependency, or
  bundled-resource boundary had changed.

Build 13 was tagged, but no Android signed-candidate workflow was dispatched and
neither platform binary was uploaded or distributed. Its tag remains immutable
audit evidence and must not be moved or reused.

Build 14 is the immutable Android 1.3.5 release:

- annotated tag: `android-v1.3.5-build-14`, targeting
  `7e37352208d0b4e8ee2145fad6871ee4bd36a4a9`;
- primary user-visible changes: save the puzzle active when the Sprint clock
  reaches zero as Incomplete without counting it as a mistake, make Incomplete
  attempts easy to find and mark as Unclear in History, and keep Arrow Duel
  Replay guidance immediate without shifting the board;
- bundled Core Pack: unchanged immutable `core-pack-v4`, 227,487,744 bytes,
  SHA-256
  `74a81e54729dd1f4f9adee375c728e22ac758d3211e2da81d3b5bd702380083b`;
- validation scope: targeted persistence validation for the SQLite v15-to-v16
  migration plus exact-head fast checks and the protected signed-artifact/source
  job, including the released-fixture migration matrix and exact-candidate
  automated upgrade smoke;
- protected candidate workflow run:
  [`30758305282`](https://github.com/Chessticize/chessticize-mobile/actions/runs/30758305282);
- signed AAB: 337,467,541 bytes, SHA-256
  `4b056b412fb6751a0a8d1799f70eb78d5b015dc62d48e9a4be1ca03643ef015a`;
- public corresponding-source release:
  [`android-v1.3.5-build-14`](https://github.com/Chessticize/chessticize-mobile/releases/tag/android-v1.3.5-build-14);
- public source-manifest SHA-256:
  `64d534a21ff64624328a8ff2c34e4413ac804a51868478e59f712435b20dacbd`;
- successful APK-mirror workflow run:
  [`30761831439`](https://github.com/Chessticize/chessticize-mobile/actions/runs/30761831439);
- Play-signed universal APK: 256,992,372 bytes, SHA-256
  `1a19ac14c7be1fe24c15a613987935abd292a720070fd4037882ecb9824fa101`;
- Play app-signing certificate SHA-256:
  `318a4453d4052c90364d3abfe376dce9c06a04ab70db7ce1d5d43ba995cff900`.

Build 14 was submitted to Closed testing / Alpha and its GitHub binary mirror
is complete. The last recorded authoritative Play state was Changes in review;
refresh the live track before reporting a later publication state. Do not move
the tag, rebuild the AAB, replace its public artifacts, or reuse version code
14.

Build 15 is the immutable Android 1.4 release:

- annotated tag: `android-v1.4.0-build-15`, targeting
  `b86c36ef383e1abe91d606c8a10e5463ff8662f8`;
- primary user-visible changes: add the Arrow Duel opponent-reply challenge,
  improve saved-Run reordering and configuration, and retain all 1.4 million
  offline puzzles in the smaller Core Pack v5 database;
- bundled Core Pack: immutable `core-pack-v5`, 164,163,584 bytes, SHA-256
  `4f8726cd64c8e490708f9c6b7b411dad3736d5936c0493d71fd42bbe4404a811`;
- validation scope: full native validation because the accumulated delta spans
  SQLite schema v16-to-v19 migrations, a new bundled puzzle-pack encoding,
  shared native E2E inputs, multiple Arrow Duel journeys, and native Run pickup
  feedback;
- successful protected candidate workflow run:
  [`31024509560`](https://github.com/Chessticize/chessticize-mobile/actions/runs/31024509560);
- retained signed-candidate artifact: ID `8938496494`;
- signed AAB: 322,835,726 bytes, SHA-256
  `96d403bd004e2e7459d844f8755e0d295f73b52e2cd247c5de5ac4c07e547b08`;
- public corresponding-source release:
  [`android-v1.4.0-build-15`](https://github.com/Chessticize/chessticize-mobile/releases/tag/android-v1.4.0-build-15);
- public source-manifest SHA-256:
  `10012f284264b34bb5cd0ea789c605df628344130d0d95870c8a23e44e0c8fa4`;
- successful APK-mirror workflow run:
  [`31134899036`](https://github.com/Chessticize/chessticize-mobile/actions/runs/31134899036);
- Play-signed universal APK: 242,394,228 bytes, SHA-256
  `1f7387fbc1098515fec83f2e02161445839e127613afd2278098d01bb0dedbb5`,
  asset ID `504372991`;
- Play app-signing certificate SHA-256:
  `318a4453d4052c90364d3abfe376dce9c06a04ab70db7ce1d5d43ba995cff900`;
- retained mirror receipt artifact: ID `8977555196`, named
  `android-apk-mirror-b86c36ef383e1abe91d606c8a10e5463ff8662f8`;
- current state: Google Play Production is published, and the GitHub binary
  release is complete with exactly the source manifest, Play-signed APK, and
  checksum.

Do not move the build-15 tag, rebuild its AAB, replace its public artifacts, or
reuse version code 15.

Build 16 is the immutable Android 1.4.1 release:

- annotated tag: `android-v1.4.1-build-16`, targeting
  `e487c9f0adddd005f137b03733549cc46ca3acf3`;
- primary user-visible changes: bring today's due and completed puzzles
  together in a clearer Review screen, add a global Settings control for the
  Arrow Duel reply challenge, and reliably refresh the bundled offline puzzle
  pack after app updates;
- validation scope: full native validation because the accumulated delta spans
  SQLite migrations, shared navigation and Review journeys, Android native and
  release inputs, and the bundled puzzle-pack cache boundary. Run exact-head
  fast checks, both local shared suites, the released-fixture upgrade boundary,
  the applicable adaptive and tablet visual matrix, and the protected
  signed-artifact/source job;
- successful protected candidate workflow run:
  [`31406623278`](https://github.com/Chessticize/chessticize-mobile/actions/runs/31406623278);
- signed AAB: 322,871,149 bytes, SHA-256
  `1560067a855baf64df86afe8074e9ff3241e6a36f465a565c0a40c41726eb517`;
- public corresponding-source release:
  [`android-v1.4.1-build-16`](https://github.com/Chessticize/chessticize-mobile/releases/tag/android-v1.4.1-build-16);
- public source-manifest SHA-256:
  `58ffdf7845baf1fbc139e183799920fe77d610e6423d96f3726f7acdae078276`;
- successful APK-mirror workflow run:
  [`31409382422`](https://github.com/Chessticize/chessticize-mobile/actions/runs/31409382422);
- Play-signed universal APK: 242,476,151 bytes, SHA-256
  `baf45d9ab1e45317dbb4d4ab54873007fc028b9f3611d691c0e4694ced5a5969`;
- Play app-signing certificate SHA-256:
  `318a4453d4052c90364d3abfe376dce9c06a04ab70db7ce1d5d43ba995cff900`;
- current GitHub state: the binary release is complete with exactly the source
  manifest, Play-signed APK, and checksum.

Do not move the build-16 tag, rebuild its AAB, replace its public artifacts, or
reuse version code 16. Refresh the live Play track before reporting its current
store publication state.

Build 17 is the immutable Android 1.4.2 candidate in review:

- annotated tag: `android-v1.4.2-build-17`, targeting
  `5eb4c321dfa92cdb918a06e5fdfecf6764506406`;
- successful protected candidate workflow run:
  [`31549881028`](https://github.com/Chessticize/chessticize-mobile/actions/runs/31549881028);
- retained signed-candidate artifact: ID `9124141876`;
- signed AAB: 321,165,089 bytes, SHA-256
  `1e19508c032856df776de59a57c1be46ec1866d95c911cd10af1c957c1d6c7d6`;
- public corresponding-source release:
  [`android-v1.4.2-build-17`](https://github.com/Chessticize/chessticize-mobile/releases/tag/android-v1.4.2-build-17);
- public source-manifest SHA-256:
  `a146d5d2f5c2a45767f081c75ab269830b2ea0f538fff86007f327b21d2d2405`;
- Google Play Production reports release `17 (1.4.2)` as **In review**; and
- no Play-generated APK or GitHub APK mirror exists yet.

Do not move the build-17 tag, rebuild its AAB, replace its public source
manifest, or reuse version code 17. Retry only the idempotent APK mirror after
Play exposes the generated artifact.

Build 18 is the immutable Android 1.5.0 candidate in Google Play Production
review:

- annotated tag: `android-v1.5.0-build-18`, targeting
  `1136ca4c7101a24f715577cc86a8e587118240b5`;
- successful protected candidate workflow run:
  [`31597924716`](https://github.com/Chessticize/chessticize-mobile/actions/runs/31597924716);
- retained signed-candidate artifact: ID `9142320504`;
- signed AAB: 321,180,446 bytes, SHA-256
  `7d735ddcbdfec35f0280033058590d9089dd3f6554f06185e564fc2adeab82b4`;
- public corresponding-source release:
  [`android-v1.5.0-build-18`](https://github.com/Chessticize/chessticize-mobile/releases/tag/android-v1.5.0-build-18);
- public source-manifest asset: ID `511578928`, SHA-256
  `d51717e75d2ddc4f4013d0a160b29a91da3b6090adcea40bb68eec83aec4df2b`;
- Google Play Production reports release `18 (1.5.0)` as submitted for full
  rollout with changes in review; and
- no Play-generated APK or GitHub APK mirror exists yet.

Do not move the build-18 tag, rebuild its AAB, replace its public source
manifest, or reuse version code 18. Retry only the idempotent APK mirror after
Play exposes the generated artifact.

Build 19 is the immutable Android 1.5.1 candidate in Google Play Production
review:

- annotated tag: `android-v1.5.1-build-19`, targeting
  `69e378722815fac02b06e5f1f109401e075a0d05`;
- successful protected candidate workflow run:
  [`31825970637`](https://github.com/Chessticize/chessticize-mobile/actions/runs/31825970637);
- retained signed-candidate artifact: ID `9229168024`;
- signed AAB: 321,180,066 bytes, SHA-256
  `f4b8ff6ade8b3bd66411c3432e65c1508cffe3e405d38e897a8b99776d5601b4`;
- public corresponding-source release:
  [`android-v1.5.1-build-19`](https://github.com/Chessticize/chessticize-mobile/releases/tag/android-v1.5.1-build-19);
- public source-manifest asset: ID `514733478`, SHA-256
  `5ac034e86576886c1d0e23a394012d13867784b1cf61e43a8908eec765cb0269`;
- Google Play Production reports release `19 (1.5.1)` as submitted for full
  rollout with changes in review; and
- no Play-generated APK or GitHub APK mirror exists yet.

Do not move the build-19 tag, rebuild its AAB, replace its public source
manifest, or reuse version code 19. Retry only the idempotent APK mirror after
Play exposes the generated artifact.

Build 20 is the proposed Android 1.5.2 candidate identity. It has no annotated
source tag, signed AAB, corresponding-source Release, Play upload, or APK
mirror until the 1.5.2 release branch is frozen, its build-specific note is
approved, and the protected candidate/source workflow succeeds.

## Android 1.6.1 candidate preparation

Android 1.6.1 uses version code 23 and adds Google Play rating invitations from
PR #723. Reuse its focused native and public-UI milestone evidence; packaging,
signing, R8, ABI/alignment, and source identity are checked against the new
signed candidate. Actual Play rating-sheet appearance remains unverified in
the unsigned-in test emulator. No AAB, Play submission, or mirror is implied by
this preparation record; observe those states from the release workflows and
Play before reporting them complete.

## Android 1.6.3 candidate preparation

Android 1.6.3 build 25 relaxes in-app review prompt eligibility (including unrated Sprints, high-accuracy Focused Runs, and strong Survival runs, with a 1-second settle delay and 30-day cooldown) and fixes mid-Sprint backgrounding cancelling later review prompts. This is a bounded JS/TS logic delta with no native bridge or schema changes; reuse applicable earlier native evidence and verify the new signed artifact and source identity.

## Android 1.7.0 candidate preparation

Android 1.7.0 build 26 adds full 9-language localization (with localized Android notification channels, `ACTION_LOCALE_CHANGED` refresh, and per-app locale configuration), customizable Light and Dark board color schemes plus classic chess piece sets, reorganized Settings, and a localized Third-Party Notices link in Settings About. Because Android native resources and the notification-channel module changed, verify the Android build, resource packaging, third-party notices, and source identity on this candidate before submission.

## Android 2.0.0 candidate preparation

Build 27 (`android-v2.0.0-build-27`, commit `b540f27125fb621a4c098892882736790d27d149`, workflow run [`46217696191`](https://github.com/Chessticize/chessticize-mobile/actions/runs/46217696191)) is an immutable failed-validation candidate and was never distributed or uploaded to Play: `Verify exact signed artifact` failed because `com.microsoft.onnxruntime:onnxruntime-android:1.20.0` packaged a 4 KB ELF LOAD-aligned `libonnxruntime4j_jni.so`. Do not move or reuse its tag or version code.

Build 28 (`android-v2.0.0-build-28`, commit `cecd662fc2653f383f5af52d027a762d08e3fd27`, workflow run [`46219958249`](https://github.com/Chessticize/chessticize-mobile/actions/runs/46219958249)) is an immutable failed-build candidate and was never distributed or uploaded to Play: `:app:signReleaseBundle` ran out of Gradle JVM heap/metaspace under `-Xmx2048m -XX:MaxMetaspaceSize=512m`. Do not move or reuse its tag or version code.

Android 2.0.0 build 29 raises Gradle's JVM budget (`-Xmx4096m -XX:MaxMetaspaceSize=1024m`) on top of `onnxruntime-android:1.22.0` (16 KB ELF LOAD alignment on both `arm64-v8a` and `x86_64`, `minSdkVersion=24`) and ships Games Hub, offline Stockfish Game Review with "Why?" refutations, personal My Game Puzzles extraction, Play with Maia (Early preview) backed by bundled ONNX Maia-2 INT8 inference, Core Pack v6 Arrow Duel ratings, SQLite migrations through schema v36, Android foreground-service background batch analysis with localized notification channels, optional Chess.com/Lichess public game imports (`android.permission.INTERNET`, audited by `mobile-data-egress-audit`), calibrated Beta-Binomial in-game blindspot detection, and configurable premoves. Verify the protected production-signed AAB, R8 optimization, 16 KB alignment, packaged GPL/third-party notices, and exact source identity on this candidate before Play submission.

## Android 2.1.0 candidate preparation

Android 2.1.0 build 30 upgrades on-device Stockfish analysis to multi-core threads (auto-tuned per device), adds paginated Games browsing for 1,000+ imported games, tightens personal puzzle extraction while removing the 2-per-game cap, adds quick Opening Puzzles filtering and a clearer Analysis pill with default engine arrows in Game Review, introduces Opening Repertoire (Early preview) in Games, and includes full-app responsive layout and 9-language localization fixes. Verify the protected production-signed AAB, R8 optimization, 16 KB alignment, packaged GPL/third-party notices, and exact source identity on this candidate before Play submission.

## Android 2.1.1 candidate preparation

Android 2.1.1 build 31 adds tap-to-reveal Best move in Game Review Key Moments, sharpens game-turning personal puzzle extraction with faster Pass-2 analysis, Lichess accuracy and clock diagnosis fixes, and puzzle preservation across re-analysis, upgrades Opening Repertoire Phase 2 diagnosis and triage (SQLite schema v41), and improves Games refresh. Verify the protected production-signed AAB, R8 optimization, 16 KB alignment, packaged GPL/third-party notices, and exact source identity on this candidate before Play submission.

## Android 2.1.2 candidate preparation

Android 2.1.2 build 32 improves Game Review, opening identification and personal puzzle quality. App rating requests wait for sustained practice or study. A pending Play request is cancelled when the user leaves the result. Verify the protected signed AAB, R8 report, source manifest and native review coordinator before submission.

## Android 2.1.3 candidate preparation

Android 2.1.3 build 33 adds Indonesian (`id`), Russian (`ru`), and Ukrainian (`uk`) in-app localizations (12 languages total with East Slavic pluralization) and improves difficulty ratings for personal Arrow Duel and deferred-tail game puzzles. iOS remains at 2.1.2 (build 3) and will ship these languages with the next feature release. Verify the protected production-signed AAB, R8 report, and exact source identity before Play submission.

## Canonical identity

- Application ID: `com.chessticize.mobile`
- Public version: `apps/mobile/release-version.json` (`2.1.3`)
- Android version code: `apps/mobile/release-version.json` (`33`)
- iOS build number: `apps/mobile/release-version.json` (`3`, independent from Android; iOS stays on `2.1.2`)
- Open-development target: `apps/mobile/development-version.json`
  (Debug/E2E only, independent of the Android store identity)
- Supported ABIs: `arm64-v8a`, `x86_64`
- Target SDK: API 36
- Required source tag before any Play track upload: `android-v2.1.3-build-33`

Android `versionCode` must increase for every later Play upload. This Android-only release keeps iOS on 2.1.2 build 3. Settings reads `versionName`
and `versionCode` from the installed Android artifact and the corresponding bundle
keys on iOS; no user-visible version fallback is hardcoded in JavaScript.
Prepare candidate identities only on the coordinated release branch and advance
the development target only on `main`, as defined by
`docs/RELEASE_VERSIONING.md`.

## Protected inputs

Create and protect the GitHub Environment `android-production` before running
the candidate workflow. Do not configure required reviewers; an allowed exact
source-tag dispatch should begin immediately. Keep the custom deployment-branch
policy so unrelated branches and tags cannot use the environment.
Configure these environment secrets; do not use repository-wide plaintext
variables and never commit the keystore or passwords:

- `ANDROID_RELEASE_KEYSTORE_BASE64`
- `ANDROID_RELEASE_STORE_PASSWORD`
- `ANDROID_RELEASE_KEY_ALIAS`
- `ANDROID_RELEASE_KEY_PASSWORD`
- `ANDROID_UPLOAD_CERT_SHA256`

The upload key must be the certificate registered with Play. Play's app-signing
key is a separate protected identity and its SHA-256 fingerprint is recorded
from Play Console, not inferred from the upload-signed AAB. Missing or partial
local signing configuration makes Gradle `bundleRelease` fail closed.

The post-Play APK mirror does not use these upload-signing secrets. Configure
the one-time Android Publisher authentication and public Play app-signing
fingerprint described in `docs/ANDROID_GITHUB_RELEASE.md`. The mirror creates a
short-lived access token automatically and requires no temporary operator
token. No temporary GitHub token is used.

## Build and repository audit

After a failed check, use focused failure recovery in
`docs/RELEASE_SOURCE_POLICY.md`. Reuse unaffected evidence and repeat only
invalidated checks; do not restart both platforms or full QA automatically.

1. Start from a clean exact candidate commit containing the canonical puzzle
   pack, Stockfish source and networks, license notices, lockfile, and approved
   `docs/releases/android-v<version>-build-<code>.md` created under
   `docs/RELEASE_NOTES.md`. Create and publish the annotated
   `android-v<version>-build-<code>` source tag before distributing the
   candidate through any Play testing track.
2. Record passing exact-head fast checks and the selected risk-scoped Android
   validation before dispatch. The protected candidate workflow deliberately
   does not repeat product tests or install, check, or run an emulator.
3. Dispatch `Mobile Android release candidate` on that exact ref. The workflow
   installs only the pinned SDK packages required for the AAB, runs the
   artifact-only build doctor, materializes the upload keystore only in runner
   temp, builds one R8-optimized signed AAB, verifies the merged R8
   configuration and non-empty mapping/resource-usage outputs, verifies every
   non-signature AAB entry is covered by exactly one approved JAR signer, and
   retains the AAB, R8 diagnostics, optimization report, and
   `android-source-manifest.json` for 30 days.
4. The verifier requires `com.chessticize.mobile`, the canonical version name
   and version code, only the two approved ABIs, `PAGE_ALIGNMENT_16K`, at least
   16 KB ELF LOAD alignment for every packaged `.so`, native debug symbols,
   and packaged GPL/source notices.
5. Retain the workflow URL, artifact ID, AAB SHA-256, byte size, largest AAB
   contributors, exact commit, and clean-worktree result. Do not rebuild after
   this step; every Play track and the Production draft must reference this
   exact AAB/version code.

The pinned verifier is:

```sh
CHESSTICIZE_ANDROID_UPLOAD_CERT_SHA256=<approved-upload-certificate> \
pnpm mobile:verify:android:release -- --artifact-only \
  --bundle apps/mobile/android/app/build/outputs/bundle/release/app-release.aab \
  --bundletool <verified-bundletool-1.18.3.jar> \
  --output apps/mobile/artifacts/android-release/android-source-manifest.json
```

`--artifact-only` means only the repository and signed-AAB boundary passed. It
cannot produce a `play-ready` verdict and is not enough to close #186.

## Play and publication sequence

The candidate workflow publishes the exact corresponding source itself. Before
Play distribution, its public Release contains only
`android-source-manifest.json` and matches the annotated tag, commit,
application ID, version, version code, and AAB SHA-256. After Play processing
exposes the universal APK, the separate one-job mirror adds only that exact
Play-generated file and its SHA-256 checksum.

### Release completion states

Use these states in status reports and handoffs:

| State | Required evidence |
| --- | --- |
| Candidate ready | Retained verified AAB, annotated tag, and public source Release containing only the matching source manifest. |
| Play submitted | The same AAB/version code is saved or submitted to the intended track and all currently visible actionable Play errors are resolved. |
| APK available | Play has processed the AAB and the Generated APKs API exposes the Play-signed universal APK; track review may still be open. |
| GitHub binary published | The mirror workflow succeeds, the GitHub Release has exactly the source manifest, Play-signed APK, and checksum, and the mirror receipt is retained. |
| Play published | The intended track reports the version code as published. |

A source-only GitHub Release satisfies the corresponding-source requirement
before Play distribution, but it is not a complete GitHub binary release. Report
the mirror and Play track states independently until both are complete.

### Ordinary delta

For a bounded follow-up release:

For Android version `1.5.2` build `20`, release notes and this support document must
name the canonical source tag `android-v1.5.2-build-20` and the public source
repository `https://github.com/Chessticize/chessticize-mobile`. The evidence
must bind the annotated tag, commit, application ID, version, version code, and
AAB SHA-256 before Play distribution. A missing or lightweight public tag, a
different tag target, an unpublished or draft source Release, mismatched
manifest bytes, or incomplete source disclosure fails closed.

1. Upload the retained AAB from the successful candidate workflow to the chosen
   Play track; do not rebuild it locally. Copy the approved `Store copy` from
   the exact Android release-note file without paraphrasing. Require two or
   three Android-only bullets, at most 300 Unicode characters in total, and the
   direct link to this exact GitHub Release. Save the submitted metadata with
   the release evidence.
2. Run only the targeted CI simulator/emulator checks selected by
   `docs/ANDROID_VALIDATION.md` when the changed boundary requires them.
3. Resolve any new Play Console error or actionable warning for this artifact,
   then promote the same version code.
4. After Play processing exposes the version code's universal APK, dispatch
   `Publish Play-generated Android APK`. This required release
   finalizer downloads from Play, checks only package/version/signing identity
   and SHA-256, and appends the APK plus checksum to the existing source
   Release. It does not rebuild or repeat product validation.
5. Verify that the public Release has exactly the three expected assets and
   retain the workflow receipt described by `docs/ANDROID_GITHUB_RELEASE.md`.

Fast exact-head checks, the selected local simulator/emulator scope, and the
protected production-signed AAB/source job are the recurring release gates.
Physical-device testing is optional and never blocks Play submission or the
post-Play mirror. The mirror is a small required publication finalizer, not
another validation gate. A fresh full Detox matrix, unchanged listing review,
generated-package size catalog, and repeated account setup are not recurring
delta gates.

When only a host-side Android spec, selector, assertion, evidence collector, or
non-bundled fixture changes, use the local retained-APK procedure in
`docs/ANDROID_VALIDATION.md`. It proves the App-input digest and retained APK
bytes are unchanged and reruns only the affected target without Gradle. A
runtime, native/platform, native test-APK, dependency, build/release, or bundled
fixture/resource change is not test-only and requires a new build plus the
selected native scope.

### First launch and change-triggered gates

Complete or refresh the following only for first Production launch, when the
relevant declaration/configuration changed, or when Play flags a problem:

1. Developer identity/package verification, Play App Signing enrollment, and
   upload/app-signing certificate records.
2. Store listing, supported-device declaration, content rating, privacy policy,
   and Data safety answers.
3. Any Closed-testing tester/duration requirement shown by the live account.
4. The exact artifact's pre-launch report and applicable compatibility review.
5. Full Android suites, API 24/adaptive/backup evidence, automated
   migration/upgrade checks, or native artifact size analysis when their
   boundary changed.

Use `docs/android-play-owner-evidence.example.json` and the `play-ready` verifier
for the first-launch audit or another explicitly full release. It remains a
strict evidence collector; it is not required for every ordinary delta:

Before invoking the full verifier, generate the exact listing asset-set handoff
with the commands in `docs/ANDROID_PLAY_LISTING.md`. Copy the generated JSON
unchanged into
`artifacts.googlePlayListingAssetSet.assetSet`, add the retained handoff's
auditable evidence ID and HTTPS reference to its wrapper, and copy its
`assetSetDigest` into `console.storeListing.assetSetDigest`. Owner-evidence
schema version 4 fails closed unless that deterministic digest binds:

- the canonical `en-US` metadata contract;
- the checked-in Play icon and feature graphic;
- the owner-approved capture manifest and its self-built screenshot identity;
- the retained release source manifest and Play APK mirror evidence for the
  immutable candidate;
- the candidate signer, which must equal
  `signing.appSigningCertificateSha256`;
- the exact composition manifest, all six final phone PNG hashes, and canonical
  alt text; and
- the reviewed Play Console receipt and its evidence ID, HTTPS reference, and
  review time.

Do not type or reconstruct the digest manually. Re-run
`pnpm google-play:listing:verify` against the retained inputs before recording
the generated handoff in owner evidence.

```sh
CHESSTICIZE_ANDROID_UPLOAD_CERT_SHA256=<approved-upload-certificate> \
pnpm mobile:verify:android:release -- \
  --bundle <retained-app-release.aab> \
  --bundletool <verified-bundletool-1.18.3.jar> \
  --owner-evidence <completed-owner-evidence.json> \
  --output <protected-evidence-directory>/play-ready.json
```

Only `status: "play-ready"` proves that complete first-launch evidence contract.
For every release scope, never move the canonical tag, reuse a version code,
rebuild the retained AAB, or bypass the selected automated validation scope.

## Official requirements checked on 2026-07-17

- [Play App Signing](https://support.google.com/googleplay/android-developer/answer/9842756): the upload key signs the AAB; Play protects a distinct app-signing key and signs delivered APKs.
- [16 KB page sizes](https://developer.android.com/guide/practices/page-sizes): API 35+ Play submissions have required 16 KB support since 2025-11-01.
- [Native debug symbols](https://developer.android.com/build/include-native-symbols): `FULL` AAB symbols preserve function, file, and line information for Play native crash reports.
- [Android developer verification](https://developer.android.com/developer-verification/guides): account verification and package registration are console-owned evidence.
- [Play size limits](https://support.google.com/googleplay/android-developer/answer/9859152): verify the generated per-device compressed download size in Play, not only the raw AAB size.
