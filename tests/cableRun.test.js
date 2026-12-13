import { describe, it, expect } from 'vitest';
import {
  MAX_WAYPOINTS,
  normalizeWaypoints,
  cableStatus,
  routePoints,
  routeLengthM,
  nearestSegmentIndex,
  insertWaypoint,
} from '../files/src/cableRun.js';

// Cable Run Management (issue #17). Pure logic:
//  - a cable run is device → [optional bend waypoints] → switch
//  - waypoints come from untrusted project files, so normalizeWaypoints must
//    never throw and must clamp/drop junk (mirrors circuits.normalizeCircuits)
//  - routeLengthM sums the polyline segments (straight 2-point run === runLengthM)
//  - cableStatus drives the existing-vs-new colour; default 'new'
//
// Case matrix per function: happy / boundary / failure / adversarial / invariant.

describe('normalizeWaypoints', () => {
  it('keeps valid fractional points in order (happy)', () => {
    const wps = [{ fx: 0.2, fy: 0.3 }, { fx: 0.5, fy: 0.6 }];
    expect(normalizeWaypoints(wps)).toEqual([{ fx: 0.2, fy: 0.3 }, { fx: 0.5, fy: 0.6 }]);
  });

  it('clamps out-of-range coordinates to [0,1] (boundary)', () => {
    expect(normalizeWaypoints([{ fx: -0.5, fy: 2 }])).toEqual([{ fx: 0, fy: 1 }]);
    expect(normalizeWaypoints([{ fx: 0, fy: 1 }])).toEqual([{ fx: 0, fy: 1 }]);
  });

  it('returns [] for non-arrays and nullish (failure)', () => {
    expect(normalizeWaypoints(null)).toEqual([]);
    expect(normalizeWaypoints(undefined)).toEqual([]);
    expect(normalizeWaypoints('x')).toEqual([]);
    expect(normalizeWaypoints({ fx: 0.1, fy: 0.1 })).toEqual([]);
  });

  it('drops entries that are not finite-coordinate points (failure)', () => {
    const raw = [
      { fx: 0.4, fy: 0.4 },
      { fx: 'a', fy: 0.1 },
      { fx: 0.1 },
      null,
      42,
      { fx: NaN, fy: 0.2 },
      { fx: Infinity, fy: 0.2 },
    ];
    expect(normalizeWaypoints(raw)).toEqual([{ fx: 0.4, fy: 0.4 }]);
  });

  it('caps the number of waypoints at MAX_WAYPOINTS (adversarial)', () => {
    const raw = Array.from({ length: MAX_WAYPOINTS + 50 }, () => ({ fx: 0.5, fy: 0.5 }));
    expect(normalizeWaypoints(raw)).toHaveLength(MAX_WAYPOINTS);
  });

  it('never throws on arbitrary garbage (invariant)', () => {
    for (const g of [[{}], [[]], [Symbol()], [() => {}], [{ fx: {}, fy: [] }]]) {
      expect(() => normalizeWaypoints(g)).not.toThrow();
    }
  });
});

describe('cableStatus', () => {
  it("returns 'existing' only when explicitly set (happy)", () => {
    expect(cableStatus({ cableStatus: 'existing' })).toBe('existing');
  });
  it("defaults to 'new' (boundary/failure)", () => {
    expect(cableStatus({})).toBe('new');
    expect(cableStatus({ cableStatus: 'nonsense' })).toBe('new');
    expect(cableStatus(null)).toBe('new');
    expect(cableStatus(undefined)).toBe('new');
  });
});

describe('routePoints', () => {
  it('orders device → waypoints → switch (happy)', () => {
    const dev = { fx: 0, fy: 0, cableWaypoints: [{ fx: 0.5, fy: 0 }] };
    const sw = { fx: 1, fy: 0 };
    expect(routePoints(dev, sw)).toEqual([
      { fx: 0, fy: 0 },
      { fx: 0.5, fy: 0 },
      { fx: 1, fy: 0 },
    ]);
  });
  it('is a straight two-point run when there are no waypoints (boundary)', () => {
    expect(routePoints({ fx: 0, fy: 0 }, { fx: 1, fy: 1 })).toEqual([
      { fx: 0, fy: 0 },
      { fx: 1, fy: 1 },
    ]);
  });
  it('sanitizes untrusted waypoints before use (adversarial)', () => {
    const dev = { fx: 0, fy: 0, cableWaypoints: [{ fx: 2, fy: -1 }, 'junk', null] };
    expect(routePoints(dev, { fx: 1, fy: 1 })).toEqual([
      { fx: 0, fy: 0 },
      { fx: 1, fy: 0 },
      { fx: 1, fy: 1 },
    ]);
  });
});

