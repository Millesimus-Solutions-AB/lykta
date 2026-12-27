// LoRa coverage model for Meshtastic on 869.525 MHz (EU_868), street-level receivers.
// Runs as a Web Worker in the page, or in Node for checks (globalThis.CoverageModel).
//
// For every 10 m cell it traces a straight ray to each node and combines two ways the signal can get there:
//   through buildings: free space + a loss per exterior wall (by material) + a loss per metre inside
//   over them:         free space + knife-edge diffraction over terrain and roofs (Deygout, up to 3 edges)
// Each building in the way beyond the third adds a little more (P.clutter). The two are added as powers. Reflections along streets are not modelled, so narrow streets come out a bit
// worse than in reality; open water and hilltops come out about right.
'use strict';
const R = 4;                  // raster of terrain and buildings, metres
const STEP = 5;               // ray sampling, metres
const CELL = 10;              // coverage cell, metres
const FREQ = 869.525;         // MHz
const LAMBDA = 299.792458 / FREQ;

let G = null;
let S = new Float32Array(4096);

function inside(xs, ys, x, y) {
  let c = false;
  for (let i = 0, j = xs.length - 1; i < xs.length; j = i++)
    if ((ys[i] > y) !== (ys[j] > y) && x < ((xs[j] - xs[i]) * (y - ys[i])) / (ys[j] - ys[i]) + xs[i]) c = !c;
  return c;
}

function init(terrain, buildings) {
  const W = buildings.W, H = buildings.H, gx = Math.ceil(W / R), gy = Math.ceil(H / R);
  const gz = new Float32Array(gx * gy), bh = new Float32Array(gx * gy), bm = new Uint8Array(gx * gy);
  const bid = new Int32Array(gx * gy).fill(-1);
  const { nx, ny, h } = terrain;
  for (let j = 0; j < gy; j++) for (let i = 0; i < gx; i++) {
    const fx = Math.min(nx - 1.0001, (((i + 0.5) * R) / W) * (nx - 1)), fy = Math.min(ny - 1.0001, (((j + 0.5) * R) / H) * (ny - 1));
    const x0 = Math.floor(fx), y0 = Math.floor(fy), tx = fx - x0, ty = fy - y0;
    const a = h[y0 * nx + x0], b = h[y0 * nx + x0 + 1], c = h[(y0 + 1) * nx + x0], d = h[(y0 + 1) * nx + x0 + 1];
    gz[j * gx + i] = (a * (1 - tx) + b * tx) * (1 - ty) + (c * (1 - tx) + d * tx) * ty;
  }
  buildings.b.forEach((b, id) => {
    const xs = [], ys = [];
    for (let k = 2; k < b.length; k += 2) { xs.push(b[k] / 10); ys.push(b[k + 1] / 10); }
    const i0 = Math.max(0, Math.floor(Math.min(...xs) / R)), i1 = Math.min(gx - 1, Math.floor(Math.max(...xs) / R));
    const j0 = Math.max(0, Math.floor(Math.min(...ys) / R)), j1 = Math.min(gy - 1, Math.floor(Math.max(...ys) / R));
    for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++)
      if (inside(xs, ys, (i + 0.5) * R, (j + 0.5) * R)) { const c = j * gx + i; bh[c] = b[0] / 10; bm[c] = b[1]; bid[c] = id; }
  });
  G = { W, H, gx, gy, gz, bh, bm, bid, cx: Math.floor(W / CELL), cy: Math.floor(H / CELL) };
  // Per coverage cell: 0 outdoors, 1 inside a building, 2 water.
  const kind = new Uint8Array(G.cx * G.cy);
  for (let j = 0; j < G.cy; j++) for (let i = 0; i < G.cx; i++) {
    const c = at((i + 0.5) * CELL, (j + 0.5) * CELL);
    kind[j * G.cx + i] = bid[c] >= 0 ? 1 : gz[c] < 0.5 ? 2 : 0;
  }
  return { cx: G.cx, cy: G.cy, cell: CELL, kind };
}

const at = (x, y) => {
  const i = Math.min(G.gx - 1, Math.max(0, Math.floor(x / R))), j = Math.min(G.gy - 1, Math.max(0, Math.floor(y / R)));
  return j * G.gx + i;
};
/** Ground height, building height, building id and material at a point. */
function probe(x, y) {
  const c = at(x, y);
  return { ground: G.gz[c], height: G.bh[c], id: G.bid[c], mat: G.bm[c] };
}

const J = (v) => (v <= -0.78 ? 0 : 6.9 + 20 * Math.log10(Math.sqrt((v - 0.1) ** 2 + 1) + v - 0.1));

