/**
 * Pure-TypeScript regularized incomplete beta function I_x(a, b) and Beta
 * tail probabilities (zero external dependencies) for Empirical Bayes
 * in-game blindspot significance testing.
 *
 * Uses the 9-term Lanczos approximation for ln(Gamma(z)) and the modified
 * Lentz continued fraction algorithm (Numerical Recipes / Boost) with the
 * symmetry relation I_x(a, b) = 1 - I_{1-x}(b, a) for rapid convergence
 * across all positive shape parameters (a, b).
 */

const LANCZOS_G = 7;
const LANCZOS_COEFFS = [
  0.99999999999980993,
  676.5203681218851,
  -1259.1392167224028,
  771.32342877765313,
  -176.61502916214059,
  12.507343278686905,
  -0.13857109526572012,
  9.9843695780195716e-6,
  1.5056327351493116e-7
] as const;

const HALF_LN_2PI = 0.5 * Math.log(2 * Math.PI);
const MAX_CF_ITERATIONS = 200;
const CF_EPS = 3e-12;
const CF_FPMIN = 1e-30;

/**
 * Natural logarithm of the Gamma function ln(Gamma(z)) for z > 0.
 */
export function logGamma(z: number): number {
  if (!Number.isFinite(z) || z <= 0) {
    return Number.NaN;
  }
  if (z < 0.5) {
    // Reflection formula: Gamma(z) * Gamma(1 - z) = pi / sin(pi * z)
    return Math.log(Math.PI / Math.sin(Math.PI * z)) - logGamma(1 - z);
  }
  const shifted = z - 1;
  let sum = LANCZOS_COEFFS[0];
  for (let i = 1; i < LANCZOS_COEFFS.length; i += 1) {
    sum += LANCZOS_COEFFS[i]! / (shifted + i);
  }
  const t = shifted + LANCZOS_G + 0.5;
  return HALF_LN_2PI + (shifted + 0.5) * Math.log(t) - t + Math.log(sum);
}

/**
 * Natural logarithm of the Beta function ln(B(a, b)) = ln(Gamma(a)) + ln(Gamma(b)) - ln(Gamma(a + b)).
 */
export function logBeta(a: number, b: number): number {
  return logGamma(a) + logGamma(b) - logGamma(a + b);
}

function betaContinuedFraction(x: number, a: number, b: number): number {
  const qab = a + b;
  const qap = a + 1;
  const qam = a - 1;

  let c = 1;
  let d = 1 - (qab * x) / qap;
  if (Math.abs(d) < CF_FPMIN) {
    d = CF_FPMIN;
  }
  d = 1 / d;
  let h = d;

  for (let m = 1; m <= MAX_CF_ITERATIONS; m += 1) {
    const m2 = 2 * m;

    // Even step of the continued fraction
    let aa = (m * (b - m) * x) / ((qam + m2) * (a + m2));
    d = 1 + aa * d;
    if (Math.abs(d) < CF_FPMIN) {
      d = CF_FPMIN;
    }
    c = 1 + aa / c;
    if (Math.abs(c) < CF_FPMIN) {
      c = CF_FPMIN;
    }
    d = 1 / d;
    h *= d * c;

    // Odd step of the continued fraction
    aa = (-(a + m) * (qab + m) * x) / ((a + m2) * (qap + m2));
    d = 1 + aa * d;
    if (Math.abs(d) < CF_FPMIN) {
      d = CF_FPMIN;
    }
    c = 1 + aa / c;
    if (Math.abs(c) < CF_FPMIN) {
      c = CF_FPMIN;
    }
    d = 1 / d;
    const del = d * c;
    h *= del;

    if (Math.abs(del - 1) <= CF_EPS) {
      break;
    }
  }

  return h;
}

/**
 * Regularized incomplete beta function I_x(a, b) = P(Beta(a, b) <= x).
 *
 * Defined for x in [0, 1], a > 0, b > 0. Values of x outside [0, 1] are
 * clamped to 0 or 1.
 */
export function regularizedIncompleteBeta(x: number, a: number, b: number): number {
  if (!Number.isFinite(x) || !Number.isFinite(a) || !Number.isFinite(b) || a <= 0 || b <= 0) {
    return Number.NaN;
  }
  if (x <= 0) {
    return 0;
  }
  if (x >= 1) {
    return 1;
  }

  const lnFront = a * Math.log(x) + b * Math.log(1 - x) - logBeta(a, b);
  // Guard against underflow to 0 on extreme tails
  const front = lnFront < -745 ? 0 : Math.exp(lnFront);
  if (front === 0) {
    return x < (a + 1) / (a + b + 2) ? 0 : 1;
  }

  if (x < (a + 1) / (a + b + 2)) {
    const value = (front * betaContinuedFraction(x, a, b)) / a;
    return Math.max(0, Math.min(1, value));
  }

  const complement = (front * betaContinuedFraction(1 - x, b, a)) / b;
  return Math.max(0, Math.min(1, 1 - complement));
}

/**
 * Upper-tail probability P(Beta(a, b) > x) = 1 - I_x(a, b).
 *
 * Uses the direct complementary continued fraction when x is in the upper tail
 * to preserve precision close to 0.
 */
export function betaUpperTailProbability(x: number, a: number, b: number): number {
  if (!Number.isFinite(x) || !Number.isFinite(a) || !Number.isFinite(b) || a <= 0 || b <= 0) {
    return Number.NaN;
  }
  if (x <= 0) {
    return 1;
  }
  if (x >= 1) {
    return 0;
  }
  return regularizedIncompleteBeta(1 - x, b, a);
}
