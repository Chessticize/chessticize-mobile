# Chessticize Android 2.0.0 (build 28)

- Status: Approved
- Locale: `en-US` (with localized store copy for `zh-CN`, `zh-TW`, `ja-JP`, `ko-KR`, `es-ES`, `de-DE`, `fr-FR`, `pt-BR`)
- Platform: `Android`
- Public version: `2.0.0`
- Build or version code: `28`
- Source tag: `android-v2.0.0-build-28`
- Previous public source tag: `android-v1.7.0-build-26`

## Customer-facing changes

- Added Games Hub and My Game Puzzles: link a public Chess.com or Lichess username (read-only HTTPS, no password) or import PGN files completely offline, analyze games locally with embedded Stockfish, and automatically turn your real blunders and missed tactics into personal Standard and Arrow Duel puzzles you can practice directly or enroll into scheduled Review.
- Added offline Game Review with an interactive evaluation graph, move classifications, Key Moments navigation, "Why?" refutation playback on the board, live Stockfish exploration, and background batch analysis with localized Android foreground-service progress notifications.
- Added Play with Maia (Early preview) for offline games against on-device Maia-2 opponents across Blitz, Rapid, and Classical time controls, plus on-device Maia-2 difficulty ratings for personal puzzles, calibrated in-game blindspot detection fused into Training Focus, and configurable premoves (Off / Single / Multiple).

## Store copy (`en-US`)

```text
• Turn mistakes from your own games into puzzles: import Chess.com, Lichess, or PGN games to build personal Standard & Arrow Duel puzzles.
• Offline Stockfish Game Review with "Why?" refutations, plus early-preview offline Play with Maia.
```

## Localized store copy

### `zh-CN`

```text
• 把实战失误变成战术题：导入 Chess.com、Lichess 或 PGN 对局，自动提炼个人标准题与箭头对决题。
• 内置离线功能：本地 Stockfish 对局复盘（含「为什么？」反击演示）与抢先体验版离线 Maia 对弈。
```

### `zh-TW`

```text
• 把實戰失誤變成戰術題：匯入 Chess.com、Lichess 或 PGN 對局，自動提煉個人標準題與箭頭對決題。
• 內建離線功能：本機 Stockfish 對局覆盤（含「為什麼？」反擊演示）與搶先體驗版離線 Maia 對弈。
```

### `ja-JP`

```text
• 実戦のミスをパズルに：Chess.com・Lichess・PGNを取り込み、実戦の悪手から標準＆アローデュエル問題を作成。
• オフライン追加機能：Stockfish対局振り返り（「理由」反撃手順付き）と早期プレビューのMaia対局。
```

### `ko-KR`

```text
• 내 대국의 실수를 퍼즐로: Chess.com·Lichess·PGN을 가져와 개인 표준·화살표 대결 퍼즐로 훈련.
• 오프라인 기능: 내장 Stockfish 대국 복기(‘이유?’ 반격 수순 포함) 및 얼리 프리뷰 Maia 대국.
```

### `es-ES`

```text
• Convierte tus propios errores en puzles: importa partidas de Chess.com, Lichess o PGN para crear puzles Estándar y Duelo de Flechas.
• Extras offline: Análisis de partidas con Stockfish («¿Por qué?») y vista previa de Jugar contra Maia.
```

### `de-DE`

```text
• Aufgaben aus deinen Partien: Importiere Chess.com-, Lichess- oder PGN-Partien und verwandle echte Fehler in Standard- & Pfeilduell-Aufgaben.
• Offline-Extras: lokale Stockfish-Partieanalyse mit „Warum?“-Widerlegung und Maia-Vorabversion.
```

### `fr-FR`

```text
• Problèmes issus de vos parties : importez Chess.com, Lichess ou PGN pour transformer vos erreurs en problèmes Standard et Duel de Flèches.
• Bonus hors ligne : Analyse Stockfish locale avec « Pourquoi ? » et aperçu de Jouer contre Maia.
```

### `pt-BR`

```text
• Puzzles das suas partidas: importe do Chess.com, Lichess ou PGN para transformar seus erros em puzzles Padrão e Duelo de Setas.
• Extras offline: Análise de Partidas local com Stockfish (“Por quê?”) e prévia de Jogar contra Maia.
```

## Release details

- [GitHub Release](https://github.com/Chessticize/chessticize-mobile/releases/tag/android-v2.0.0-build-28)

## GitHub customer summary

Chessticize 2.0.0 turns mistakes from your own games into personal tactical puzzles—import Chess.com or Lichess games by public username or load PGN files offline, analyze games locally with embedded Stockfish (including Key Moments and "Why?" refutations), practice My Game Puzzles or add them to scheduled Review, and play offline games against on-device Maia-2 opponents (Early preview). Also includes calibrated in-game blindspot detection, configurable premoves, localized Android background-analysis notification channels, and Core Pack v6 Arrow Duel ratings.

## Release-note review

- [x] Owner reviewed and approved the 2.0.0 release notes and localized store copy before tagging.
- [x] Every store-copy block across all 9 locales contains two bullets, no raw URLs, and is at most 300 Unicode characters.
- [x] The release-details link names the exact source tag (`android-v2.0.0-build-28`); publication follows tagging.
- [x] Privacy, offline, optional public game import, Android backup, reminder, Stockfish, Maia-2, and open-source disclosures remain accurate for Android.
