import assert from "node:assert/strict";
import test from "node:test";
import {
  betaUpperTailProbability,
  logBeta,
  logGamma,
  regularizedIncompleteBeta
} from "../src/game-review/beta-math.ts";

function exactIntegerBetaCdf(x: number, a: number, b: number): number {
  const n = a + b - 1;
  let sum = 0;
  for (let j = a; j <= n; j += 1) {
    let comb = 1;
    for (let k = 1; k <= Math.min(j, n - j); k += 1) {
      comb = (comb * (n - k + 1)) / k;
    }
    sum += comb * x ** j * (1 - x) ** (n - j);
  }
  return sum;
}

test("logGamma and logBeta match exact analytical values", () => {
  assert.ok(Math.abs(logGamma(1) - 0) < 1e-12);
  assert.ok(Math.abs(logGamma(5) - Math.log(24)) < 1e-12);
  assert.ok(Math.abs(logGamma(0.5) - Math.log(Math.sqrt(Math.PI))) < 1e-12);
  assert.ok(Math.abs(logGamma(0.25) - Math.log(3.6256099082219083)) < 1e-11);
  // B(2, 5) = 1! * 4! / 6! = 24 / 720 = 1/30
  assert.ok(Math.abs(Math.exp(logBeta(2, 5)) - 1 / 30) < 1e-13);
});

test("regularizedIncompleteBeta matches exact analytical Beta CDFs and reference values", () => {
  // Uniform Beta(1, 1): I_x(1, 1) = x
  for (const x of [0, 0.1, 0.5, 0.9, 1]) {
    assert.ok(Math.abs(regularizedIncompleteBeta(x, 1, 1) - x) < 1e-12);
  }

  // Arcsine Beta(0.5, 0.5): I_x(0.5, 0.5) = (2/pi) * arcsin(sqrt(x))
  for (const x of [0.05, 0.25, 0.5, 0.75, 0.95]) {
    const expected = (2 / Math.PI) * Math.asin(Math.sqrt(x));
    assert.ok(Math.abs(regularizedIncompleteBeta(x, 0.5, 0.5) - expected) < 1e-11);
  }

  // Integer shape parameters match exact Binomial tail sum
  const integerCases: ReadonlyArray<[number, number, number]> = [
    [0.25, 2, 5],
    [0.4, 4, 8],
    [0.7, 7, 3],
    [0.15, 3, 15],
    [0.95, 50, 3]
  ];
  for (const [x, a, b] of integerCases) {
    const expected = exactIntegerBetaCdf(x, a, b);
    assert.ok(
      Math.abs(regularizedIncompleteBeta(x, a, b) - expected) < 1e-11,
      `Mismatch for (${x}, ${a}, ${b})`
    );
  }

  // Non-integer Beta-Binomial posterior operating points from #775
  const referenceCases: ReadonlyArray<[number, number, number, number]> = [
    [0.8, 3.5, 2.2, 0.818736347161],
    [0.20188, 14.163, 75.837, 0.874200615655],
    [0.11032, 11.182, 78.818, 0.369866875139],
    [0.0574, 6.561, 83.439, 0.312576724024],
    [0.0212, 2.018, 87.982, 0.559735494352]
  ];
  for (const [x, a, b, expected] of referenceCases) {
    const actual = regularizedIncompleteBeta(x, a, b);
    assert.ok(
      Math.abs(actual - expected) < 1e-10,
      `Expected ${expected} for (${x}, ${a}, ${b}), got ${actual}`
    );
    const upper = betaUpperTailProbability(x, a, b);
    assert.ok(Math.abs(actual + upper - 1) < 1e-12);
  }
});

test("regularizedIncompleteBeta and betaUpperTailProbability handle boundary and invalid inputs", () => {
  assert.equal(regularizedIncompleteBeta(-0.5, 2, 3), 0);
  assert.equal(regularizedIncompleteBeta(0, 2, 3), 0);
  assert.equal(regularizedIncompleteBeta(1, 2, 3), 1);
  assert.equal(regularizedIncompleteBeta(1.5, 2, 3), 1);
  assert.equal(betaUpperTailProbability(0, 2, 3), 1);
  assert.equal(betaUpperTailProbability(1, 2, 3), 0);
  assert.ok(Number.isNaN(regularizedIncompleteBeta(0.5, 0, 3)));
  assert.ok(Number.isNaN(regularizedIncompleteBeta(0.5, 2, -1)));
  assert.ok(Number.isNaN(betaUpperTailProbability(Number.NaN, 2, 3)));
});
