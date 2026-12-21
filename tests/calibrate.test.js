// Test-first spec for src/calibrate.js — survey-driven RF calibration.
//
// calibrate() fits the physical propagation model to real survey measurements,
// per band, by least squares. The runtime model (geometry.dbmAt, scaled branch):
//
//   dbm = eirp - [20·log10(f) - 27.55 + 10·n·log10(max(0.5,d))] - Σ(count_m·W_m) + offset
//
// Free parameters per band: n (path-loss exponent), offset (dB, absorbs
// systematic EIRP/antenna/cable error) and W_m (effective wall dB per material,
// = material.loss·bandMult). The fit recovers them from matched points.
//
// Case matrix (happy / boundary / failure / adversarial / invariant / regression):
//   happy      — noiseless synthetic survey recovers the true params exactly
//   happy      — noisy survey recovers within tolerance and rmseAfter < rmseBefore
//   boundary   — exactly enough samples fits; one fewer is 'insufficient'
//   boundary   — a material below minMaterialSamples is held at default, not fitted
//   failure    — empty / all-filtered input never throws; bands are 'insufficient'
//   failure    — distances that don't vary (singular system) → 'degenerate'
//   adversarial— garbage that fits a non-physical n (>5) or offset is 'rejected'
//   adversarial— NaN/negative fields are filtered, don't poison the fit or crash
//   invariant  — an 'ok' fit's n, offset, wall dB are all within physical bounds
//   invariant  — input array is never mutated; a band with no points stays untouched
//   multi-band — 2.4/5/6 are fit independently
//   drift-guard— calibrate's own predictor agrees with the documented formula

import { describe, it, expect } from 'vitest';
import { calibrate, predictDbm } from '../files/src/calibrate.js';
import { WALL_MATERIALS } from '../files/src/geometry.js';

const MATERIALS = Object.keys(WALL_MATERIALS); // drywall, wood, glass, brick, concrete

// Deterministic LCG so noisy cases are reproducible.
function lcg(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296; // [0,1)
  };
}
// Box–Muller using the LCG, for Gaussian measurement noise.
function gauss(rng) {
  const u = Math.max(1e-9, rng()), v = rng();
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
}

// The documented model, used to synthesize measurements from known truth.
function trueDbm({ eirpDbm, freqMhz, distanceM, walls }, { n, offset, W }) {
  const d = Math.max(0.5, distanceM);
  const fspl = 20 * Math.log10(freqMhz) - 27.55 + 10 * n * Math.log10(d);
  let wall = 0;
  for (const m of MATERIALS) wall += (walls[m] || 0) * (W[m] || 0);
  return eirpDbm - fspl - wall + offset;
}

// Build a well-conditioned synthetic survey for one band: varied distances and
// varied wall crossings so n, offset and each W_m are separable.
function survey(band, freqMhz, bandMult, truth, { count = 24, noise = 0, seed = 1 } = {}) {
  const rng = lcg(seed);
  const baseN = 3.0;
  const pts = [];
  for (let i = 0; i < count; i++) {
    const distanceM = 1 + (i % 8) * 2.5 + rng() * 2; // 1..~20 m, spread
    const walls = {};
    // Rotate which materials are crossed so each has >= a few samples.
    for (const m of MATERIALS) walls[m] = 0;
    const m1 = MATERIALS[i % MATERIALS.length];
    walls[m1] = 1 + (i % 2);
    if (i % 3 === 0) walls[MATERIALS[(i + 2) % MATERIALS.length]] = 1;
    const eirpDbm = 23;
    const base = { band, freqMhz, bandMult, baseN, eirpDbm, distanceM, walls };
    const measuredDbm = trueDbm(base, truth) + (noise ? gauss(rng) * noise : 0);
    pts.push({ ...base, measuredDbm });
  }
  return pts;
}

// Effective default wall dB for a band (what rmseBefore / held materials use).
const defW = (bandMult) => Object.fromEntries(MATERIALS.map((m) => [m, WALL_MATERIALS[m].loss * bandMult]));

