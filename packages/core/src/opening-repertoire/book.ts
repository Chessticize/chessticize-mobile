import { openingPositions } from "./book-data.ts";

function entry(fen: string): string | undefined {
  return openingPositions[fen.split(" ", 4).join(" ")];
}

/** Named positions and unnamed intermediate positions on a known line. */
export function isOpeningBookPosition(fen: string): boolean {
  return entry(fen) !== undefined;
}

/** Exact title only. Never borrow the name of a future variation. */
export function openingAtPosition(fen: string): { eco: string; name: string } | undefined {
  const match = entry(fen);
  return match ? { eco: match.slice(0, 3), name: match.slice(4) } : undefined;
}
