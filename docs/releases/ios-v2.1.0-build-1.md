# Chessticize iOS 2.1.0 (build 1)

- Status: Release candidate
- Locale: `en-US` (with localized store copy for `zh-Hans`, `zh-Hant`, `ja`, `ko`, `es-ES`, `de-DE`, `fr-FR`, `pt-BR`)
- Platform: `iOS`
- Public version: `2.1.0`
- Build or version code: `1`
- Source tag: `ios-v2.1.0-build-1`
- Previous public source tag: `ios-v2.0.0-build-1`

## Customer-facing changes

- Faster multi-core Stockfish analysis (auto-tuned per device) and smoother Games browsing with paginated rendering, even with 1,000+ imported games.
- Sharper personal puzzles extracted from your own games with higher tactical-clarity filtering and no 2-per-game cap, faster incremental iCloud Sync, a clearer Analysis pill with engine arrows enabled by default in Game Review, and UI/localization polish across iPhone, iPad, and iPhone Duo.
- Added Opening Repertoire (Early preview) in Games: explore White and Black opening trees built from your imported games, spot recurring opening mistakes, and turn them into personal puzzles or offline Maia sparring positions.

## Store copy (`en-US`)

```text
• Faster multi-core Stockfish analysis and smoother browsing, even with 1,000+ games.
• Sharper personal puzzles with no 2-per-game cap and faster incremental iCloud Sync.
• Early preview: explore your Opening Repertoire and recurring opening mistakes in Games.
```

## Localized store copy

### `zh-Hans`

```text
• 升级多核 Stockfish 引擎，对局分析更迅速，导入 1,000+ 盘对局也依然顺滑。
• 更严格的个人习题筛选，取消每局 2 题上限，并优化增量 iCloud 同步。
• 抢先体验：在「对局」中查看基于实战生成的开局库与开局习题。
```

### `zh-Hant`

```text
• 升級多核 Stockfish 引擎，對局分析更迅速，匯入 1,000+ 盤對局依然順滑。
• 更嚴格的個人習題篩選，取消每局 2 題上限，並最佳化增量 iCloud 同步。
• 搶先體驗：在「對局」中探索基於實戰生成的開局庫與開局習題。
```

### `ja`

```text
• マルチコアStockfishで対局解析が高速化。1,000局以上取り込んでも軽快に動作。
• 1局2問の上限を撤廃して対局パズルを厳選し、iCloud同期もより高速に。
• 早期プレビュー：「対局」で自分の序盤レパートリーと序盤の課題を確認可能。
```

### `ko`

```text
• 멀티코어 Stockfish로 대국 분석이 더 빨라지고, 1,000국 이상도 매끄럽게 탐색할 수 있습니다.
• 대국당 2문제 제한을 없애 개인 퍼즐 품질을 높이고 증분 iCloud 동기화를 개선했습니다.
• 얼리 프리뷰: 대국 탭에서 내 오프닝 레퍼토리와 오프닝 실수를 살펴보세요.
```

### `es-ES`

```text
• Análisis Stockfish multinúcleo más rápido y navegación fluida incluso con más de 1.000 partidas.
• Puzles personales más precisos sin límite de 2 por partida y sincronización iCloud más ágil.
• Vista previa: explora tu repertorio de aperturas y errores habituales en Partidas.
```

### `de-DE`

```text
• Schnelleres Mehrkern-Stockfish und flüssiges Durchsuchen selbst bei über 1.000 Partien.
• Bessere eigene Aufgaben ohne 2-pro-Partie-Limit und schnellerer iCloud-Sync.
• Vorabversion: Eröffnungsrepertoire und wiederkehrende Eröffnungsfehler im Partien-Tab erkunden.
```

### `fr-FR`

```text
• Analyse Stockfish multicœur plus rapide et navigation fluide, même avec plus de 1 000 parties.
• Problèmes personnels affinés sans limite de 2 par partie et synchro iCloud plus rapide.
• Aperçu : explorez votre répertoire d'ouvertures et vos erreurs dans Parties.
```

### `pt-BR`

```text
• Análise Stockfish multinúcleo mais rápida e navegação fluida mesmo com mais de 1.000 partidas.
• Puzzles pessoais mais precisos sem limite de 2 por partida e iCloud Sync mais ágil.
• Prévia: explore seu repertório de aberturas e erros recorrentes em Partidas.
```

## Release details

- [GitHub Release](https://github.com/Chessticize/chessticize-mobile/releases/tag/ios-v2.1.0-build-1)

## GitHub customer summary

Chessticize 2.1.0 upgrades on-device Stockfish analysis to multi-core threads, makes browsing 1,000+ imported games smooth, tightens personal puzzle quality while removing the 2-per-game cap, speeds up incremental iCloud Sync, and introduces Opening Repertoire (Early preview) in Games to help you explore your opening trees and recurring mistakes offline.

## Release-note review

- [ ] Owner reviewed and approved the 2.1.0 release notes and localized store copy before tagging.
- [x] Every store-copy block across all 9 locales contains three short bullets, no raw URLs, and is at most 300 Unicode characters.
- [x] The release-details link names the exact source tag (`ios-v2.1.0-build-1`); publication follows tagging.
- [x] Privacy, offline, optional public game import, iCloud Sync (ProgressV2 & GamesV1), reminder, Stockfish, Maia-2, and open-source disclosures remain accurate for iOS.
