#!/usr/bin/env node
/**
 * Pull a fresh, stratified unseen holdout set of real human standard-chess games
 * from public Lichess rating-capped arenas (no hardcoded usernames, no auth).
 *
 * Output is written to /tmp/ (never committed) for one-shot paired A/B evaluation
 * after candidate strategy/thresholds are frozen.
 *
 * Usage:
 *   node .codex/skills/chessticize-chess-domain-eval/scripts/fetch-unseen-holdout.mjs \
 *     --out /tmp/chessticize-eval/unseen-holdout.json \
 *     --per-band 20
 */
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";

const BANDS = [
  { id: "novice", label: "<1300", min: 0, max: 1299 },
  { id: "improver", label: "1300-1649", min: 1300, max: 1649 },
  { id: "club", label: "1650-2049", min: 1650, max: 2049 },
  { id: "master", label: "2050+", min: 2050, max: 9999 }
];

const STANDARD_PERFS = new Set(["bullet", "blitz", "rapid", "classical"]);

function parseArgs(argv) {
  const opts = {
    out: "/tmp/chessticize-eval/unseen-holdout.json",
    perBand: 20,
    minPlies: 24,
    maxPerPlayer: 2,
    excludeFile: null
  };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === "--out" && argv[i + 1]) opts.out = path.resolve(argv[++i]);
    else if (a === "--per-band" && argv[i + 1]) opts.perBand = Number(argv[++i]);
    else if (a === "--min-plies" && argv[i + 1]) opts.minPlies = Number(argv[++i]);
    else if (a === "--max-per-player" && argv[i + 1]) opts.maxPerPlayer = Number(argv[++i]);
    else if (a === "--exclude" && argv[i + 1]) opts.excludeFile = path.resolve(argv[++i]);
  }
  return opts;
}

function loadExcludedIds(extraPath) {
  const ids = new Set();
  for (const rel of [
    "fixtures/playtest/beginner-improver-120.json.gz",
    "fixtures/game-review/hikaru-magnus-1000.json.gz"
  ]) {
    const full = path.resolve(rel);
    if (!fs.existsSync(full)) continue;
    try {
      const games = JSON.parse(zlib.gunzipSync(fs.readFileSync(full)).toString("utf8"));
      for (const g of games) {
        if (g.id) ids.add(String(g.id));
        if (g.url) ids.add(String(g.url));
      }
    } catch {
      // ignore
    }
  }
  if (extraPath && fs.existsSync(extraPath)) {
    try {
      const prev = JSON.parse(fs.readFileSync(extraPath, "utf8"));
      for (const g of prev.games ?? prev) {
        if (g.id) ids.add(String(g.id));
      }
    } catch {
      // ignore
    }
  }
  return ids;
}

function bandForRating(rating) {
  return BANDS.find((b) => rating >= b.min && rating <= b.max) ?? null;
}

function countPliesFromMoves(movesStr) {
  if (!movesStr || typeof movesStr !== "string") return 0;
  return movesStr.trim().split(/\s+/).filter(Boolean).length;
}

async function fetchTournamentList() {
  const res = await fetch("https://lichess.org/api/tournament", {
    headers: { Accept: "application/json", "User-Agent": "chessticize-domain-eval/1.0" }
  });
  if (!res.ok) throw new Error(`Lichess tournament list failed: HTTP ${res.status}`);
  const data = await res.json();
  const candidates = [...(data.finished ?? []), ...(data.started ?? [])].filter(
    (t) =>
      t &&
      t.id &&
      t.variant?.key === "standard" &&
      STANDARD_PERFS.has(t.perf?.key) &&
      (t.nbPlayers ?? 0) >= 12
  );
  // Prioritize rating-capped arenas across diverse tiers + open arenas
  const capped = candidates.filter((t) => Number.isFinite(t.maxRating?.rating));
  const open = candidates.filter((t) => !Number.isFinite(t.maxRating?.rating));
  // Interleave capped (lowest cap first) and open arenas so all 4 bands fill quickly
  capped.sort((a, b) => a.maxRating.rating - b.maxRating.rating);
  open.sort((a, b) => (b.nbPlayers ?? 0) - (a.nbPlayers ?? 0));
  return [...capped, ...open];
}