describe('routeLengthM', () => {
  it('a straight two-point run equals the direct distance (happy)', () => {
    // 0.5 of 1000px = 500px = 500m at 100 m/100px, factor 1
    const pts = [{ fx: 0.5, fy: 0 }, { fx: 0, fy: 0 }];
    expect(routeLengthM(pts, 1000, 1000, 100, 1)).toBe(500);
  });
  it('sums polyline segments (happy)', () => {
    // L-shape: (0,0)->(0.5,0)=500m, (0.5,0)->(0.5,0.5)=500m  => 1000m
    const pts = [{ fx: 0, fy: 0 }, { fx: 0.5, fy: 0 }, { fx: 0.5, fy: 0.5 }];
    expect(routeLengthM(pts, 1000, 1000, 100, 1)).toBeCloseTo(1000);
  });
  it('applies the routing factor to the whole polyline (boundary)', () => {
    const pts = [{ fx: 0, fy: 0 }, { fx: 0.5, fy: 0 }, { fx: 0.5, fy: 0.5 }];
    expect(routeLengthM(pts, 1000, 1000, 100, 1.3)).toBeCloseTo(1300);
  });
  it('is 0 for fewer than two points (failure)', () => {
    expect(routeLengthM([], 1000, 1000, 100, 1)).toBe(0);
    expect(routeLengthM([{ fx: 0.5, fy: 0.5 }], 1000, 1000, 100, 1)).toBe(0);
  });
  it('honours each floor’s own scale (invariant)', () => {
    const pts = [{ fx: 0.5, fy: 0 }, { fx: 0, fy: 0 }];
    // 500px at 50 m/100px = 250m
    expect(routeLengthM(pts, 1000, 1000, 50, 1)).toBe(250);
  });
});

describe('nearestSegmentIndex', () => {
  // points: [dev, wp0, switch] — segment 0 = dev→wp0, segment 1 = wp0→switch
  const pts = [{ fx: 0, fy: 0 }, { fx: 0.5, fy: 0 }, { fx: 1, fy: 0 }];
  it('picks the segment under the click (happy)', () => {
    expect(nearestSegmentIndex(pts, 0.25, 0.01, 1000, 1000)).toBe(0);
    expect(nearestSegmentIndex(pts, 0.75, 0.01, 1000, 1000)).toBe(1);
  });
  it('is 0 for a straight two-point run (boundary)', () => {
    expect(nearestSegmentIndex([{ fx: 0, fy: 0 }, { fx: 1, fy: 1 }], 0.5, 0.5, 1000, 1000)).toBe(0);
  });
  it('returns 0 for degenerate input (failure)', () => {
    expect(nearestSegmentIndex([{ fx: 0, fy: 0 }], 0.5, 0.5, 1000, 1000)).toBe(0);
    expect(nearestSegmentIndex([], 0.5, 0.5, 1000, 1000)).toBe(0);
  });
});

describe('insertWaypoint', () => {
  const sw = { fx: 1, fy: 0 };
  it('adds a bend on a straight run (happy)', () => {
    const dev = { fx: 0, fy: 0 };
    expect(insertWaypoint(dev, sw, 0.5, 0.2, 1000, 1000)).toEqual([{ fx: 0.5, fy: 0.2 }]);
  });
  it('inserts into the correct segment, preserving order (happy)', () => {
    const dev = { fx: 0, fy: 0, cableWaypoints: [{ fx: 0.5, fy: 0 }] };
    // click near the second segment (wp0→switch) → new point goes after wp0
    expect(insertWaypoint(dev, sw, 0.75, 0.2, 1000, 1000)).toEqual([
      { fx: 0.5, fy: 0 },
      { fx: 0.75, fy: 0.2 },
    ]);
    // click near the first segment (dev→wp0) → new point goes before wp0
    expect(insertWaypoint(dev, sw, 0.25, 0.2, 1000, 1000)).toEqual([
      { fx: 0.25, fy: 0.2 },
      { fx: 0.5, fy: 0 },
    ]);
  });
  it('clamps the inserted point and never exceeds MAX_WAYPOINTS (adversarial/invariant)', () => {
    const dev = { fx: 0, fy: 0, cableWaypoints: Array.from({ length: MAX_WAYPOINTS }, () => ({ fx: 0.5, fy: 0.5 })) };
    const out = insertWaypoint(dev, sw, 2, -1, 1000, 1000);
    expect(out.length).toBe(MAX_WAYPOINTS);
    expect(out.every((p) => p.fx >= 0 && p.fx <= 1 && p.fy >= 0 && p.fy <= 1)).toBe(true);
  });
});