describe('calibrate — happy path', () => {
  it('recovers true parameters from a noiseless survey', () => {
    const truth = { n: 3.4, offset: -4, W: { ...defW(1.0), drywall: 4, concrete: 13 } };
    const pts = survey('5', 5500, 1.0, truth, { noise: 0 });
    const out = calibrate(pts);
    const fit = out.perBand['5'];
    expect(fit.status).toBe('ok');
    expect(fit.n).toBeCloseTo(3.4, 3);
    expect(fit.offsetDb).toBeCloseTo(-4, 3);
    expect(fit.walls.drywall).toBeCloseTo(4, 2);
    expect(fit.walls.concrete).toBeCloseTo(13, 2);
    expect(fit.rmseAfter).toBeLessThan(1e-6);
  });

  it('recovers within tolerance under measurement noise and improves RMSE', () => {
    const truth = { n: 3.1, offset: -6, W: { ...defW(1.0), drywall: 5, brick: 11 } };
    const pts = survey('5', 5500, 1.0, truth, { noise: 2.5, seed: 7, count: 48 });
    const fit = calibrate(pts).perBand['5'];
    expect(fit.status).toBe('ok');
    expect(fit.n).toBeCloseTo(3.1, 0);
    expect(Math.abs(fit.offsetDb - -6)).toBeLessThan(3);
    expect(fit.rmseAfter).toBeLessThan(fit.rmseBefore);
    expect(fit.r2).toBeGreaterThan(0.6);
  });
});

describe('calibrate — boundary', () => {
  it('fits at exactly the minimum sample count and refuses one below it', () => {
    const truth = { n: 3.0, offset: 0, W: defW(1.0) };
    // No walls → unknowns are just {offset, n} = 2; minSamples = 2 + 3 = 5.
    const mk = (count) => {
      const pts = [];
      for (let i = 0; i < count; i++) {
        pts.push({ band: '5', freqMhz: 5500, bandMult: 1.0, baseN: 3.0, eirpDbm: 23,
          distanceM: 1 + i * 2, walls: {},
          measuredDbm: trueDbm({ eirpDbm: 23, freqMhz: 5500, distanceM: 1 + i * 2, walls: {} }, truth) });
      }
      return pts;
    };
    expect(calibrate(mk(5)).perBand['5'].status).toBe('ok');
    expect(calibrate(mk(4)).perBand['5'].status).toBe('insufficient');
  });

  it('holds a material with too few crossings at its default instead of fitting it', () => {
    const truth = { n: 3.2, offset: -2, W: { ...defW(1.0), drywall: 4 } };
    // Controlled set: drywall crossed throughout (well-sampled), concrete just
    // once — below minMaterialSamples (3), so it must be held at default.
    const pts = [];
    for (let i = 0; i < 20; i++) {
      const walls = { drywall: 1 + (i % 2) };
      if (i === 0) walls.concrete = 1;
      const base = { band: '5', freqMhz: 5500, bandMult: 1.0, baseN: 3.0, eirpDbm: 23,
        distanceM: 2 + i * 1.3, walls };
      pts.push({ ...base, measuredDbm: trueDbm(base, truth) });
    }
    const fit = calibrate(pts).perBand['5'];
    expect(fit.status).toBe('ok');
    expect(fit.fittedMaterials).not.toContain('concrete');
    expect(fit.walls.concrete).toBeCloseTo(WALL_MATERIALS.concrete.loss * 1.0, 6); // held at default
  });
});

describe('calibrate — failure modes', () => {
  it('never throws on empty or fully-filtered input', () => {
    expect(() => calibrate([])).not.toThrow();
    expect(calibrate([]).perBand['5'].status).toBe('insufficient');
    expect(() => calibrate(null)).not.toThrow();
  });

  it('reports a degenerate system when distances do not vary', () => {
    const truth = { n: 3.0, offset: 0, W: defW(1.0) };
    const pts = [];
    for (let i = 0; i < 8; i++) {
      pts.push({ band: '5', freqMhz: 5500, bandMult: 1.0, baseN: 3.0, eirpDbm: 23,
        distanceM: 10, walls: {}, // all identical distance, no walls
        measuredDbm: trueDbm({ eirpDbm: 23, freqMhz: 5500, distanceM: 10, walls: {} }, truth) });
    }
    expect(calibrate(pts).perBand['5'].status).toBe('degenerate');
  });
});

