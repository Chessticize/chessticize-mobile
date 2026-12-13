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
    maxSpeedFraction: 0.6,
    excludeFiles: [],
    allowPartial: false,
    allowSpeedRelax: false
  };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === "--out" && argv[i + 1]) opts.out = path.resolve(argv[++i]);
    else if (a === "--per-band" && argv[i + 1]) opts.perBand = Number(argv[++i]);
    else if (a === "--min-plies" && argv[i + 1]) opts.minPlies = Number(argv[++i]);
    else if (a === "--max-per-player" && argv[i + 1]) opts.maxPerPlayer = Number(argv[++i]);
    else if (a === "--max-speed-fraction" && argv[i + 1]) opts.maxSpeedFraction = Number(argv[++i]);
    else if (a === "--exclude" && argv[i + 1]) opts.excludeFiles.push(path.resolve(argv[++i]));
    else if (a === "--allow-partial") opts.allowPartial = true;
    else if (a === "--allow-speed-relax") opts.allowSpeedRelax = true;
  }
  return opts;
}

function loadExcludedIds(extraPaths) {
  const ids = new Set();
  const requiredFixtures = [
    "fixtures/playtest/beginner-improver-120.json.gz",
    "fixtures/game-review/hikaru-magnus-1000.json.gz"
  ];
  for (const rel of requiredFixtures) {
    const full = path.resolve(rel);
    if (!fs.existsSync(full)) {
      throw new Error(`Required exclusion fixture missing: ${full}`);
    }
    const games = JSON.parse(zlib.gunzipSync(fs.readFileSync(full)).toString("utf8"));
    for (const g of games) {
      if (g.id) ids.add(String(g.id));
      if (g.url) ids.add(String(g.url));
    }
  }
  for (const extraPath of extraPaths) {
    if (!fs.existsSync(extraPath)) {
      throw new Error(`Explicit --exclude file not found: ${extraPath}`);
    }
    const prev = JSON.parse(fs.readFileSync(extraPath, "utf8"));
    const list = Array.isArray(prev) ? prev : prev.games;
    if (!Array.isArray(list)) {
      throw new Error(`Invalid --exclude JSON shape in ${extraPath}`);
    }
    for (const g of list) {
      if (g.id) ids.add(String(g.id));
      if (g.url) ids.add(String(g.url));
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
  // Prioritize speed diversity (rapid/blitz before bullet) within capped and open arenas
  const speedRank = (k) => (k === "rapid" ? 0 : k === "classical" ? 1 : k === "blitz" ? 2 : 3);
  const capped = candidates.filter((t) => Number.isFinite(t.maxRating?.rating));
  const open = candidates.filter((t) => !Number.isFinite(t.maxRating?.rating));
  capped.sort((a, b) => a.maxRating.rating - b.maxRating.rating || speedRank(a.perf?.key) - speedRank(b.perf?.key));
  open.sort((a, b) => speedRank(a.perf?.key) - speedRank(b.perf?.key) || (b.nbPlayers ?? 0) - (a.nbPlayers ?? 0));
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
  const excludedIds = loadExcludedIds(opts.excludeFiles);
  const arenas = await fetchTournamentList();

  const maxPerSpeedInBand = Math.max(1, Math.ceil(opts.perBand * opts.maxSpeedFraction));
  const byBand = Object.fromEntries(BANDS.map((b) => [b.id, []]));
  const speedCountByBand = Object.fromEntries(BANDS.map((b) => [b.id, {}]));
  const seenGameIds = new Set();
  const playerCounts = new Map();
  const usedArenas = [];

  const allFull = () => BANDS.every((b) => byBand[b.id].length >= opts.perBand);

  const tryAddGame = (g, arena, enforceSpeedCap) => {
    if (!g.id || !g.pgn || g.variant !== "standard" || !g.rated) return false;
    const canonicalId = `lichess:${g.id}`;
    const url = `https://lichess.org/${g.id}`;
    if (seenGameIds.has(g.id) || excludedIds.has(g.id) || excludedIds.has(canonicalId) || excludedIds.has(url)) {
      return false;
    }
    const plies = countPliesFromMoves(g.moves);
    if (plies < opts.minPlies) return false;

    const wRating = g.players?.white?.rating;
    const bRating = g.players?.black?.rating;
    const wName = g.players?.white?.user?.id ?? g.players?.white?.user?.name ?? "";
    const bName = g.players?.black?.user?.id ?? g.players?.black?.user?.name ?? "";
    if (!Number.isFinite(wRating) || !Number.isFinite(bRating) || !wName || !bName) return false;

    const speed = g.speed ?? arena.perf?.key ?? "blitz";
    const sides = [
      { color: "w", rating: wRating, username: wName },
      { color: "b", rating: bRating, username: bName }
    ];
    if ((g.id.charCodeAt(0) + g.id.charCodeAt(g.id.length - 1)) % 2 === 1) {
      sides.reverse();
    }

    let chosen = null;
    for (const s of sides) {
      const band = bandForRating(s.rating);
      if (!band) continue;
      if (byBand[band.id].length >= opts.perBand) continue;
      if ((playerCounts.get(s.username) ?? 0) >= opts.maxPerPlayer) continue;
      if (enforceSpeedCap && (speedCountByBand[band.id][speed] ?? 0) >= maxPerSpeedInBand) {
        continue;
      }
      chosen = { ...s, band };
      break;
    }
    if (!chosen) return false;

    seenGameIds.add(g.id);
    playerCounts.set(chosen.username, (playerCounts.get(chosen.username) ?? 0) + 1);
    speedCountByBand[chosen.band.id][speed] = (speedCountByBand[chosen.band.id][speed] ?? 0) + 1;
    const timeControl =
      g.clock && Number.isFinite(g.clock.initial)
        ? `${g.clock.initial}+${g.clock.increment ?? 0}`
        : undefined;

    byBand[chosen.band.id].push({
      id: canonicalId,
      url,
      platform: "lichess",
      timeClass: speed,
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
      plies,
      pgn: g.pgn
    });
    return true;
  };

  // Pass 1: enforce per-band speed cap so no band is dominated by a single time control
  const cachedArenaGames = [];
  for (const arena of arenas) {
    if (allFull()) break;
    const cap = arena.maxRating?.rating;
    if (Number.isFinite(cap)) {
      const neededUnderCap = BANDS.some((b) => b.min <= cap && byBand[b.id].length < opts.perBand);
      if (!neededUnderCap) continue;
    }
    const rawGames = await fetchArenaGames(arena.id, 60);
    if (rawGames.length === 0) continue;
    cachedArenaGames.push({ arena, rawGames });
    let addedHere = 0;
    for (const g of rawGames) {
      if (allFull()) break;
      if (tryAddGame(g, arena, true)) addedHere += 1;
    }
    if (addedHere > 0) {
      usedArenas.push({ id: arena.id, name: arena.fullName, added: addedHere });
    }
    await new Promise((r) => setTimeout(r, 350));
  }

  // Pass 2 (opt-in only via --allow-speed-relax): relax speed cap on already-fetched arena games
  if (!allFull() && opts.allowSpeedRelax) {
    for (const { arena, rawGames } of cachedArenaGames) {
      if (allFull()) break;
      for (const g of rawGames) {
        if (allFull()) break;
        tryAddGame(g, arena, false);
      }
    }
  }

  const games = BANDS.flatMap((b) => byBand[b.id]);
  const bandCounts = Object.fromEntries(BANDS.map((b) => [b.id, byBand[b.id].length]));
  const incompleteBands = BANDS.filter((b) => byBand[b.id].length < opts.perBand).map(
    (b) => `${b.id}=${byBand[b.id].length}/${opts.perBand}`
  );
  if (incompleteBands.length > 0 && !opts.allowPartial) {
    throw new Error(
      `Incomplete unseen holdout (${incompleteBands.join(", ")}). Re-run later or pass --allow-partial.`
    );
  }
  if (games.length === 0) {
    throw new Error("Fetched 0 unseen games.");
  }

  const uniquePlayers = new Set(games.map((g) => g.username)).size;
  const payload = {
    fetchedAt: new Date().toISOString(),
    source: "lichess-public-arenas",
    perBandTarget: opts.perBand,
    totalGames: games.length,
    uniqueUsers: uniquePlayers,
    excludedCount: excludedIds.size,
    bands: bandCounts,
    speedsByBand: speedCountByBand,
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
        speedsByBand: payload.speedsByBand,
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