async function fetchArenaGames(arenaId, maxGames = 60, timeoutMs = 15_000) {
  const url = `https://lichess.org/api/tournament/${arenaId}/games?evals=false&clocks=true&opening=true&pgnInJson=true`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const games = [];
  try {
    const res = await fetch(url, {
      headers: { Accept: "application/x-ndjson", "User-Agent": "chessticize-domain-eval/1.0" },
      signal: controller.signal
    });
    if (!res.ok || !res.body) return [];
    const decoder = new TextDecoder();
    let buf = "";
    for await (const chunk of res.body) {
      buf += decoder.decode(chunk, { stream: true });
      let nl;
      while ((nl = buf.indexOf("\n")) !== -1) {
        const line = buf.slice(0, nl).trim();
        buf = buf.slice(nl + 1);
        if (!line) continue;
        try {
          games.push(JSON.parse(line));
          if (games.length >= maxGames) {
            controller.abort();
            return games;
          }
        } catch {
          // skip malformed line
        }
      }
    }
    const tail = buf.trim();
    if (tail && games.length < maxGames) {
      try {
        games.push(JSON.parse(tail));
      } catch {
        // ignore
      }
    }
    return games;
  } catch (err) {
    if (games.length > 0) return games;
    if (err?.name === "AbortError") return games;
    return [];
  } finally {
    clearTimeout(timer);
  }
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const excludedIds = loadExcludedIds(opts.excludeFile);
  const arenas = await fetchTournamentList();

  const byBand = Object.fromEntries(BANDS.map((b) => [b.id, []]));
  const seenGameIds = new Set();
  const playerCounts = new Map();
  const usedArenas = [];

  const allFull = () => BANDS.every((b) => byBand[b.id].length >= opts.perBand);

  for (const arena of arenas) {
    if (allFull()) break;
    // Skip arenas whose cap can only fill already-full bands
    const cap = arena.maxRating?.rating;
    if (Number.isFinite(cap)) {
      const neededUnderCap = BANDS.some((b) => b.min <= cap && byBand[b.id].length < opts.perBand);
      if (!neededUnderCap) continue;
    }

    const rawGames = await fetchArenaGames(arena.id, 60);
    if (rawGames.length === 0) continue;
    let addedHere = 0;

    for (const g of rawGames) {
      if (allFull()) break;
      if (!g.id || !g.pgn || g.variant !== "standard" || !g.rated) continue;
      const canonicalId = `lichess:${g.id}`;
      const url = `https://lichess.org/${g.id}`;
      if (seenGameIds.has(g.id) || excludedIds.has(g.id) || excludedIds.has(canonicalId) || excludedIds.has(url)) {
        continue;
      }
      if (countPliesFromMoves(g.moves) < opts.minPlies) continue;

      const wRating = g.players?.white?.rating;
      const bRating = g.players?.black?.rating;
      const wName = g.players?.white?.user?.id ?? g.players?.white?.user?.name ?? "";
      const bName = g.players?.black?.user?.id ?? g.players?.black?.user?.name ?? "";
      if (!Number.isFinite(wRating) || !Number.isFinite(bRating) || !wName || !bName) continue;

      // Pick side matching an unfilled band (preferring side whose player is under cap)
      const sides = [
        { color: "w", rating: wRating, username: wName },
        { color: "b", rating: bRating, username: bName }
      ];
      // Deterministic alternation by game id hash so White and Black are balanced
      if ((g.id.charCodeAt(0) + g.id.charCodeAt(g.id.length - 1)) % 2 === 1) {
        sides.reverse();
      }

      let chosen = null;
      for (const s of sides) {
        const band = bandForRating(s.rating);
        if (!band) continue;
        if (byBand[band.id].length >= opts.perBand) continue;
        if ((playerCounts.get(s.username) ?? 0) >= opts.maxPerPlayer) continue;
        chosen = { ...s, band };
        break;
      }
      if (!chosen) continue;

      seenGameIds.add(g.id);
      playerCounts.set(chosen.username, (playerCounts.get(chosen.username) ?? 0) + 1);
      const timeControl =
        g.clock && Number.isFinite(g.clock.initial)
          ? `${g.clock.initial}+${g.clock.increment ?? 0}`
          : undefined;

      byBand[chosen.band.id].push({
        id: canonicalId,
        url,
        platform: "lichess",
        timeClass: g.speed ?? arena.perf?.key ?? "blitz",
        timeControl,
        band: chosen.band.id,
        arenaId: arena.id,
        arenaName: arena.fullName,
        username: chosen.username,
        userColor: chosen.color,
        userRating: chosen.rating,
        white: { username: wName, rating: wRating },
        black: { username: bName, rating: bRating },
        eco: g.opening?.eco ?? null,
        opening: g.opening?.name ?? null,
        plies: countPliesFromMoves(g.moves),
        pgn: g.pgn
      });
      addedHere += 1;
    }

    if (addedHere > 0) {
      usedArenas.push({ id: arena.id, name: arena.fullName, added: addedHere });
    }
    // Polite pacing against Lichess public API
    await new Promise((r) => setTimeout(r, 350));
  }

  const games = BANDS.flatMap((b) => byBand[b.id]);
  const uniquePlayers = new Set(games.map((g) => g.username)).size;
  const payload = {
    fetchedAt: new Date().toISOString(),
    source: "lichess-public-arenas",
    perBandTarget: opts.perBand,
    totalGames: games.length,
    uniqueUsers: uniquePlayers,
    bands: Object.fromEntries(BANDS.map((b) => [b.id, byBand[b.id].length])),
    arenas: usedArenas,
    games
  };

  fs.mkdirSync(path.dirname(opts.out), { recursive: true });
  fs.writeFileSync(opts.out, JSON.stringify(payload, null, 2));
  console.log(
    JSON.stringify(
      {
        out: opts.out,
        totalGames: payload.totalGames,
        uniqueUsers: payload.uniqueUsers,
        bands: payload.bands,
        arenasUsed: usedArenas.length
      },
      null,
      2
    )
  );
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
