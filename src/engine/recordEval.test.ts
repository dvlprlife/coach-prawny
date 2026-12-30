import { describe, expect, it } from "vitest";
import { isCompleteResult, isScored, needsScore, recordEval, sweepTargets } from "./recordEval";
import { parsePgn } from "./pgn";
import type { AnalysisResult, EngineMove, MoveLogEntry } from "../config/types";

const A = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";
const B = "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1";

function line(rank: number, move: string, evalCp: number | null, mateIn: number | null = null): EngineMove {
  return { rank, move, evalCp, mateIn, pv: [move], depth: 18 };
}

function result(fen: string, moves: EngineMove[]): AnalysisResult {
  return { fen, moves };
}

describe("recordEval", () => {
  const entries: MoveLogEntry[] = [{ fen: A }, { fen: B, san: "e4" }];

  it("writes the rank-1 line onto the given index only", () => {
    const next = recordEval(entries, 1, result(B, [line(2, "d7d5", 40), line(1, "e7e5", 30)]));
    expect(next).not.toBeNull();
    expect(next![1]).toEqual({ fen: B, san: "e4", evalCp: 30, mateIn: null, bestUci: "e7e5" });
    expect(next![0]).toBe(entries[0]);
    // A new array, not a mutation - it runs inside a setState updater.
    expect(next).not.toBe(entries);
    expect(entries[1].evalCp).toBeUndefined();
  });

  it("refuses a result for a different position", () => {
    expect(recordEval(entries, 0, result(B, [line(1, "e7e5", 30)]))).toBeNull();
  });

  it("refuses an index past the end of the log", () => {
    expect(recordEval(entries, 5, result(B, [line(1, "e7e5", 30)]))).toBeNull();
  });

  it("has nothing to write for a position with no lines (mate or stalemate)", () => {
    expect(recordEval(entries, 1, result(B, []))).toBeNull();
  });

  it("skips a write that would change nothing", () => {
    const scored: MoveLogEntry[] = [
      { fen: A },
      { fen: B, evalCp: 30, mateIn: null, bestUci: "e7e5" },
    ];
    expect(recordEval(scored, 1, result(B, [line(1, "e7e5", 30)]))).toBeNull();
  });

  it("records a mate score", () => {
    const next = recordEval(entries, 1, result(B, [line(1, "d8h4", null, -1)]));
    expect(next![1]).toMatchObject({ evalCp: null, mateIn: -1, bestUci: "d8h4" });
  });
});

describe("isScored", () => {
  it("counts either score field", () => {
    expect(isScored({ fen: A })).toBe(false);
    expect(isScored({ fen: A, evalCp: null, mateIn: null })).toBe(false);
    expect(isScored({ fen: A, evalCp: 0 })).toBe(true);
    expect(isScored({ fen: A, evalCp: null, mateIn: 2 })).toBe(true);
  });
});

const CHECKMATE = "1n1Rkb1r/p4ppp/4q3/4p1B1/4P3/8/PPP2PPP/2K5 b k - 1 17";
const STALEMATE = "7k/5Q2/6K1/8/8/8/8/8 b - - 0 1";
const BARE_KINGS = "8/8/4k3/8/8/4K3/8/8 w - - 0 1";

describe("needsScore", () => {
  it("is true for an unscored position with legal moves", () => {
    expect(needsScore({ fen: A })).toBe(true);
    // Drawn by rule, but the engine still scores it.
    expect(needsScore({ fen: BARE_KINGS })).toBe(true);
  });

  it("is false once the position has a score", () => {
    expect(needsScore({ fen: A, evalCp: 0 })).toBe(false);
    expect(needsScore({ fen: A, evalCp: null, mateIn: 2 })).toBe(false);
  });

  it("is false for a checkmate or stalemate, which has no score to get", () => {
    expect(needsScore({ fen: CHECKMATE })).toBe(false);
    expect(needsScore({ fen: STALEMATE })).toBe(false);
  });
});

describe("sweepTargets", () => {
  // The Opera Game: 33 moves, so 34 positions, and the last one is checkmate.
  const parsed = parsePgn(
    "1. e4 e5 2. Nf3 d6 3. d4 Bg4 4. dxe5 Bxf3 5. Qxf3 dxe5 6. Bc4 Nf6 7. Qb3 Qe7 " +
      "8. Nc3 c6 9. Bg5 b5 10. Nxb5 cxb5 11. Bxb5+ Nbd7 12. O-O-O Rd8 13. Rxd7 Rxd7 " +
      "14. Rd1 Qe6 15. Bxd7+ Nxd7 16. Qb8+ Nxb8 17. Rd8# 1-0"
  );
  if (!parsed.ok) throw new Error(parsed.error);
  const entries = parsed.game.entries;

  it("lists the positions in log order and leaves out the final checkmate", () => {
    expect(entries).toHaveLength(34);
    const targets = sweepTargets(entries);
    expect(targets.map((t) => t.index)).toEqual(Array.from({ length: 33 }, (_, i) => i));
    expect(targets[5]).toEqual({ index: 5, fen: entries[5].fen });
  });

  it("leaves out positions that already have a score, keeping their log index", () => {
    const some = entries.map((e, i) => (i === 0 || i === 2 ? { ...e, evalCp: 10 } : e));
    expect(sweepTargets(some).slice(0, 3).map((t) => t.index)).toEqual([1, 3, 4]);
  });

  it("is empty when only the checkmate has no score", () => {
    const scored = entries.map((e, i) => (i < 33 ? { ...e, evalCp: 10 } : e));
    expect(sweepTargets(scored)).toEqual([]);
  });
});

describe("isCompleteResult", () => {
  // A (White to move), B (Black to move). Scores are on White's scale, as
  // analyzeEngine delivers them.
  const at = (depth: number, l: EngineMove): EngineMove => ({ ...l, depth });

  it("accepts a rank-1 line at the requested depth", () => {
    expect(isCompleteResult(result(A, [at(18, line(1, "e2e4", 30))]), 18)).toBe(true);
    expect(isCompleteResult(result(A, [at(20, line(1, "e2e4", 30))]), 18)).toBe(true);
  });

  it("rejects a shallow result", () => {
    expect(isCompleteResult(result(A, [at(15, line(1, "e2e4", 30))]), 18)).toBe(false);
  });

  it("accepts a shallow mate in one for the side to move - it is exact", () => {
    expect(isCompleteResult(result(A, [at(15, line(1, "d1d8", null, 1))]), 18)).toBe(true);
    // Black mating in one is -1 on White's scale.
    expect(isCompleteResult(result(B, [at(1, line(1, "d8h4", null, -1))]), 18)).toBe(true);
  });

  it("does not accept a shallow mate the side to move is on the wrong end of", () => {
    // White to move and mated next move: not the capped case.
    expect(isCompleteResult(result(A, [at(15, line(1, "h2h3", null, -1))]), 18)).toBe(false);
    expect(isCompleteResult(result(B, [at(15, line(1, "h7h6", null, 1))]), 18)).toBe(false);
  });

  it("does not accept a shallow longer mate", () => {
    expect(isCompleteResult(result(A, [at(15, line(1, "b3b8", null, 2))]), 18)).toBe(false);
  });

  it("judges by rank 1, whatever order the lines arrive in", () => {
    const res = result(A, [at(18, line(2, "c1b1", -1100)), at(15, line(1, "d1d8", null, 1))]);
    expect(isCompleteResult(res, 18)).toBe(true);
  });

  it("rejects a result with no lines", () => {
    expect(isCompleteResult(result(A, []), 18)).toBe(false);
  });
});
