// Cable Run Management (issue #17). A cable run is a device wired to its switch
// (dev.swId); by default it is drawn straight, but the installer can bend it
// around obstacles with waypoints and mark it existing vs new for the field
// crew. All of this is stored on the device object, so old project files (no
// waypoints, no status) keep working unchanged.
//
// Waypoints and status come from untrusted project files — every function here
// repairs its input and never throws (same contract as circuits.normalizeCircuits).

import { runLengthM } from './network.js';

// A sane ceiling: a run that needs more than this many bends is a drawing, not
// a cable. Caps untrusted files too.
export const MAX_WAYPOINTS = 24;

const clamp01 = (n) => (n < 0 ? 0 : n > 1 ? 1 : n);

/** Repair an untrusted waypoint list into ordered {fx,fy} points in [0,1]. */
export function normalizeWaypoints(raw) {
  if (!Array.isArray(raw)) return [];
  const out = [];
  for (const p of raw) {
    if (out.length >= MAX_WAYPOINTS) break;
    if (!p || typeof p !== 'object') continue;
    const fx = Number(p.fx), fy = Number(p.fy);
    if (!Number.isFinite(fx) || !Number.isFinite(fy)) continue;
    out.push({ fx: clamp01(fx), fy: clamp01(fy) });
  }
  return out;
}

/** The run's install status. Only 'existing' is special; everything else is 'new'. */
export function cableStatus(dev) {
  return dev && dev.cableStatus === 'existing' ? 'existing' : 'new';
}

/** Ordered points of the run: device → bend waypoints → switch. */
export function routePoints(dev, sw) {
  return [
    { fx: dev.fx, fy: dev.fy },
    ...normalizeWaypoints(dev && dev.cableWaypoints),
    { fx: sw.fx, fy: sw.fy },
  ];
}

/**
 * Length of a polyline run in metres, routing factor applied to the whole run.
 * Fewer than two points is a zero-length run.
 * @param {Array<{fx:number,fy:number}>} points
 */
export function routeLengthM(points, w, h, scaleM, factor = 1) {
  if (!Array.isArray(points) || points.length < 2) return 0;
  let total = 0;
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1], b = points[i];
    total += runLengthM(a.fx, a.fy, b.fx, b.fy, w, h, scaleM, factor);
  }
  return total;
}

// Pixel distance from point (px,py) to segment a→b. Pixel space so the pick
// matches what the installer sees on a non-square plan.
function segDistPx(ax, ay, bx, by, px, py) {
  const dx = bx - ax, dy = by - ay;
  const len2 = dx * dx + dy * dy;
  let t = len2 > 0 ? ((px - ax) * dx + (py - ay) * dy) / len2 : 0;
  t = t < 0 ? 0 : t > 1 ? 1 : t;
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
}

/** Index of the run segment nearest a click; 0 for a straight/degenerate run. */
export function nearestSegmentIndex(points, fx, fy, w, h) {
  if (!Array.isArray(points) || points.length < 2) return 0;
  const px = fx * w, py = fy * h;
  let best = 0, bestD = Infinity;
  for (let i = 0; i < points.length - 1; i++) {
    const d = segDistPx(points[i].fx * w, points[i].fy * h, points[i + 1].fx * w, points[i + 1].fy * h, px, py);
    if (d < bestD) { bestD = d; best = i; }
  }
  return best;
}

/**
 * Add a bend at (fx,fy) on the segment of dev→switch nearest the click.
 * Returns a fresh, clamped, capped waypoint list (does not mutate dev).
 */
export function insertWaypoint(dev, sw, fx, fy, w, h) {
  const idx = nearestSegmentIndex(routePoints(dev, sw), fx, fy, w, h);
  const wps = normalizeWaypoints(dev && dev.cableWaypoints);
  wps.splice(idx, 0, { fx: clamp01(Number(fx)), fy: clamp01(Number(fy)) });
  return normalizeWaypoints(wps);
}