/** Excess loss over free space (dB) between two points, without the walls of the end points' own buildings. */
function excess(T, X, P) {
  const dx = X.x - T.x, dy = X.y - T.y, D = Math.hypot(dx, dy);
  const n = Math.max(2, Math.ceil(D / STEP)), ds = D / n;
  if (S.length < n + 1) S = new Float32Array(n + 1);
  const wall = P.wall;
  let pen = 0, cur = -1, curMat = 0, blocked = false, roofs = 0, lastRoof = -1;
  for (let k = 1; k < n; k++) {
    const t = k / n, c = at(T.x + dx * t, T.y + dy * t);
    const g = G.gz[c], b = G.bid[c], own = b >= 0 && (b === T.bid || b === X.bid);
    const top = g + (b >= 0 && !own ? G.bh[c] : 0);
    S[k] = top;
    const z = T.z + (X.z - T.z) * t;
    if (z < g - 1) blocked = true; // through the hill itself
    if (b >= 0 && !own && top > z && b !== lastRoof) { roofs++; lastRoof = b; } // buildings in the way
    const inB = b >= 0 && !own && z < top ? b : -1;
    if (inB !== cur) {
      if (cur >= 0 && inB >= 0) pen += Math.max(wall[curMat], wall[G.bm[c]]); // shared wall between neighbours
      else if (cur >= 0) pen += wall[curMat];
      else pen += wall[G.bm[c]];
      cur = inB; curMat = inB >= 0 ? G.bm[c] : 0;
    }
    if (inB >= 0) pen += P.perM * ds;
  }
  if (cur >= 0) pen += wall[curMat];
  S[0] = T.z; S[n] = X.z;
  const edge = (a, za, b, zb) => {
    let best = -Infinity, bi = -1;
    const dAB = (b - a) * ds;
    for (let k = a + 1; k < b; k++) {
      const d1 = (k - a) * ds, d2 = (b - k) * ds;
      const v = (S[k] - (za + ((zb - za) * d1) / dAB)) * Math.sqrt((2 * dAB) / (LAMBDA * d1 * d2));
      if (v > best) { best = v; bi = k; }
    }
    return [best, bi];
  };
  let dif = 0;
  const [v, m] = edge(0, T.z, n, X.z);
  if (v > -0.78) dif = J(v) + J(edge(0, T.z, m, S[m])[0]) + J(edge(m, S[m], n, X.z)[0]);
  // Three edges understate the loss over many rows of roofs: a little more for each further building in the way.
  dif += P.clutter * Math.max(0, roofs - 3);
  const viaWalls = blocked ? Infinity : pen;
  const ex = -10 * Math.log10(10 ** (-viaWalls / 10) + 10 ** (-dif / 10));
  return { ex, d3: Math.max(1, Math.hypot(D, X.z - T.z)) };
}
const fspl = (d) => 20 * Math.log10(d) + 20 * Math.log10(FREQ) - 27.55;

/** Where a node's antenna is, and what its own mounting adds. */
function nodeGeom(n, P) {
  const p = probe(n.x, n.y);
  if (n.mount === 'roof') return { x: n.x, y: n.y, z: p.ground + p.height + P.mast, bid: -1, gain: P.roofGain, own: 0 };
  const indoors = p.id >= 0;
  const h = indoors ? Math.min(n.h, Math.max(1.2, p.height - 1)) : n.h;
  return { x: n.x, y: n.y, z: p.ground + h, bid: indoors ? p.id : -1, gain: P.windowGain, own: indoors ? P.window : 0 };
}

/** Coverage: link margin (dB above the radio's sensitivity) from a tracker in each cell to the best reachable node. */
function run(P, nodes, progress) {
  const geo = nodes.map((n) => nodeGeom(n, P));
  // Which nodes reach the first one (the home gateway), directly or through each other.
  const link = (a, b) => {
    const { ex, d3 } = excess(geo[a], geo[b], P);
    return P.nodePower + geo[a].gain + geo[b].gain - 2 * P.cable - geo[a].own - geo[b].own - fspl(d3) - ex - P.sens - P.noise;
  };
  const links = [];
  const ok = nodes.map((_, i) => i === 0);
  for (let i = 0; i < nodes.length; i++) for (let j = i + 1; j < nodes.length; j++) links.push({ a: i, b: j, margin: link(i, j) });
  for (let pass = 0; pass < nodes.length; pass++)
    for (const l of links) if (l.margin >= P.linkMargin && (ok[l.a] || ok[l.b])) ok[l.a] = ok[l.b] = true;
  const { cx, cy } = G;
  const margin = new Int16Array(cx * cy), best = new Int8Array(cx * cy);
  for (let j = 0; j < cy; j++) {
    for (let i = 0; i < cx; i++) {
      const x = (i + 0.5) * CELL, y = (j + 0.5) * CELL, p = probe(x, y);
      const X = { x, y, z: p.ground + 1.2, bid: p.id };
      const own = p.id >= 0 ? P.wall[p.mat] : 0; // a tracker indoors: its own building's wall
      let m = -999, bi = -1;
      for (let k = 0; k < geo.length; k++) {
        if (!ok[k]) continue;
        const { ex, d3 } = excess(geo[k], X, P);
        const r = P.tx + P.trackerGain - P.body + geo[k].gain - P.cable - geo[k].own - own - fspl(d3) - ex - P.sens - P.noise;
        if (r > m) { m = r; bi = k; }
      }
      margin[j * cx + i] = Math.max(-999, Math.min(999, Math.round(m * 10)));
      best[j * cx + i] = bi;
    }
    if (progress && j % 12 === 0) progress(j / cy);
  }
  return { margin, best, links, ok, geo };
}

const api = { init, run, probe, CELL };
if (typeof module !== 'undefined') module.exports = api;
else if (typeof WorkerGlobalScope !== 'undefined' && self instanceof WorkerGlobalScope) {
  self.onmessage = (e) => {
    const m = e.data;
    if (m.type === 'init') self.postMessage({ type: 'ready', ...init(m.terrain, m.buildings) });
    if (m.type === 'run') {
      const t0 = performance.now();
      const r = run(m.params, m.nodes, (f) => self.postMessage({ type: 'progress', f, id: m.id }));
      self.postMessage({ type: 'result', id: m.id, ms: performance.now() - t0, ...r }, [r.margin.buffer, r.best.buffer]);
    }
  };
}
