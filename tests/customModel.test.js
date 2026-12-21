// Custom-model PoE overrides (issue #2 follow-on: a user-extensible catalog).
//
// A device whose model isn't in the built-in catalog ("custom gear") used to
// draw the model fallback for PoE — a custom AP silently 10 W, a custom camera
// 0 W — which quietly corrupts the switch PoE-budget math. The fix lets any
// AP / camera / AC carry a per-device `poeW` override (the switch pattern,
// which already has poeBudget/ports), resolved by devPoeW().
//
// Acceptance criteria:
//  AC1  devPoeW returns the per-device override when it's a finite number >= 0.
//  AC2  with no override, devPoeW equals the model default (apPoeW/camPoeW/acPoeW).
//  AC3  an explicit 0 override wins over a model that would otherwise draw (no-PoE).
//  AC4  a non-number / negative / NaN / Infinity override is ignored -> model default.
//  AC5  invariant: devPoeW always returns a finite number >= 0, and never throws,
//       even for null/undefined devices.
//  AC6  sanitizeProject coerces a string poeW to a number and drops garbage
//       (poeW rides the existing NUMBER_FIELDS path; untrusted input).

import { describe, it, expect } from 'vitest';
import { devPoeW, apPoeW, camPoeW, acPoeW } from '../files/src/planModel.js';
import { sanitizeProject } from '../files/src/validate.js';

const KNOWN_AP = 'U6 Pro'; // in AP_POE_W

describe('devPoeW — per-device PoE override', () => {
  it('AC1 uses the per-device override when set', () => {
    expect(devPoeW({ model: KNOWN_AP, poeW: 22 }, 'ap')).toBe(22);
    expect(devPoeW({ model: 'Acme-Cam', poeW: 15 }, 'cam')).toBe(15);
    expect(devPoeW({ model: 'Custom/Other', poeW: 7 }, 'ac')).toBe(7);
  });

  it('AC2 falls back to the model default when no override', () => {
    expect(devPoeW({ model: KNOWN_AP }, 'ap')).toBe(apPoeW(KNOWN_AP));
    expect(devPoeW({ model: 'Acme-Cam' }, 'cam')).toBe(camPoeW('Acme-Cam'));
    expect(devPoeW({ model: 'Acme-AC' }, 'ac')).toBe(acPoeW('Acme-AC'));
    // unknown AP model -> AP fallback (10), unknown camera -> 0, unknown AC -> 5
    expect(devPoeW({ model: 'Acme-AP' }, 'ap')).toBe(10);
    expect(devPoeW({ model: 'Acme-Cam' }, 'cam')).toBe(0);
    expect(devPoeW({ model: 'Acme-AC' }, 'ac')).toBe(5);
  });

  it('AC3 an explicit 0 override means no PoE, beating the model default', () => {
    expect(apPoeW(KNOWN_AP)).toBeGreaterThan(0); // the model would otherwise draw
    expect(devPoeW({ model: KNOWN_AP, poeW: 0 }, 'ap')).toBe(0);
  });

  it('AC4 ignores an invalid override and falls back to the model default', () => {
    for (const bad of [-5, NaN, Infinity, -Infinity, '22', null, undefined, {}, []]) {
      expect(devPoeW({ model: KNOWN_AP, poeW: bad }, 'ap')).toBe(apPoeW(KNOWN_AP));
    }
  });

  it('AC5 invariant: always finite >= 0, never throws, tolerates null device', () => {
    expect(devPoeW(undefined, 'ap')).toBe(10);
    expect(devPoeW(null, 'cam')).toBe(0);
    for (const kind of ['ap', 'cam', 'ac', 'sw', 'nonsense']) {
      for (const dev of [undefined, null, {}, { model: 'x' }, { poeW: 9 }, { poeW: -1 }, { model: 'x', poeW: 'bad' }]) {
        const w = devPoeW(dev, kind);
        expect(Number.isFinite(w)).toBe(true);
        expect(w).toBeGreaterThanOrEqual(0);
      }
    }
  });
});

describe('sanitizeProject — poeW is validated as untrusted number input', () => {
  const proj = (cam) => ({ version: 11, floors: [{ id: 'f', name: 'G', CAMS: [cam] }] });

  it('AC6 coerces a numeric string and drops non-numeric garbage', () => {
    const [num] = sanitizeProject(proj({ id: 'c1', model: 'Acme', fx: 0.5, fy: 0.5, poeW: '15' }));
    expect(num.floors[0].CAMS[0].poeW).toBe(15);

    const [bad] = sanitizeProject(proj({ id: 'c2', model: 'Acme', fx: 0.5, fy: 0.5, poeW: 'abc' }));
    expect(bad.floors[0].CAMS[0].poeW).toBeUndefined();
  });
});
