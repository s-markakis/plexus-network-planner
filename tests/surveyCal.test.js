// Test-first spec for src/surveyCal.js — turning a project's floors + survey
// samples into the matched points calibrate() consumes.
//
// Matching rule: a sample belongs to the AP that is predicted strongest at the
// sample's location (the match also decides the band — AP freq is authoritative,
// so no fragile channel→band guessing). Only floors with a real scale take part;
// samples that reach no AP are reported as unmatched, never fabricated.

import { describe, it, expect } from 'vitest';
import { buildCalibrationPoints } from '../files/src/surveyCal.js';
import { effectiveEirp, bandFreqMhz, bandLossMultiplier } from '../files/src/geometry.js';

const dimsOf = () => ({ w: 1000, h: 1000 });

// One AP at the left-centre, one sample 150 px to its right (within range),
// one wall (drywall) between them. scaleM = 5 → metersPerPx 0.05 → 7.5 m.
function floor(extra = {}) {
  return {
    scaleM: 5,
    APS: [{ id: 'a1', fx: 0.1, fy: 0.5, r: 600, freq: '5 GHz only', txPowerDbm: 20, antennaGainDbi: 3 }],
    WALLS: [{ fx1: 0.175, fy1: 0, fx2: 0.175, fy2: 1, material: 'drywall' }],
    SAMPLES: [{ fx: 0.25, fy: 0.5, rssi: -58, channel: '36' }],
    ...extra,
  };
}

describe('buildCalibrationPoints', () => {
  it('builds one matched point with the right distance, eirp, band and wall count', () => {
    const out = buildCalibrationPoints([floor()], { propagationModel: 'logd', dimsOf });
    expect(out.matched).toBe(1);
    expect(out.unmatched).toBe(0);
    expect(out.points).toHaveLength(1);
    const p = out.points[0];
    expect(p.band).toBe('5');
    expect(p.measuredDbm).toBe(-58);
    expect(p.distanceM).toBeCloseTo(150 * 0.05, 6);       // 7.5 m
    expect(p.eirpDbm).toBe(effectiveEirp(floor().APS[0])); // 23
    expect(p.freqMhz).toBe(bandFreqMhz('5 GHz only'));
    expect(p.bandMult).toBe(bandLossMultiplier('5 GHz only'));
    expect(p.walls.drywall).toBe(1);
  });

  it('matches a sample to the strongest-predicted AP, which sets the band', () => {
    const f = floor({
      APS: [
        { id: 'far', fx: 0.9, fy: 0.5, r: 600, freq: '2.4 GHz only', txPowerDbm: 20 },
        { id: 'near', fx: 0.2, fy: 0.5, r: 600, freq: '5 GHz only', txPowerDbm: 20 },
      ],
      WALLS: [],
      SAMPLES: [{ fx: 0.25, fy: 0.5, rssi: -50, channel: '1' }], // channel says 2.4, but 'near' is 5 GHz
    });
    const out = buildCalibrationPoints([f], { propagationModel: 'logd', dimsOf });
    expect(out.points[0].band).toBe('5'); // decided by the matched AP, not the channel field
  });

  it('skips floors without a real scale and counts samples that reach no AP', () => {
    const noScale = floor({ scaleM: 0 });
    const outOfRange = floor({ SAMPLES: [{ fx: 0.99, fy: 0.99, rssi: -90, channel: '36' }] });
    const out = buildCalibrationPoints([noScale, outOfRange], { propagationModel: 'logd', dimsOf });
    expect(out.floorsWithoutScale).toBe(1);
    expect(out.matched).toBe(0);
    expect(out.unmatched).toBe(1);
  });

  it('ignores samples with no finite RSSI and never throws on empty input', () => {
    expect(() => buildCalibrationPoints([], { dimsOf })).not.toThrow();
    expect(buildCalibrationPoints([], { dimsOf }).points).toEqual([]);
    const f = floor({ SAMPLES: [{ fx: 0.25, fy: 0.5, rssi: NaN }] });
    expect(buildCalibrationPoints([f], { propagationModel: 'logd', dimsOf }).points).toHaveLength(0);
  });

  it('carries the current model exponent as baseN for the before-RMSE', () => {
    const out = buildCalibrationPoints([floor()], { propagationModel: 'itu-indoor', dimsOf });
    expect(out.points[0].baseN).toBeCloseTo(3.0, 6); // PROP_N['itu-indoor']
  });
});