describe('calibrate — adversarial / invariant', () => {
  it('rejects a fit whose exponent is non-physical', () => {
    // A survey generated with n = 8 (impossible indoors) must be rejected, not applied.
    const truth = { n: 8, offset: 0, W: defW(1.0) };
    const pts = survey('5', 5500, 1.0, truth, { noise: 0, count: 24 });
    const fit = calibrate(pts).perBand['5'];
    expect(fit.status).toBe('rejected');
    expect(fit.reason).toMatch(/exponent|n=/i);
  });

  it('filters NaN / negative-distance / out-of-range rows without crashing or poisoning the fit', () => {
    const truth = { n: 3.3, offset: -3, W: { ...defW(1.0), drywall: 4 } };
    const good = survey('5', 5500, 1.0, truth, { noise: 0, count: 24 });
    const bad = [
      { band: '5', freqMhz: 5500, bandMult: 1.0, baseN: 3, eirpDbm: 23, distanceM: -2, walls: {}, measuredDbm: -50 },
      { band: '5', freqMhz: 5500, bandMult: 1.0, baseN: 3, eirpDbm: 23, distanceM: NaN, walls: {}, measuredDbm: -50 },
      { band: '5', freqMhz: 5500, bandMult: 1.0, baseN: 3, eirpDbm: 23, distanceM: 5, walls: {}, measuredDbm: NaN },
    ];
    const fit = calibrate([...bad.slice(0, 1), ...good, ...bad.slice(1)]).perBand['5'];
    expect(fit.status).toBe('ok');
    expect(fit.n).toBeCloseTo(3.3, 2);
    expect(fit.sampleCount).toBe(24);
  });

  it('an ok fit keeps every parameter inside physical bounds', () => {
    const truth = { n: 2.8, offset: 5, W: { ...defW(1.0), drywall: 3, wood: 6, glass: 7 } };
    const pts = survey('5', 5500, 1.0, truth, { noise: 1, seed: 3, count: 40 });
    const fit = calibrate(pts).perBand['5'];
    expect(fit.status).toBe('ok');
    expect(fit.n).toBeGreaterThanOrEqual(1.5);
    expect(fit.n).toBeLessThanOrEqual(5);
    expect(Math.abs(fit.offsetDb)).toBeLessThanOrEqual(20);
    for (const m of MATERIALS) expect(fit.walls[m]).toBeGreaterThanOrEqual(0);
  });

  it('does not mutate the input array and leaves empty bands untouched', () => {
    const truth = { n: 3.0, offset: 0, W: defW(1.0) };
    const pts = survey('5', 5500, 1.0, truth, { noise: 0 });
    const copy = JSON.parse(JSON.stringify(pts));
    const out = calibrate(pts);
    expect(pts).toEqual(copy);
    expect(out.perBand['2.4'].status).toBe('insufficient');
    expect(out.perBand['6'].status).toBe('insufficient');
  });
});

describe('calibrate — multi-band independence', () => {
  it('fits each band from its own points only', () => {
    const t24 = { n: 2.6, offset: -2, W: defW(0.6) };
    const t5 = { n: 3.4, offset: -6, W: defW(1.0) };
    const pts = [
      ...survey('2.4', 2437, 0.6, t24, { noise: 0, count: 24, seed: 11 }),
      ...survey('5', 5500, 1.0, t5, { noise: 0, count: 24, seed: 12 }),
    ];
    const out = calibrate(pts);
    expect(out.perBand['2.4'].n).toBeCloseTo(2.6, 2);
    expect(out.perBand['5'].n).toBeCloseTo(3.4, 2);
  });
});

describe('predictDbm — drift guard', () => {
  it('matches the documented model formula exactly', () => {
    const p = { eirpDbm: 23, freqMhz: 5500, distanceM: 8, walls: { drywall: 2, concrete: 1 } };
    const params = { n: 3.2, offsetDb: -4, walls: { drywall: 4, concrete: 13, wood: 5, glass: 6, brick: 10 } };
    const expected = trueDbm(p, { n: params.n, offset: params.offsetDb, W: params.walls });
    expect(predictDbm(p, params, MATERIALS)).toBeCloseTo(expected, 9);
  });
});
