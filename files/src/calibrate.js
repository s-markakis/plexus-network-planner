// Survey-driven RF calibration. Fits the physical propagation model to real
// measured survey points, per band, by least squares — so a prediction stops
// being a textbook guess and becomes a model tuned to *this* building.
//
// The runtime model (geometry.dbmAt, scaled branch) is:
//
//   dbm = eirp - [20·log10(f) - 27.55 + 10·n·log10(max(0.5,d))] - Σ(count_m·W_m) + offset
//
// Free parameters per band: n (path-loss exponent), offset (dB — absorbs
// systematic EIRP/antenna/cable error) and W_m (effective wall dB per material,
// i.e. material.loss·bandMult). Rearranged so the unknowns are linear:
//
//   y := measured - eirp + 20·log10(f) - 27.55
//   y = offset·1 + n·(-10·log10(d)) + Σ_m W_m·(-count_m)
//
// which is an ordinary least-squares problem. A material with too few crossings
// in the data is held at its default (dropped from the fit) so one stray sample
// can't dictate a wall's loss; a fit that lands outside physical bounds is
// rejected rather than silently applied (bad survey data must not corrupt the
// model). Pure: no DOM, no project/app types.

import { WALL_MATERIALS } from './geometry.js';

const MATERIALS = Object.keys(WALL_MATERIALS);
const BANDS = ['2.4', '5', '6'];

const DEFAULTS = {
  minMaterialSamples: 3,   // crossings needed before a material is fitted, not held
  marginSamples: 3,        // samples required beyond the number of unknowns
  floorSamples: 5,         // never fit a band with fewer points than this
  nMin: 1.5, nMax: 5,      // indoor path-loss exponent, physical range
  offsetAbsMax: 20,        // |offset| dB
  wallMin: 0, wallMax: 40, // effective per-wall dB
};

const fin = (x) => typeof x === 'number' && Number.isFinite(x);

/**
 * Predicted RSSI (dBm) for one point under a parameter set. The single source
 * of the calibrated model formula — geometry.dbmAt must agree with it (see the
 * drift-guard test and the geometry integration test).
 * @param {{eirpDbm:number, freqMhz:number, distanceM:number, walls:Object}} p
 * @param {{n:number, offsetDb:number, walls:Object}} params
 * @param {string[]=} materials
 * @returns {number}
 */
export function predictDbm(p, params, materials = MATERIALS) {
  const d = Math.max(0.5, p.distanceM);
  const fspl = 20 * Math.log10(p.freqMhz) - 27.55 + 10 * params.n * Math.log10(d);
  let wall = 0;
  for (const m of materials) wall += (p.walls[m] || 0) * (params.walls[m] || 0);
  return p.eirpDbm - fspl - wall + params.offsetDb;
}

// Solve A·x = b for a small symmetric system via Gaussian elimination with
// partial pivoting. Returns null if the matrix is singular (degenerate data).
function solve(A, b) {
  const n = b.length;
  const M = A.map((row, i) => [...row, b[i]]);
  for (let col = 0; col < n; col++) {
    let piv = col;
    for (let r = col + 1; r < n; r++) if (Math.abs(M[r][col]) > Math.abs(M[piv][col])) piv = r;
    if (Math.abs(M[piv][col]) < 1e-9) return null;
    [M[col], M[piv]] = [M[piv], M[col]];
    for (let r = 0; r < n; r++) {
      if (r === col) continue;
      const f = M[r][col] / M[col][col];
      for (let c = col; c <= n; c++) M[r][c] -= f * M[col][c];
    }
  }
  return M.map((row, i) => row[n] / row[i]);
}

// Ordinary least squares: minimise ‖Xβ − y‖ via the normal equations
// (XᵀX)β = Xᵀy. X is tall (rows = samples, cols = unknowns).
function ols(X, y) {
  const rows = X.length, cols = X[0].length;
  const XtX = Array.from({ length: cols }, () => new Array(cols).fill(0));
  const Xty = new Array(cols).fill(0);
  for (let r = 0; r < rows; r++) {
    for (let i = 0; i < cols; i++) {
      Xty[i] += X[r][i] * y[r];
      for (let j = 0; j < cols; j++) XtX[i][j] += X[r][i] * X[r][j];
    }
  }
  return solve(XtX, Xty);
}

function rmse(points, params, materials) {
  let s = 0;
  for (const p of points) { const e = predictDbm(p, params, materials) - p.measuredDbm; s += e * e; }
  return Math.sqrt(s / points.length);
}

