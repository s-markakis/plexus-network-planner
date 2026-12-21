// Turn a project's floors + imported survey samples into the matched points
// that calibrate() fits. The one judgement here is matching a measured sample
// to the AP it was measuring: we pick the AP predicted strongest at the
// sample's location (uncalibrated model), and let that AP's band be the band —
// the AP's radio is authoritative, so we avoid guessing a band from a channel
// number (6 GHz and 5 GHz channel numbers overlap). A sample that reaches no
// AP is reported unmatched, never invented.
//
// Two honest limitations of this heuristic (the survey CSV carries no ground-
// truth "which AP" label, so there is no way around them here): the match
// relies on the *uncalibrated* model being directionally right, so in a heavy-
// wall building where the model is badly off a sample can be assigned to the
// wrong AP; and a sample beyond every AP's predicted range is dropped as
// unmatched, which skews the fit toward the stronger-signal regime. Both are
// surfaced in the returned counts (unmatched) rather than hidden.
//
// Pure: no DOM. Pixel dimensions come from a `dimsOf(floor)` resolver so this
// stays testable without an image; the app passes its floorDims().

import {
  dbmAt, wallCrossings, effectiveEirp, bandFreqMhz, bandLossMultiplier, bandKey, PROP_N,
} from './geometry.js';

const fin = (x) => typeof x === 'number' && Number.isFinite(x);

/**
 * @param {Array<any>} floors
 * @param {{propagationModel?:string, dimsOf:(f:any)=>{w:number,h:number}}} opts
 * @returns {{points:Array<any>, matched:number, unmatched:number, floorsWithoutScale:number}}
 */
export function buildCalibrationPoints(floors, opts) {
  const model = (opts && opts.propagationModel) || 'logd';
  const dimsOf = opts && opts.dimsOf;
  const baseN = PROP_N[model] ?? PROP_N.logd;
  const points = [];
  let matched = 0, unmatched = 0, floorsWithoutScale = 0;

  for (const f of floors || []) {
    const samples = (f && f.SAMPLES) || [];
    if (!samples.length) continue;
    const scaleM = f.scaleM;
    if (!fin(scaleM) || scaleM <= 0) { floorsWithoutScale++; continue; }
    const metersPerPx = scaleM / 100;              // scaleM is metres per 100 px
    const { w, h } = dimsOf(f);
    const aps = (f.APS || []).filter((a) => a && fin(a.fx) && fin(a.fy) && fin(a.r));
    const walls = f.WALLS || [];

    for (const s of samples) {
      if (!s || !fin(s.fx) || !fin(s.fy) || !fin(s.rssi)) continue;
      const sx = s.fx * w, sy = s.fy * h;
      // Strongest-predicted AP (uncalibrated model) wins the sample.
      let best = null, bestDbm = -Infinity;
      for (const ap of aps) {
        const d = dbmAt(ap, sx, sy, w, h, walls, {
          bandFactor: bandLossMultiplier(ap.freq),
          model, metersPerPx, freqMhz: bandFreqMhz(ap.freq), eirpDbm: effectiveEirp(ap),
        });
        if (d != null && d > bestDbm) { bestDbm = d; best = ap; }
      }
      if (!best) { unmatched++; continue; }
      const ax = best.fx * w, ay = best.fy * h;
      points.push({
        band: bandKey(best.freq),
        distanceM: Math.hypot(sx - ax, sy - ay) * metersPerPx,
        measuredDbm: s.rssi,
        eirpDbm: effectiveEirp(best),
        freqMhz: bandFreqMhz(best.freq),
        bandMult: bandLossMultiplier(best.freq),
        baseN,
        walls: wallCrossings(best, sx, sy, w, h, walls),
      });
      matched++;
    }
  }
  return { points, matched, unmatched, floorsWithoutScale };
}
