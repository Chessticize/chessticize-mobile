# Landing Page

The public Chessticize website is a zero-cost static GitHub Pages site generated
from [`site/`](../site/). It uses no analytics, database, CDN, remote fonts, or
runtime JavaScript. The deployment workflow publishes that directory after a
change reaches `main`.

Public routes:

- Developer website: `https://chessticize.com/`
- Support: `https://chessticize.com/support/`
- Accessibility: `https://chessticize.com/accessibility/`
- Android install guide: `https://chessticize.com/android/`

The site is served from the custom domain `chessticize.com`. Once the custom
domain is set in the repository's Pages settings, the old
`https://chessticize.github.io/chessticize-mobile/...` URLs redirect
automatically to the same path on `chessticize.com`, so existing app, store, and
shared links keep working. The web app (`app.chessticize.com`) is live and
linked as "Play online" from the homepage header and footer, and from
`site/404.html`. The homepage hero install row keeps only App Store and Google
Play so it stays consistent with the "No ads or account" claim above it (the web
app requires an account).

A compact notice above the homepage hero links directly to the web app. Its
"Read the update" disclosure keeps the complete owner-written migration message
available but collapsed by default. The header and footer "Play online"
actions remain available independently of the disclosure.
The "Open the web app" button is also visible before expanding the message.

Pages use relative asset and link paths so they work from the domain root. Only
`404.html` needs root-absolute paths because it is served for any missing URL
at any depth. It references its stylesheet and icon at both `/` and the legacy
`/chessticize-mobile/` prefix, so it also renders during the transition on the
`github.io` project path.

## Preparing the 2.0 refresh

The landing page uses approved, sanitized native 2.0 captures across all nine
app locales (`en`, `zh-Hans`, `zh-Hant`, `ja`, `ko`, `es`, `de`, `fr`, `pt-BR`),
alongside the retained genuine iPhone Duo inner-display capture. The committed
WebP files are derivatives only: the original PNG captures stay in ignored
`scratch/` storage. `site/assets/marketing-assets.json` records each derivative,
its output hash, logical source collection, source hash, and capture commit.
It deliberately records no local absolute paths.

The current 2.0 capture collection showcases all six primary frames
(`game-review`, `games-hub`, `dark-arrow-duel`, `maia-play`, `practice-home`,
and `review`) plus iPad 13-inch landscape `game-review` across all nine locales,
alongside the retained genuine iPhone Duo inner-display capture (`b2ba55b8d8e1b443c82490b9e1508d733ecc9207`,
capture runner `2c0ce5e82c6ed67c608cfd5543120d7ab6d222d6`).

Every page includes a zero-JavaScript language picker (`<details class="locale-menu">`)
in the sticky header and a matching language switcher in the footer, linking
across all nine localized routes (`/` for English plus `/<locale>/` for the
eight localized routes) with matching `hreflang` metadata.

The six portrait iPhone captures share a CSS device frame with a black bezel,
screen corners clipped by the device frame, and a proportional Dynamic Island
inside the captured status-bar safe area. The hardware overlay does not change the source images
or their provenance hashes. iPad and Duo captures keep their separate frames.

## Updating the marketing images

The committed website images are web-sized derivatives of approved, sanitized
native captures. The raw capture PNGs and their manifests remain under the
ignored `scratch/` workspace and are not committed.

After generating and approving a new marketing set:

```sh
pnpm landing-page:assets -- \
  --source-root /absolute/path/to/site-2.0-captures/en \
  --localized-root /absolute/path/to/site-2.0-captures/localized
```

The source directory must contain:

- `iphone-6.9-inch-portrait/{game-review,games-hub,dark-arrow-duel,maia-play,practice-home,review}.png`;
- the matching six `ipad-13-inch-landscape/` captures;
- optional `--duo-source-root` containing `iphone-duo-inner-landscape/dark-arrow-duel.png` (or preserve the verified Duo derivative already recorded in `site/assets/marketing-assets.json`); and
- `manifest.json` in the App Store capture root, plus `manifest-localized-iphone.json` and `manifest-localized-ipad.json` in `--localized-root`. The generator stops before it changes site assets if a manifest path, source commit, or SHA-256 does not match its input PNG.

The command rewrites the optimized WebP images, a non-captioned contact sheet,
the site icon, and `site/assets/marketing-assets.json`. It removes only the
previously generator-owned `iphone-0*` and `ipad-0*` poster derivatives.
Review the diff and open the landing page locally before committing:

```sh
python3 -m http.server 4173 --directory site
```

Then open `http://127.0.0.1:4173/`. The local server is only a preview tool; the
published site remains plain static files.

## Updating install links

- iOS uses the stable App Store product URL
  `https://apps.apple.com/us/app/chessticize/id6788610123`.
- Android uses the stable Google Play product URL
  `https://play.google.com/store/apps/details?id=com.chessticize.mobile` as the
  primary install action after Production publication is verified. The Pages
  route `android/` remains the stable installation guide and manual APK entry
  point. Keep Google Play primary there. The Pages workflow renders
  `site/android/index.template.html` from the highest-versionCode public
  Android Release that contains exactly the source manifest, Play-signed APK,
  and checksum. A source-only candidate is deliberately skipped.

After `Publish Play-generated Android APK` completes successfully, its
`workflow_run` event triggers the Pages deployment automatically. Ordinary
Pages deployments resolve the same public Release state, so a later marketing
site update cannot roll the Android download page back to a hard-coded older
APK. If release lookup, asset identity, or checksum validation fails, the Pages
job fails and leaves the previously deployed page in place.

To render the current public mirror for local preview:

```sh
pnpm landing-page:android:render
python3 -m http.server 4173 --directory site
```

The generated `site/android/index.html` is ignored; the template and renderer
are the committed sources.

- App Store Connect uses the homepage as the Marketing URL, `support/` as the
  Support URL, and `accessibility/` as the Accessibility URL. The complete
  privacy policy remains the repository-hosted `docs/PRIVACY_POLICY.md`; the
  landing page links to that canonical policy.

The install actions use unmodified, locally served vendor artwork. Keep the
App Store badge first when both stores appear, render it at least 40 pixels
high, and preserve the transparent clear space supplied with the Google Play
badge. Do not redraw, crop, recolor, or add copy inside either badge.

- Apple source: `https://developer.apple.com/assets/elements/badges/download-on-the-app-store.svg`
  (`site/assets/download-on-the-app-store.svg`, SHA-256
  `a26fc5b38380272c92e9019a2eb8b45542a66814b3e2b203772db8904b9fb99f`).
- Google source: `https://play.google.com/intl/en_us/badges/static/images/badges/en_badge_web_generic.png`
  (`site/assets/get-it-on-google-play.png`, SHA-256
  `f72611e2df8e88204009fd896d05d5e8e83c77009c63943bbffa169559934849`).

Run the focused landing-page test and development-process validation after any
content, asset, route, or deployment change:

```sh
pnpm --filter ChessticizeMobile test -- landingPage.test.js --runInBand
pnpm process:validate
```

For device-frame changes, run the rendered corner regression (Chrome by default)
and responsive browser checks. After installing Playwright WebKit, select it
with `CHESSTICIZE_LANDING_WEBKIT=1` for Safari-engine corner coverage:

```sh
pnpm --filter ChessticizeMobileLab exec tsx --test scripts/landingPhoneFrame.test.ts scripts/landingPageContrast.test.ts
CHESSTICIZE_LANDING_WEBKIT=1 pnpm --filter ChessticizeMobileLab exec tsx --test scripts/landingPhoneFrame.test.ts
```