// Fit one band's points. Returns a status object (never throws).
function fitBand(points, cfg) {
  const n = points.length;
  if (!n) return { status: 'insufficient', reason: 'no measurements for this band', sampleCount: 0 };

  const bandMult = fin(points[0].bandMult) ? points[0].bandMult : 1;
  const baseN = fin(points[0].baseN) ? points[0].baseN : 3;
  const defaultWalls = Object.fromEntries(MATERIALS.map((m) => [m, WALL_MATERIALS[m].loss * bandMult]));

  // Which materials have enough crossings to fit; the rest are held at default.
  const crossings = Object.fromEntries(MATERIALS.map((m) => [m, 0]));
  for (const p of points) for (const m of MATERIALS) if ((p.walls[m] || 0) > 0) crossings[m]++;
  const fitted = MATERIALS.filter((m) => crossings[m] >= cfg.minMaterialSamples);

  const unknowns = 2 + fitted.length; // offset, n, + one per fitted material
  const minSamples = Math.max(cfg.floorSamples, unknowns + cfg.marginSamples);
  if (n < minSamples) {
    return { status: 'insufficient', reason: `need ≥ ${minSamples} samples (have ${n})`, sampleCount: n };
  }

  // Design matrix. Columns: [1(offset), -10·log10(d), -count_m for each fitted m].
  // Held materials go into the known term on the left of y.
  const X = [], Y = [];
  for (const p of points) {
    const d = Math.max(0.5, p.distanceM);
    let known = p.measuredDbm - p.eirpDbm + 20 * Math.log10(p.freqMhz) - 27.55;
    for (const m of MATERIALS) if (!fitted.includes(m)) known += (p.walls[m] || 0) * defaultWalls[m];
    Y.push(known);
    const row = [1, -10 * Math.log10(d)];
    for (const m of fitted) row.push(-(p.walls[m] || 0));
    X.push(row);
  }

  const beta = ols(X, Y);
  if (!beta) return { status: 'degenerate', reason: 'measurements do not vary enough to fit (try more spread in distance)', sampleCount: n };

  const offsetDb = beta[0];
  const nFit = beta[1];
  const walls = { ...defaultWalls };
  fitted.forEach((m, i) => { walls[m] = beta[2 + i]; });

  // Physical-bounds gate — reject rather than apply a non-physical fit.
  if (nFit < cfg.nMin || nFit > cfg.nMax) {
    return { status: 'rejected', reason: `path-loss exponent n=${nFit.toFixed(2)} is outside the physical range [${cfg.nMin}, ${cfg.nMax}] — the survey is too noisy or mismatched to trust`, sampleCount: n };
  }
  if (Math.abs(offsetDb) > cfg.offsetAbsMax) {
    return { status: 'rejected', reason: `offset ${offsetDb.toFixed(1)} dB exceeds ±${cfg.offsetAbsMax} dB — check that samples are matched to the right AP`, sampleCount: n };
  }
  for (const m of fitted) {
    if (walls[m] < cfg.wallMin || walls[m] > cfg.wallMax) {
      return { status: 'rejected', reason: `fitted ${m} wall loss ${walls[m].toFixed(1)} dB is outside [${cfg.wallMin}, ${cfg.wallMax}] dB`, sampleCount: n };
    }
  }

  const before = { n: baseN, offsetDb: 0, walls: defaultWalls };
  const after = { n: nFit, offsetDb, walls };
  const rmseBefore = rmse(points, before, MATERIALS);
  const rmseAfter = rmse(points, after, MATERIALS);
  // R² of the fit against the measurements.
  const mean = Y.reduce((a, b) => a + b, 0) / n; // note: against raw measured below
  let ssTot = 0, ssRes = 0;
  const mMeas = points.reduce((a, p) => a + p.measuredDbm, 0) / n;
  for (const p of points) {
    ssTot += (p.measuredDbm - mMeas) ** 2;
    ssRes += (p.measuredDbm - predictDbm(p, after, MATERIALS)) ** 2;
  }
  const r2 = ssTot > 0 ? 1 - ssRes / ssTot : 1;
  void mean;

  return {
    status: 'ok', n: nFit, offsetDb, walls, fittedMaterials: fitted,
    sampleCount: n, rmseBefore, rmseAfter, r2,
  };
}

/**
 * Fit the propagation model to matched survey points, independently per band.
 * Each point is already matched to its AP (distance, EIRP, band, wall-crossing
 * counts by material resolved by the caller).
 *
 * @param {Array<{band:string, distanceM:number, measuredDbm:number, eirpDbm:number,
 *   freqMhz:number, bandMult:number, baseN?:number, walls:Object}>} points
 * @param {Partial<typeof DEFAULTS>} [opts]
 * @returns {{totalPoints:number, usedPoints:number, perBand:Object<string,Object>}}
 */
export function calibrate(points, opts = {}) {
  const cfg = { ...DEFAULTS, ...opts };
  const list = Array.isArray(points) ? points : [];

  // Filter unusable rows up front — they must not reach the fit.
  const clean = list.filter((p) =>
    p && BANDS.includes(p.band) &&
    fin(p.distanceM) && p.distanceM > 0 &&
    fin(p.measuredDbm) && fin(p.eirpDbm) &&
    fin(p.freqMhz) && p.freqMhz > 0 &&
    p.walls && typeof p.walls === 'object');

  const perBand = {};
  for (const band of BANDS) {
    perBand[band] = fitBand(clean.filter((p) => p.band === band), cfg);
  }
  return { totalPoints: list.length, usedPoints: clean.length, perBand };
}
