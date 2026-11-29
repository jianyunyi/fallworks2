/* FALLWORKS — offline rigid-body workshop. World units are pixels, time is seconds. */
'use strict';
const canvas = document.querySelector('#stage');
const ctx = canvas.getContext('2d', { alpha: false });
const wrap = canvas.closest('.stage-wrap') || canvas.parentElement;
const $ = selector => document.querySelector(selector);
const ui = {
  score: $('#score'), bodies: $('#bodies'), hint: $('#hint'), toast: $('#toast'),
  ledger: $('#ledger'), pause: $('#btn-pause'), wreck: $('#btn-wreck')
};
const TAU = Math.PI * 2, STEP = 1 / 120, ITERATIONS = 8, LIMIT = 220;
// Retain contacts just beyond the positional slop so flat supports never chatter.
const CONTACT_SKIN = .6;
const BLAST_RADIUS = 245, BOMB_FUSE = 1.6, SCORE_FLASH_MS = 150;
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const cross = (ax, ay, bx, by) => ax * by - ay * bx;
const gravityValues = { normal: 1400, low: 380, zero: 0, flip: -1400 };
const toolNames = ['select', 'box', 'plank', 'ball', 'bomb', 'eraser'];
let bodies = [], terrain = [], boundaries = [], axles = [], particles = [], decals = [];
let cache = new Map(), nextId = 1, groupId = 1, width = 1, height = 1, dpr = 1;
let worldW = 1120, worldH = 760, floorY = 726, simTime = 0, score = 0;
let gravityMode = 'normal', tool = 'select', scene = 'tower', paused = false, slowMotion = false;
let accumulator = 0, previousFrame = null, shake = 0, toastUntil = 0, recentScores = [];
let lastBonus = -10, pointer = null, mouseJoint = null, spaceDown = false;
let spacePanned = false, shakeRemaining = 0, fit = 1, initialized = false;
const camera = { x: worldW / 2, y: worldH / 2, zoom: 1 };
const wreck = { body: null, anchorX: 400, anchorY: 88, length: 450,
  angle: -55 * Math.PI / 180, omega: 0, held: true };

// A small seeded generator keeps every effect independent of wall-clock time.
let seed = 0x4f17a9;
function random() {
  seed ^= seed << 13; seed ^= seed >>> 17; seed ^= seed << 5;
  return (seed >>> 0) / 4294967296;
}
const rand = (a, b) => a + (b - a) * random();
function makeBody(shape, x, y, options = {}) {
  const w = options.w || 44, h = options.h || 44, r = options.r || 20;
  const mass = (shape === 'circle' ? Math.PI * r * r : w * h) * (options.density || .002);
  const fixed = !!(options.static || options.kinematic);
  const body = {
    id: nextId++, shape, x, y, a: options.angle || 0, vx: 0, vy: 0, omega: 0,
    w, h, r, mass, invMass: fixed ? 0 : 1 / mass,
    invI: fixed ? 0 : 1 / (shape === 'circle' ? mass * r * r / 2 : mass * (w * w + h * h) / 12),
    friction: options.friction ?? .66, restitution: options.restitution ?? .035,
    kind: options.kind || (shape === 'circle' ? 'ball' : 'crate'), static: fixed,
    kinematic: !!options.kinematic, boundary: !!options.boundary, group: options.group || 0,
    wheel: !!options.wheel, spawnX: x, spawnY: y, scored: false, scoreFlashUntil: 0,
    fuse: null, sparkClock: 0, shade: rand(-9, 9), born: simTime, c: 1, s: 0
  };
  updateGeometry(body);
  return body;
}
function addBody(shape, x, y, options = {}) {
  if (!options.static && bodies.length >= LIMIT) {
    showToast('Workshop full · erase a few bodies');
    return null;
  }
  const b = makeBody(shape, x, y, options);
  (b.static ? terrain : bodies).push(b);
  updateStats();
  return b;
}
const box = (x, y, w = 44, h = 44, options = {}) => addBody('box', x, y, { w, h, ...options });
const ball = (x, y, r = 20, options = {}) => addBody('circle', x, y, {
  r, friction: .48, restitution: .24, density: .003, ...options
});
function updateGeometry(b) {
  b.c = Math.cos(b.a); b.s = Math.sin(b.a);
  const ex = b.shape === 'circle' ? b.r : Math.abs(b.c) * b.w / 2 + Math.abs(b.s) * b.h / 2;
  const ey = b.shape === 'circle' ? b.r : Math.abs(b.s) * b.w / 2 + Math.abs(b.c) * b.h / 2;
  b.minX = b.x - ex; b.maxX = b.x + ex; b.minY = b.y - ey; b.maxY = b.y + ey;
}
function localPoint(b, x, y) {
  const dx = x - b.x, dy = y - b.y;
  return { x: b.c * dx + b.s * dy, y: -b.s * dx + b.c * dy };
}
function worldPoint(b, p) {
  return { x: b.x + b.c * p.x - b.s * p.y, y: b.y + b.s * p.x + b.c * p.y };
}
function applyImpulse(b, ix, iy, rx = 0, ry = 0) {
  b.vx += ix * b.invMass; b.vy += iy * b.invMass;
  b.omega += cross(rx, ry, ix, iy) * b.invI;
}
function pairImpulse(m, p, nx, ny) {
  applyImpulse(m.a, -nx, -ny, p.rax, p.ray);
  applyImpulse(m.b, nx, ny, p.rbx, p.rby);
}
function pointVelocity(b, rx, ry) {
  return { x: b.vx - b.omega * ry, y: b.vy + b.omega * rx };
}

// Narrow phase: all manifold normals point from A toward B.
function circleCircle(a, b) {
  const dx = b.x - a.x, dy = b.y - a.y, rr = a.r + b.r, d2 = dx * dx + dy * dy;
  if (d2 > (rr + CONTACT_SKIN) ** 2) return null;
  const distance = Math.sqrt(d2), nx = distance > .0001 ? dx / distance : 1;
  const ny = distance > .0001 ? dy / distance : 0, depth = rr - distance;
  return { a, b, nx, ny, points: [{ x: a.x + nx * (a.r - depth / 2),
    y: a.y + ny * (a.r - depth / 2), depth }] };
}
function circleBox(a, b) {
  const q = localPoint(b, a.x, a.y), hx = b.w / 2, hy = b.h / 2;
  let px = clamp(q.x, -hx, hx), py = clamp(q.y, -hy, hy);
  const dx = px - q.x, dy = py - q.y, d2 = dx * dx + dy * dy;
  if (d2 > (a.r + CONTACT_SKIN) ** 2) return null;
  let nx, ny, depth;
  if (d2 > .000001) {
    const d = Math.sqrt(d2); nx = dx / d; ny = dy / d; depth = a.r - d;
  } else if (hx - Math.abs(q.x) < hy - Math.abs(q.y)) {
    nx = q.x >= 0 ? -1 : 1; ny = 0;
    depth = a.r + hx - Math.abs(q.x); px = -nx * hx;
  } else {
    nx = 0; ny = q.y >= 0 ? -1 : 1;
    depth = a.r + hy - Math.abs(q.y); py = -ny * hy;
  }
  const normalX = b.c * nx - b.s * ny, normalY = b.s * nx + b.c * ny;
  const point = worldPoint(b, { x: px, y: py });
  return { a, b, nx: normalX, ny: normalY, points: [{ ...point, depth }] };
}
function clipSegment(points, nx, ny, offset) {
  if (points.length < 2) return points.filter(p => nx * p.x + ny * p.y <= offset + .001);
  const [a, b] = points, da = nx * a.x + ny * a.y - offset;
  const db = nx * b.x + ny * b.y - offset, out = [];
  if (da <= 0) out.push(a);
  if (db <= 0) out.push(b);
  if (da * db < 0) {
    const t = da / (da - db);
    out.push({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });
  }
  return out;
}
function boxBox(a, b) {
  const axes = [{ x: a.c, y: a.s }, { x: -a.s, y: a.c },
    { x: b.c, y: b.s }, { x: -b.s, y: b.c }];
  const dx = b.x - a.x, dy = b.y - a.y;
  let best = Infinity, face = 0, nx = 0, ny = 0;
  for (let i = 0; i < 4; i++) {
    const u = axes[i];
    const ra = a.w / 2 * Math.abs(u.x * a.c + u.y * a.s)
      + a.h / 2 * Math.abs(-u.x * a.s + u.y * a.c);
    const rb = b.w / 2 * Math.abs(u.x * b.c + u.y * b.s)
      + b.h / 2 * Math.abs(-u.x * b.s + u.y * b.c);
    const projection = dx * u.x + dy * u.y, overlap = ra + rb - Math.abs(projection);
    if (overlap < -CONTACT_SKIN) return null;
    if (overlap < best - .025) {
      best = overlap; face = i;
      const sign = projection < 0 ? -1 : 1; nx = u.x * sign; ny = u.y * sign;
    }
  }
  const ref = face < 2 ? a : b, inc = face < 2 ? b : a;
  const rx = face < 2 ? nx : -nx, ry = face < 2 ? ny : -ny;
  const normalHalf = face % 2 === 0 ? ref.w / 2 : ref.h / 2;
  const tangentHalf = face % 2 === 0 ? ref.h / 2 : ref.w / 2;
  const fx = ref.x + rx * normalHalf, fy = ref.y + ry * normalHalf, tx = -ry, ty = rx;
  const dotU = rx * inc.c + ry * inc.s, dotV = -rx * inc.s + ry * inc.c;
  let ix, iy, ex, ey;
  if (Math.abs(dotU) > Math.abs(dotV)) {
    const sign = dotU > 0 ? -1 : 1;
    ix = inc.x + sign * inc.c * inc.w / 2; iy = inc.y + sign * inc.s * inc.w / 2;
    ex = -inc.s * inc.h / 2; ey = inc.c * inc.h / 2;
  } else {
    const sign = dotV > 0 ? -1 : 1;
    ix = inc.x - sign * inc.s * inc.h / 2; iy = inc.y + sign * inc.c * inc.h / 2;
    ex = inc.c * inc.w / 2; ey = inc.s * inc.w / 2;
  }
  let edge = [{ x: ix - ex, y: iy - ey }, { x: ix + ex, y: iy + ey }];
  edge = clipSegment(edge, tx, ty, tx * fx + ty * fy + tangentHalf);
  edge = clipSegment(edge, -tx, -ty, -tx * fx - ty * fy + tangentHalf);
  const points = [];
  for (const p of edge) {
    const separation = rx * (p.x - fx) + ry * (p.y - fy);
    if (separation <= CONTACT_SKIN) points.push({ x: p.x - rx * separation / 2,
      y: p.y - ry * separation / 2, depth: -separation });
  }
  return points.length ? { a, b, nx, ny, points } : null;
}
function collide(a, b) {
  if (a.shape === 'circle' && b.shape === 'circle') return circleCircle(a, b);
  if (a.shape === 'circle') return circleBox(a, b);
  if (b.shape === 'circle') {
    const m = circleBox(b, a);
    return m && { a, b, nx: -m.nx, ny: -m.ny, points: m.points };
  }
  return boxBox(a, b);
}
function broadphase() {
  const all = [...boundaries, ...terrain, ...bodies, wreck.body], contacts = [];
  for (const b of all) updateGeometry(b);
  for (let i = 0; i < all.length; i++) for (let j = i + 1; j < all.length; j++) {
    const a = all[i], b = all[j];
    if ((!a.invMass && !b.invMass) || (a.group && a.group === b.group)) continue;
    if (a.maxX + CONTACT_SKIN < b.minX || b.maxX + CONTACT_SKIN < a.minX
      || a.maxY + CONTACT_SKIN < b.minY || b.maxY + CONTACT_SKIN < a.minY) continue;
    const m = collide(a, b);
    if (m) contacts.push(m);
  }
  return contacts;
}
function prepareContacts(contacts) {
  for (const m of contacts) {
    const { a, b, nx, ny } = m;
    m.tx = -ny; m.ty = nx; m.friction = (a.friction + b.friction) / 2;
    m.key = `${a.id}:${b.id}`;
    const old = cache.get(m.key), used = new Set();
    let impact = 0;
    for (const p of m.points) {
      p.rax = p.x - a.x; p.ray = p.y - a.y; p.rbx = p.x - b.x; p.rby = p.y - b.y;
      p.la = localPoint(a, p.x, p.y); p.lb = localPoint(b, p.x, p.y);
      p.ran = cross(p.rax, p.ray, nx, ny); p.rbn = cross(p.rbx, p.rby, nx, ny);
      const rat = cross(p.rax, p.ray, m.tx, m.ty), rbt = cross(p.rbx, p.rby, m.tx, m.ty);
      p.kn = a.invMass + b.invMass + a.invI * p.ran ** 2 + b.invI * p.rbn ** 2;
      p.kt = a.invMass + b.invMass + a.invI * rat ** 2 + b.invI * rbt ** 2;
      const va = pointVelocity(a, p.rax, p.ray), vb = pointVelocity(b, p.rbx, p.rby);
      const speed = (vb.x - va.x) * nx + (vb.y - va.y) * ny;
      p.bounce = speed < -110 ? -Math.max(a.restitution, b.restitution) * speed : 0;
      impact = Math.max(impact, -speed); p.pn = 0; p.pt = 0;
      if (old && old.nx * nx + old.ny * ny > .98) {
        let nearest = -1, distance = 32;
        old.points.forEach((q, index) => {
          const d = (p.la.x - q.la.x) ** 2 + (p.la.y - q.la.y) ** 2
            + (p.lb.x - q.lb.x) ** 2 + (p.lb.y - q.lb.y) ** 2;
          if (!used.has(index) && d < distance) { distance = d; nearest = index; }
        });
        if (nearest >= 0) { const q = old.points[nearest]; p.pn = q.pn; p.pt = q.pt; used.add(nearest); }
      }
    }
    if (m.points.length === 2) {
      const [p, q] = m.points;
      m.k12 = a.invMass + b.invMass + a.invI * p.ran * q.ran + b.invI * p.rbn * q.rbn;
      m.det = p.kn * q.kn - m.k12 * m.k12;
    }
    if (impact > 520) { if (a.kind === 'bomb') a.fuse = 0; if (b.kind === 'bomb') b.fuse = 0; }
    for (const body of [a, b]) if (body.kind === 'bomb' && body.fuse === null) body.fuse = BOMB_FUSE;
    if (impact > 290) {
      awardBody(a, 'Impact'); awardBody(b, 'Impact');
      if (impact > 390 && particles.length < 550) debris(m.points[0].x, m.points[0].y, 4, 'chip');
    }
  }
  // Restitution targets above were captured before any warm-start velocity changes.
  for (const m of contacts) for (const p of m.points) {
    pairImpulse(m, p, m.nx * p.pn + m.tx * p.pt, m.ny * p.pn + m.ty * p.pt);
  }
}
function normalSpeed(m, p) {
  const a = pointVelocity(m.a, p.rax, p.ray), b = pointVelocity(m.b, p.rbx, p.rby);
  return (b.x - a.x) * m.nx + (b.y - a.y) * m.ny;
}
function solveNormals(m) {
  const [p, q] = m.points;
  if (q && m.det > .00001 && p.kn * p.kn < 1000 * m.det) {
    const b1 = normalSpeed(m, p) - p.bounce - p.kn * p.pn - m.k12 * q.pn;
    const b2 = normalSpeed(m, q) - q.bounce - m.k12 * p.pn - q.kn * q.pn;
    let x = (m.k12 * b2 - q.kn * b1) / m.det;
    let y = (m.k12 * b1 - p.kn * b2) / m.det;
    let valid = x >= 0 && y >= 0;
    if (!valid) { x = 0; y = -b2 / q.kn; valid = y >= 0 && m.k12 * y + b1 >= 0; }
    if (!valid) { y = 0; x = -b1 / p.kn; valid = x >= 0 && m.k12 * x + b2 >= 0; }
    if (!valid && b1 >= 0 && b2 >= 0) { x = 0; y = 0; valid = true; }
    if (valid) {
      pairImpulse(m, p, m.nx * (x - p.pn), m.ny * (x - p.pn));
      pairImpulse(m, q, m.nx * (y - q.pn), m.ny * (y - q.pn));
      p.pn = x; q.pn = y; return;
    }
  }
  for (const point of m.points) {
    const before = point.pn;
    point.pn = Math.max(0, before + (point.bounce - normalSpeed(m, point)) / point.kn);
    pairImpulse(m, point, m.nx * (point.pn - before), m.ny * (point.pn - before));
  }
}
function solveFriction(m) {
  for (const p of m.points) {
    const a = pointVelocity(m.a, p.rax, p.ray), b = pointVelocity(m.b, p.rbx, p.rby);
    const tangentSpeed = (b.x - a.x) * m.tx + (b.y - a.y) * m.ty;
    const before = p.pt, limit = m.friction * p.pn;
    p.pt = clamp(before - tangentSpeed / p.kt, -limit, limit);
    pairImpulse(m, p, m.tx * (p.pt - before), m.ty * (p.pt - before));
  }
}
function correctContacts(contacts) {
  for (let pass = 0; pass < 4; pass++) {
    for (const previous of contacts) {
      updateGeometry(previous.a); updateGeometry(previous.b);
      const m = collide(previous.a, previous.b);
      if (!m) continue;
      correctManifold(m);
    }
    solveAxles(true);
  }
}
function correctManifold(m) {
  const { a, b, nx, ny } = m;
  const points = m.points.map(p => {
    const ra = cross(p.x - a.x, p.y - a.y, nx, ny);
    const rb = cross(p.x - b.x, p.y - b.y, nx, ny);
    return { ra, rb, k: a.invMass + b.invMass + a.invI * ra * ra + b.invI * rb * rb,
      target: .8 * clamp(p.depth - .5, 0, 8) };
  });
  const [p, q] = points;
  let x = p.target / p.k, y = 0;
  if (q) {
    const k12 = a.invMass + b.invMass + a.invI * p.ra * q.ra + b.invI * p.rb * q.rb;
    const determinant = p.k * q.k - k12 * k12;
    if (determinant > .000001 && p.k * p.k < 1000 * determinant) {
      x = (q.k * p.target - k12 * q.target) / determinant;
      y = (p.k * q.target - k12 * p.target) / determinant;
      if (x < 0) { x = 0; y = q.target / q.k; }
      if (y < 0) { y = 0; x = p.target / p.k; }
    } else { x /= 2; y = q.target / q.k / 2; }
  }
  // Apply the coupled result simultaneously: a flat support adds no spurious torque.
  const translation = x + y;
  a.x -= nx * translation * a.invMass; a.y -= ny * translation * a.invMass;
  b.x += nx * translation * b.invMass; b.y += ny * translation * b.invMass;
  a.a -= (p.ra * x + (q ? q.ra * y : 0)) * a.invI;
  b.a += (p.rb * x + (q ? q.rb * y : 0)) * b.invI;
}

// Two-dimensional point axles hold wheel centres to rotating chassis offsets.
function solveAxles(positionOnly = false) {
  for (const joint of axles) {
    const a = joint.a, b = joint.b, c = Math.cos(a.a), s = Math.sin(a.a);
    const rx = c * joint.x - s * joint.y, ry = s * joint.x + c * joint.y;
    const ex = b.x - a.x - rx, ey = b.y - a.y - ry;
    const kx = a.invMass + b.invMass + a.invI * ry * ry;
    const ky = a.invMass + b.invMass + a.invI * rx * rx, kxy = -a.invI * rx * ry;
    const determinant = kx * ky - kxy * kxy;
    let vx = ex * .65, vy = ey * .65;
    if (!positionOnly) {
      vx = b.vx - a.vx + a.omega * ry + ex * .12 / STEP;
      vy = b.vy - a.vy - a.omega * rx + ey * .12 / STEP;
    }
    const ix = (-ky * vx + kxy * vy) / determinant;
    const iy = (kxy * vx - kx * vy) / determinant;
    if (positionOnly) {
      a.x -= ix * a.invMass; a.y -= iy * a.invMass; a.a -= cross(rx, ry, ix, iy) * a.invI;
      b.x += ix * b.invMass; b.y += iy * b.invMass;
    } else { applyImpulse(a, -ix, -iy, rx, ry); applyImpulse(b, ix, iy); }
  }
}
function updatePendulum() {
  if (!wreck.held) {
    wreck.omega -= gravityValues[gravityMode] / wreck.length * Math.sin(wreck.angle) * STEP;
    wreck.omega *= .99985; wreck.angle += wreck.omega * STEP;
  }
  const b = wreck.body, s = Math.sin(wreck.angle), c = Math.cos(wreck.angle);
  b.x = wreck.anchorX + s * wreck.length; b.y = wreck.anchorY + c * wreck.length;
  b.vx = wreck.held ? 0 : c * wreck.length * wreck.omega;
  b.vy = wreck.held ? 0 : -s * wreck.length * wreck.omega;
  b.a = -wreck.angle;
}
function resetWreck() {
  wreck.angle = -55 * Math.PI / 180; wreck.omega = 0; wreck.held = true;
  if (!wreck.body) wreck.body = makeBody('circle', 0, 0, { r: 36, kind: 'wreck', kinematic: true,
    density: .02, friction: .55, restitution: .14 });
  updatePendulum();
  const label = ui.wreck.querySelector('.tool-label');
  if (label) label.textContent = 'Release wrecking ball';
  ui.wreck.setAttribute('aria-pressed', 'false');
}
function toggleWreck() {
  if (!wreck.held) { resetWreck(); showToast('Wrecking ball re-armed'); }
  else {
    wreck.held = false; ui.wreck.querySelector('.tool-label').textContent = 'Reset wrecking ball';
    ui.wreck.setAttribute('aria-pressed', 'true'); logEvent('Wrecking ball released');
  }
}
function step() {
  simTime += STEP;
  updatePendulum();
  if (shakeRemaining > 0) {
    shakeRemaining -= STEP;
    for (const b of bodies) b.vx += Math.sin(simTime * 91) * 85;
  }
  if (mouseJoint && bodies.includes(mouseJoint.body)) {
    const { body: b, local, target } = mouseJoint, p = worldPoint(b, local);
    const rx = p.x - b.x, ry = p.y - b.y, v = pointVelocity(b, rx, ry);
    const effectiveMass = 1 / (b.invMass + b.invI * (rx * rx + ry * ry));
    let ix = ((target.x - p.x) * 150 - v.x * 23) * effectiveMass * STEP;
    let iy = ((target.y - p.y) * 150 - v.y * 23) * effectiveMass * STEP;
    const magnitude = Math.hypot(ix, iy), maxImpulse = b.mass * 85;
    if (magnitude > maxImpulse) { ix *= maxImpulse / magnitude; iy *= maxImpulse / magnitude; }
    applyImpulse(b, ix, iy, rx, ry);
  }
  for (const b of bodies) {
    b.vy += gravityValues[gravityMode] * STEP;
    b.vx *= .9996; b.vy *= .9996; b.omega *= .9992;
    b.vx = clamp(b.vx, -2400, 2400); b.vy = clamp(b.vy, -2400, 2400);
    b.omega = clamp(b.omega, -35, 35);
  }
  const contacts = broadphase();
  prepareContacts(contacts);
  for (let iteration = 0; iteration < ITERATIONS; iteration++) {
    solveAxles();
    for (const m of contacts) { solveNormals(m); solveFriction(m); }
  }
  // Solve support velocities before moving: gravity must not sink resting stacks.
  for (const b of bodies) {
    b.x += b.vx * STEP;
    b.y += b.vy * STEP;
    b.a += b.omega * STEP;
  }
  correctContacts(contacts);
  cache = new Map(contacts.map(m => [m.key, { nx: m.nx, ny: m.ny, points: m.points.map(p => ({
    la: p.la, lb: p.lb, pn: p.pn, pt: p.pt
  })) }]));
  for (const b of [...bodies]) {
    updateGeometry(b);
    if (b.kind === 'bomb') {
      b.sparkClock += STEP;
      if (b.sparkClock > .04) { b.sparkClock = 0; fuseSpark(b); }
      if (b.fuse !== null) {
        b.fuse -= STEP;
        if (b.fuse <= 0) { explode(b); continue; }
      }
    }
    if (Math.hypot(b.x - b.spawnX, b.y - b.spawnY) > 120) awardBody(b, 'Displaced');
    if (b.y < -worldH * 3 || b.y > worldH * 4 || !Number.isFinite(b.x + b.y + b.a)) removeBody(b);
  }
  updateParticles();
  decals = decals.filter(d => (d.life -= STEP) > 0);
  shake *= .965;
  if (toastUntil && simTime > toastUntil) { ui.toast.classList.remove('show'); toastUntil = 0; }
}

// Demolition is awarded once per body, independently of frame rate or contact count.
function updateStats() {
  ui.score.textContent = `Demolition ${score.toLocaleString('en-US')}`;
  ui.bodies.textContent = `${bodies.length} ${bodies.length === 1 ? 'body' : 'bodies'}`;
}
function logEvent(text) {
  ui.ledger.querySelector('.ledger-empty')?.remove();
  const item = document.createElement('li'); item.textContent = text;
  ui.ledger.prepend(item);
  while (ui.ledger.children.length > 8) ui.ledger.lastElementChild.remove();
}
function showToast(text) {
  ui.toast.textContent = text; ui.toast.classList.add('show'); toastUntil = simTime + 2.8;
}
function awardBody(b, reason) {
  if (b.static || b.scored || b.kind === 'bomb' || simTime - b.born < .2) return;
  b.scored = true;
  b.scoreFlashUntil = performance.now() + SCORE_FLASH_MS;
  const points = b.kind === 'crate' ? 25 : b.kind === 'plank' ? 15 : 10;
  score += points; logEvent(`${reason} · ${b.kind} +${points}`);
  recentScores = recentScores.filter(time => simTime - time < 2); recentScores.push(simTime);
  if (recentScores.length >= 6 && simTime - lastBonus >= 2) {
    score += 150; lastBonus = simTime; recentScores = [];
    logEvent('Collapse! +150'); showToast('Collapse! +150');
  }
  updateStats();
}
function removeBody(b) {
  bodies = bodies.filter(body => body !== b);
  axles = axles.filter(j => j.a !== b && j.b !== b);
  if (mouseJoint?.body === b) mouseJoint = null;
  updateStats();
}
function debris(x, y, count, type = 'dust') {
  for (let i = 0; i < count && particles.length < 700; i++) {
    const angle = rand(0, TAU), speed = rand(25, type === 'spark' ? 430 : 250);
    particles.push({ x, y, vx: Math.cos(angle) * speed, vy: Math.sin(angle) * speed - 30,
      life: rand(.3, 1.1), max: 1.1, size: rand(2, type === 'dust' ? 9 : 5),
      angle: rand(0, TAU), spin: rand(-10, 10), type });
  }
}
function fuseSpark(b) {
  const p = worldPoint(b, { x: 10, y: -b.r - 9 });
  debris(p.x, p.y, 2, 'spark');
}
function explode(bomb) {
  const { x, y } = bomb; removeBody(bomb);
  let hit = 0;
  for (const b of bodies) {
    const dx = b.x - x, dy = b.y - y, distance = Math.hypot(dx, dy);
    if (distance > BLAST_RADIUS) continue;
    const falloff = Math.max(0, 1 - distance / BLAST_RADIUS), speed = 1050 * falloff;
    const nx = distance > 1 ? dx / distance : 0, ny = distance > 1 ? dy / distance : -1;
    applyImpulse(b, nx * speed * b.mass, (ny * speed - 90 * falloff) * b.mass);
    b.omega += rand(-14, 14) * falloff;
    if (b.kind === 'bomb') { b.fuse = Math.min(b.fuse ?? BOMB_FUSE, .12 + distance / 1800); continue; }
    if (speed > 120) {
      awardBody(b, 'Blast'); score += 10; hit++;
      b.scoreFlashUntil = performance.now() + SCORE_FLASH_MS;
    }
  }
  decals.push({ x, y, r: rand(50, 80), life: 7 });
  particles.push({ x, y, vx: 0, vy: 0, life: .55, max: .55, size: 12, type: 'ring' });
  debris(x, y, 34, 'chip'); debris(x, y, 42, 'spark'); debris(x, y, 25, 'dust');
  shake = Math.max(shake, 16);
  logEvent(`Detonation · ${hit} blast bonuses +${hit * 10}`);
  showToast(hit ? `Blast! +${hit * 10} bonus` : 'Boom!'); updateStats();
}
function updateParticles() {
  particles = particles.filter(p => {
    p.life -= STEP;
    if (p.type === 'ring') p.size += 650 * STEP;
    else {
      p.vy += (p.type === 'dust' ? -55 : 600) * STEP;
      p.x += p.vx * STEP; p.y += p.vy * STEP; p.vx *= .988; p.angle += p.spin * STEP;
      if (p.y > floorY) { p.y = floorY; p.vy *= -.23; p.vx *= .75; }
    }
    return p.life > 0;
  });
}
function shakeWorld() {
  for (const b of bodies) { b.vx += rand(-230, 230); b.vy -= rand(80, 190); b.omega += rand(-3, 3); }
  shakeRemaining = .23; shake = 9; logEvent('Ground shake · hold onto your crates');
}

// Scene construction uses touching surfaces, never a hidden initial overlap.
function steelSegment(ax, ay, bx, by, thickness = 20) {
  return box((ax + bx) / 2, (ay + by) / 2, Math.hypot(bx - ax, by - ay), thickness,
    { static: true, kind: 'steel', angle: Math.atan2(by - ay, bx - ax), friction: .7 });
}
function makeCart(x, y, angle = 0) {
  const group = groupId++, chassis = box(x, y, 106, 16, { kind: 'plank', angle, group, density: .003 });
  if (!chassis) return;
  for (const offset of [-35, 35]) {
    const p = worldPoint(chassis, { x: offset, y: 19 });
    const wheel = ball(p.x, p.y, 16, { group, wheel: true, restitution: .02, friction: .9 });
    if (wheel) axles.push({ a: chassis, b: wheel, x: offset, y: 19 });
  }
  return chassis;
}
function clearWorld(resetScore = true, preserveScenery = false) {
  bodies = [];
  if (!preserveScenery) terrain = [];
  axles = [];
  particles = [];
  decals = [];
  cache.clear();
  mouseJoint = null; pointer = null; recentScores = []; shake = 0; shakeRemaining = 0;
  ui.toast.classList.remove('show'); toastUntil = 0;
  if (resetScore) {
    score = 0; lastBonus = -10; ui.ledger.replaceChildren();
    const li = document.createElement('li'); li.className = 'ledger-empty';
    li.textContent = 'Workshop ready. Build something worth wrecking.'; ui.ledger.append(li);
  }
  resetWreck(); updateStats();
}
function loadScene(name) {
  clearWorld(); scene = name;
  const f = floorY, center = worldW * .67;
  if (name === 'tower') {
    for (let level = 0; level < 7; level++) {
      const y = f - 22 - level * 54;
      if (level % 2 === 0) { box(center - 23, y); box(center + 23, y); }
      else box(center, y);
      box(center, y - 27, 112, 10, { kind: 'plank' });
    }
    for (let i = 0; i < 3; i++) ball(center + 130 + i * 45, f - 20);
  } else if (name === 'pyramid') {
    const size = 44, baseX = worldW * .63;
    for (let row = 0; row < 5; row++) for (let col = 0; col < 5 - row; col++) {
      box(baseX + (col - (4 - row) / 2) * 46, f - size / 2 - row * size, size, size);
    }
    ball(baseX, f - 5 * size - 20);
  } else if (name === 'bridge') {
    const left = worldW * .36, right = worldW * .77, top = f - 170;
    box(left, f - 85, 100, 170, { static: true, kind: 'steel' });
    box(right, f - 85, 100, 170, { static: true, kind: 'steel' });
    const span = right - left;
    box((left + right) / 2, top - 8, span + 70, 16, { kind: 'plank', density: .0035 });
    for (let i = 0; i < 5; i++) box(left + 60 + i * (span - 120) / 4, top - 38);
    makeCart((left + right) / 2, top - 96);
    for (const x of [left - 13, right + 13]) for (let i = 0; i < 3; i++) box(x, top - 38 - i * 44);
  } else if (name === 'dominoes') {
    const start = worldW * .28, gap = Math.min(45, (worldW * .64) / 14);
    for (let i = 0; i < 14; i++) box(start + i * gap, f - 47, 13, 94, { kind: 'plank', friction: .65 });
    const x = start - 170;
    steelSegment(x - 30, f - 125, start - 40, f - 50, 15);
    ball(x - 10, f - 148, 21);
  } else if (name === 'ramp') {
    const ax = worldW * .15, ay = f - 290, bx = worldW * .58, by = f - 104;
    const angle = Math.atan2(by - ay, bx - ax), c = Math.cos(angle), s = Math.sin(angle);
    steelSegment(ax, ay, bx, by, 22);
    box(ax + 25, (ay + f) / 2, 24, f - ay, { static: true, kind: 'steel' });
    const t = 78, surfaceX = ax + c * t + s * 11, surfaceY = ay + s * t - c * 11;
    makeCart(surfaceX + s * 35, surfaceY - c * 35, angle);
    const landing = worldW * .78;
    box(landing, f - 28, 240, 56, { static: true, kind: 'steel' });
    for (let row = 0; row < 3; row++) for (let col = 0; col < 3 - row; col++) {
      box(landing + (col - (2 - row) / 2) * 46, f - 78 - row * 44);
    }
  }
  for (const button of document.querySelectorAll('.scene-btn')) button.setAttribute('aria-pressed', String(button.dataset.scene === name));
  camera.x = worldW / 2; camera.y = worldH / 2; camera.zoom = 1;
  const hints = { tower: 'Grab a crate, drop a bomb, or release the wrecking ball. 1–6 tools · W wreck',
    bridge: 'A loaded span, two supports. See how much the bridge can take.',
    pyramid: 'Fifteen crates. One copper crown. Try a shake or reverse gravity.',
    dominoes: 'Give the copper ball a nudge, then watch the chain reaction.',
    ramp: 'Free-spinning wheels, a jump, and a stack of landing targets.' };
  setHint(hints[name]); logEvent(`Scene loaded · ${name}`);
}
function rebuildBoundaries() {
  const options = { static: true, kind: 'steel', boundary: true, friction: .8, restitution: .03 };
  boundaries = [makeBody('box', worldW / 2, floorY + 30, { ...options, w: worldW + 160, h: 60 }),
    makeBody('box', -30, worldH / 2, { ...options, w: 60, h: worldH * 8 }),
    makeBody('box', worldW + 30, worldH / 2, { ...options, w: 60, h: worldH * 8 })];
}
function resize() {
  const rect = wrap.getBoundingClientRect(), oldFloor = floorY, oldW = worldW;
  width = Math.max(1, rect.width); height = Math.max(1, rect.height);
  dpr = Math.min(window.devicePixelRatio || 1, 2.5);
  canvas.width = Math.round(width * dpr); canvas.height = Math.round(height * dpr);
  fit = Math.min(width / 1080, height / 720, 1);
  worldW = width / fit; worldH = height / fit; floorY = worldH - 34;
  wreck.anchorX = worldW * .4; wreck.length = Math.min(470, worldH * .64);
  if (initialized) {
    const dx = (worldW - oldW) / 2, dy = floorY - oldFloor;
    for (const b of [...bodies, ...terrain]) {
      b.x += dx; b.y += dy; b.spawnX += dx; b.spawnY += dy; updateGeometry(b);
    }
    camera.x += dx; camera.y += dy; cache.clear();
  } else { camera.x = worldW / 2; camera.y = worldH / 2; }
  rebuildBoundaries();
  if (wreck.body) updatePendulum();
}

// Canvas drawing is local to each material; no images, fonts, or network requests.
function strokeLine(x1, y1, x2, y2) {
  ctx.beginPath(); ctx.moveTo(x1, y1); ctx.lineTo(x2, y2); ctx.stroke();
}
function drawBackground() {
  ctx.fillStyle = '#15212d'; ctx.fillRect(0, 0, width, height);
  const scale = fit * camera.zoom, spacing = 24 * scale;
  const ox = width / 2 - camera.x * scale, oy = height / 2 - camera.y * scale;
  for (const [step, color] of [[spacing, '#20303e'], [spacing * 5, '#2b3b49']]) {
    ctx.strokeStyle = color; ctx.lineWidth = 1; ctx.beginPath();
    for (let x = ((ox % step) + step) % step; x < width; x += step) { ctx.moveTo(x, 0); ctx.lineTo(x, height); }
    for (let y = ((oy % step) + step) % step; y < height; y += step) { ctx.moveTo(0, y); ctx.lineTo(width, y); }
    ctx.stroke();
  }
}
function drawGround() {
  ctx.fillStyle = '#101923'; ctx.fillRect(0, floorY, worldW, 80);
  ctx.fillStyle = '#374957'; ctx.fillRect(0, floorY, worldW, 5);
  ctx.save(); ctx.beginPath(); ctx.rect(0, floorY + 6, worldW, 11); ctx.clip();
  ctx.strokeStyle = '#b58b44'; ctx.lineWidth = 7;
  for (let x = -20; x < worldW + 20; x += 25) strokeLine(x, floorY + 20, x + 18, floorY + 3);
  ctx.restore(); ctx.fillStyle = '#687d8d'; ctx.font = '9px monospace';
  ctx.fillText('FALLWORKS / IMPACT TEST FLOOR', 18, floorY + 30);
  ctx.fillStyle = '#344754'; ctx.fillRect(0, 0, 4, floorY); ctx.fillRect(worldW - 4, 0, 4, floorY);
}
function drawCrate(b) {
  const x = -b.w / 2, y = -b.h / 2, w = b.w, h = b.h, inset = Math.min(6, w / 8);
  ctx.fillStyle = `hsl(33 57% ${57 + b.shade / 3}%)`; ctx.fillRect(x, y, w, h);
  ctx.strokeStyle = '#926036'; ctx.lineWidth = 1;
  for (let i = 1; i < 4; i++) strokeLine(x + w * i / 4, y + 3, x + w * i / 4, y + h - 3);
  ctx.strokeStyle = '#88572f'; ctx.lineWidth = inset;
  ctx.strokeRect(x + inset / 2, y + inset / 2, w - inset, h - inset);
  ctx.lineWidth = Math.max(3, inset - 1);
  strokeLine(x + inset, y + inset, x + w - inset, y + h - inset);
  strokeLine(x + w - inset, y + inset, x + inset, y + h - inset);
  ctx.strokeStyle = '#ecc28b'; ctx.lineWidth = 2; strokeLine(x + 2, y + 2, x + w - 2, y + 2);
  ctx.fillStyle = '#593f2d';
  for (const sx of [-1, 1]) for (const sy of [-1, 1]) ctx.fillRect(sx * (w / 2 - 5) - 1, sy * (h / 2 - 5) - 1, 2, 2);
}
function drawPlank(b) {
  const x = -b.w / 2, y = -b.h / 2;
  ctx.fillStyle = '#bc8850'; ctx.fillRect(x, y, b.w, b.h);
  ctx.fillStyle = '#e2b37b'; ctx.fillRect(x + 2, y + 1, b.w - 4, 2);
  ctx.strokeStyle = '#946338'; ctx.lineWidth = 1;
  strokeLine(x + 10, 0, x + b.w - 10, 0);
  ctx.fillStyle = '#725237'; ctx.fillRect(x + 2, y + 2, 5, b.h - 4);
  ctx.fillRect(x + b.w - 7, y + 2, 5, b.h - 4);
}
function drawSteel(b) {
  const x = -b.w / 2, y = -b.h / 2;
  ctx.fillStyle = '#40596b'; ctx.fillRect(x, y, b.w, b.h);
  ctx.fillStyle = '#698092'; ctx.fillRect(x + 1, y + 1, b.w - 2, 3);
  ctx.strokeStyle = '#2b404f'; ctx.lineWidth = 2;
  if (b.h > 50) {
    strokeLine(x + 9, y + 10, -x - 9, -y - 10);
    strokeLine(-x - 9, y + 10, x + 9, -y - 10);
  }
  ctx.fillStyle = '#9aacb7';
  for (const xx of [x + 6, -x - 6]) for (const yy of [y + 6, -y - 6]) {
    ctx.beginPath(); ctx.arc(xx, yy, 1.7, 0, TAU); ctx.fill();
  }
}
function drawCircle(b) {
  const r = b.r, dark = b.kind === 'bomb' || b.kind === 'wreck' || b.wheel;
  const gradient = ctx.createRadialGradient(-r * .35, -r * .4, 1, 0, 0, r);
  gradient.addColorStop(0, dark ? '#607181' : '#e6b17a');
  gradient.addColorStop(.45, dark ? '#293744' : '#b8773c');
  gradient.addColorStop(1, dark ? '#111a23' : '#6d4329');
  ctx.fillStyle = gradient; ctx.beginPath(); ctx.arc(0, 0, r, 0, TAU); ctx.fill();
  ctx.strokeStyle = '#0c151e'; ctx.lineWidth = 2; ctx.stroke();
  if (b.kind === 'bomb') {
    ctx.fillStyle = '#67727a'; ctx.fillRect(4, -r - 4, 9, 6);
    ctx.strokeStyle = '#d1ae70'; ctx.lineWidth = 2;
    ctx.beginPath(); ctx.moveTo(9, -r - 3); ctx.quadraticCurveTo(5, -r - 14, 13, -r - 10); ctx.stroke();
    const flicker = 2.5 + Math.sin(simTime * 63 + b.id) * 1.2;
    ctx.fillStyle = b.fuse === null ? '#ca9b59' : '#ffce6b';
    ctx.beginPath(); ctx.arc(13, -r - 10, flicker, 0, TAU); ctx.fill();
    if (b.fuse !== null) {
      ctx.strokeStyle = '#ff783d'; ctx.lineWidth = 2;
      ctx.beginPath(); ctx.arc(0, 0, r + 4, -Math.PI / 2, -Math.PI / 2 + TAU * b.fuse / BOMB_FUSE); ctx.stroke();
    }
  } else {
    ctx.strokeStyle = dark ? '#91a1ac' : '#f4cca1'; ctx.lineWidth = 2;
    strokeLine(0, 0, r * .7, 0);
    ctx.beginPath(); ctx.arc(0, 0, r * (b.wheel ? .6 : .78), 0, TAU); ctx.stroke();
    ctx.fillStyle = dark ? '#b3bdc1' : '#f6d6ac';
    ctx.beginPath(); ctx.arc(-r * .32, -r * .36, r * .1, 0, TAU); ctx.fill();
  }
}
function drawBody(b, alpha = 1) {
  ctx.save(); ctx.globalAlpha = alpha; ctx.translate(b.x, b.y); ctx.rotate(b.a);
  if (b.shape === 'circle') drawCircle(b);
  else {
    if (b.kind === 'steel') drawSteel(b); else if (b.kind === 'plank') drawPlank(b); else drawCrate(b);
    ctx.strokeStyle = '#362c26'; ctx.lineWidth = 2; ctx.strokeRect(-b.w / 2, -b.h / 2, b.w, b.h);
  }
  ctx.restore();
}
function drawBombDanger(b) {
  if (b.kind !== 'bomb' || b.fuse === null) return;
  const scale = fit * camera.zoom, progress = clamp(1 - b.fuse / BOMB_FUSE, 0, 1);
  ctx.save(); ctx.translate(b.x, b.y);
  // The faint outer edge marks the actual reach; the inner ring grows with the fuse.
  ctx.strokeStyle = 'rgba(255,91,91,.18)'; ctx.lineWidth = 1 / scale;
  ctx.setLineDash([6 / scale, 5 / scale]);
  ctx.beginPath(); ctx.arc(0, 0, BLAST_RADIUS, 0, TAU); ctx.stroke(); ctx.setLineDash([]);
  ctx.fillStyle = 'rgba(255,91,91,.025)'; ctx.strokeStyle = 'rgba(255,91,91,.36)';
  ctx.lineWidth = 2 / scale;
  ctx.beginPath(); ctx.arc(0, 0, b.r + (BLAST_RADIUS - b.r) * progress, 0, TAU);
  ctx.fill(); ctx.stroke(); ctx.restore();
}
function drawScoreFlash(b, now) {
  const remaining = b.scoreFlashUntil - now;
  if (remaining <= 0) return;
  ctx.save(); ctx.translate(b.x, b.y); ctx.rotate(b.a);
  ctx.globalAlpha = clamp(remaining / SCORE_FLASH_MS, 0, 1);
  ctx.strokeStyle = '#fff'; ctx.lineWidth = 3 / (fit * camera.zoom);
  ctx.beginPath();
  if (b.shape === 'circle') ctx.arc(0, 0, b.r, 0, TAU);
  else ctx.rect(-b.w / 2, -b.h / 2, b.w, b.h);
  ctx.stroke(); ctx.restore();
}
function drawCrane() {
  const { anchorX: ax, anchorY: ay, body: b } = wreck;
  ctx.fillStyle = '#293e4b'; ctx.fillRect(38, 28, 18, floorY - 28);
  ctx.fillStyle = '#546a76'; ctx.fillRect(38, 31, ax - 22, 14);
  ctx.strokeStyle = '#627581'; ctx.lineWidth = 3;
  strokeLine(47, 125, ax, 38); strokeLine(ax, 38, ax, ay);
  ctx.strokeStyle = '#334c5b'; ctx.lineWidth = 2;
  for (let y = 60; y < floorY - 35; y += 60) {
    strokeLine(40, y, 54, y + 30); strokeLine(54, y + 30, 40, y + 60);
  }
  ctx.fillStyle = '#12202a'; ctx.fillRect(26, floorY - 9, 43, 9);
  const dx = b.x - ax, dy = b.y - ay, length = Math.hypot(dx, dy), end = 1 - b.r / length;
  ctx.strokeStyle = '#91a0a8'; ctx.lineWidth = 2.5;
  strokeLine(ax, ay, ax + dx * end, ay + dy * end);
  const links = Math.ceil(length * end / 15);
  for (let i = 0; i <= links; i++) {
    const t = i / links * end;
    ctx.save(); ctx.translate(ax + dx * t, ay + dy * t); ctx.rotate(-wreck.angle);
    ctx.strokeStyle = i % 2 ? '#5e727e' : '#a1adb3'; ctx.lineWidth = 1.6;
    ctx.beginPath(); ctx.ellipse(0, 0, i % 2 ? 2 : 3.5, 5, 0, 0, TAU); ctx.stroke(); ctx.restore();
  }
  ctx.fillStyle = wreck.held ? '#d6a15f' : '#64c5b0'; ctx.font = '9px monospace';
  ctx.fillText(wreck.held ? 'W / RELEASE' : 'SWING TEST', ax - 43, 23);
  drawBody(b);
}
function drawParticles() {
  for (const p of particles) {
    ctx.save(); ctx.globalAlpha = clamp(p.life / (p.max || 1), 0, 1);
    if (p.type === 'ring') {
      ctx.strokeStyle = '#ffb16d'; ctx.lineWidth = 5 * p.life / p.max;
      ctx.beginPath(); ctx.arc(p.x, p.y, p.size, 0, TAU); ctx.stroke();
    } else {
      ctx.translate(p.x, p.y); ctx.rotate(p.angle);
      ctx.fillStyle = p.type === 'chip' ? '#d6a467' : p.type === 'spark' ? '#ffcc79' : '#b7a48a';
      if (p.type === 'dust') {
        ctx.globalAlpha *= .18; ctx.beginPath(); ctx.arc(0, 0, p.size + (1 - p.life) * 9, 0, TAU); ctx.fill();
      } else ctx.fillRect(-p.size / 2, -1, p.size, p.type === 'spark' ? 1.8 : 3);
    }
    ctx.restore();
  }
}
function placement() {
  if (!pointer || pointer.mode !== 'create') return null;
  const a = pointer.start, b = pointer.current, length = Math.hypot(b.x - a.x, b.y - a.y);
  if (pointer.tool === 'plank') return { shape: 'box', kind: 'plank', x: (a.x + b.x) / 2,
    y: (a.y + b.y) / 2, w: Math.max(40, length), h: 12, a: Math.atan2(b.y - a.y, b.x - a.x) };
  if (pointer.tool === 'box') {
    const size = Math.abs(b.x - a.x) < 5 ? 44 : clamp(44 + b.x - a.x, 28, 90);
    return { shape: 'box', kind: 'crate', x: a.x, y: a.y, w: size, h: size, a: 0 };
  }
  return { shape: 'circle', kind: pointer.tool, x: a.x, y: a.y, r: pointer.tool === 'bomb' ? 16 : 20, a: 0 };
}
function drawInteraction() {
  const ghost = placement();
  if (ghost) {
    drawBody({ ...ghost, shade: 0, fuse: null, id: 0 }, .5);
    ctx.strokeStyle = '#79d7c2'; ctx.lineWidth = 1 / (fit * camera.zoom); ctx.setLineDash([5, 5]);
    ctx.beginPath(); ctx.moveTo(pointer.start.x, pointer.start.y); ctx.lineTo(pointer.current.x, pointer.current.y); ctx.stroke(); ctx.setLineDash([]);
  }
  if (mouseJoint) {
    const p = worldPoint(mouseJoint.body, mouseJoint.local), t = mouseJoint.target;
    ctx.strokeStyle = '#8ad8c5'; ctx.lineWidth = 1.5;
    strokeLine(p.x, p.y, t.x, t.y); ctx.beginPath(); ctx.arc(p.x, p.y, 4, 0, TAU); ctx.stroke();
  }
}
function render() {
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0); drawBackground(); ctx.save();
  const scale = fit * camera.zoom;
  const sx = Math.sin(simTime * 137) * shake, sy = Math.sin(simTime * 113 + 2) * shake * .6;
  ctx.translate(width / 2 + sx, height / 2 + sy); ctx.scale(scale, scale); ctx.translate(-camera.x, -camera.y);
  for (const d of decals) {
    const g = ctx.createRadialGradient(d.x, d.y, 0, d.x, d.y, d.r);
    g.addColorStop(0, `rgba(9,12,16,${d.life / 9})`); g.addColorStop(1, 'rgba(9,12,16,0)');
    ctx.fillStyle = g; ctx.fillRect(d.x - d.r, d.y - d.r, d.r * 2, d.r * 2);
  }
  drawGround(); for (const b of terrain) drawBody(b);
  for (const b of bodies) drawBombDanger(b);
  drawCrane();
  for (const b of bodies) drawBody(b);
  drawParticles();
  const now = performance.now();
  for (const b of bodies) drawScoreFlash(b, now);
  drawInteraction(); ctx.restore();
  const vignette = ctx.createRadialGradient(width / 2, height / 2, Math.min(width, height) * .24,
    width / 2, height / 2, Math.hypot(width, height) * .64);
  vignette.addColorStop(0, 'rgba(4,9,15,0)'); vignette.addColorStop(1, 'rgba(4,9,15,.46)');
  ctx.fillStyle = vignette; ctx.fillRect(0, 0, width, height);
  if (slowMotion) {
    ctx.save(); ctx.translate(24, 52); ctx.rotate(-.04);
    ctx.fillStyle = '#172530e8'; ctx.fillRect(0, 0, 128, 30);
    ctx.strokeStyle = '#79d7c2'; ctx.lineWidth = 1.5; ctx.strokeRect(0, 0, 128, 30);
    ctx.font = 'bold 16px monospace'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillStyle = '#79d7c2'; ctx.fillText('SLOW-MO', 64, 16); ctx.restore();
  }
  if (paused) {
    ctx.save(); ctx.translate(width / 2, height / 2); ctx.rotate(-.08);
    ctx.fillStyle = '#172530e8'; ctx.fillRect(-98, -32, 196, 64);
    ctx.strokeStyle = '#e1b879'; ctx.lineWidth = 2; ctx.strokeRect(-98, -32, 196, 64);
    ctx.font = 'bold 30px monospace'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillStyle = '#e1b879'; ctx.fillText('PAUSED', 0, 1); ctx.restore();
  }
}

// Pointer capture makes throwing and drawing work even outside the canvas edge.
function screenPoint(event) {
  const rect = canvas.getBoundingClientRect();
  return { x: event.clientX - rect.left, y: event.clientY - rect.top };
}
function toWorld(p) {
  const scale = fit * camera.zoom;
  return { x: camera.x + (p.x - width / 2) / scale, y: camera.y + (p.y - height / 2) / scale };
}
function pick(p) {
  for (let i = bodies.length - 1; i >= 0; i--) {
    const b = bodies[i], q = localPoint(b, p.x, p.y);
    if (b.shape === 'circle' ? q.x * q.x + q.y * q.y <= b.r * b.r : Math.abs(q.x) <= b.w / 2 && Math.abs(q.y) <= b.h / 2) return b;
  }
  return null;
}
canvas.addEventListener('pointerdown', event => {
  if (pointer || (event.button !== 0 && event.button !== 2 && event.button !== 1)) return;
  event.preventDefault(); canvas.focus({ preventScroll: true }); canvas.setPointerCapture(event.pointerId);
  const screen = screenPoint(event), point = toWorld(screen);
  if (event.button === 2 || event.button === 1 || spaceDown) {
    pointer = { id: event.pointerId, mode: 'pan', screen, startScreen: screen,
      cameraX: camera.x, cameraY: camera.y }; canvas.style.cursor = 'grabbing'; return;
  }
  pointer = { id: event.pointerId, mode: 'idle', start: point, current: point, tool };
  const body = pick(point);
  if (tool === 'select' && body) {
    mouseJoint = { body, local: localPoint(body, point.x, point.y), target: point };
    pointer.mode = 'grab'; canvas.style.cursor = 'grabbing';
  } else if (tool === 'eraser' && body) { debris(body.x, body.y, 13); removeBody(body); }
  else if (tool !== 'select' && tool !== 'eraser') pointer.mode = 'create';
});
canvas.addEventListener('pointermove', event => {
  if (!pointer || pointer.id !== event.pointerId) return;
  const screen = screenPoint(event);
  if (pointer.mode === 'pan') {
    const dx = screen.x - pointer.startScreen.x, dy = screen.y - pointer.startScreen.y;
    camera.x = pointer.cameraX - dx / (fit * camera.zoom);
    camera.y = pointer.cameraY - dy / (fit * camera.zoom);
    if (Math.hypot(dx, dy) > 3 && spaceDown) spacePanned = true;
  } else {
    pointer.current = toWorld(screen);
    if (mouseJoint) mouseJoint.target = pointer.current;
  }
});
function endPointer(event, cancelled = false) {
  if (!pointer || pointer.id !== event.pointerId) return;
  if (!cancelled && pointer.mode === 'create') {
    pointer.current = toWorld(screenPoint(event));
    const p = placement();
    if (p.shape === 'box') box(p.x, p.y, p.w, p.h, { kind: p.kind, angle: p.a });
    else ball(p.x, p.y, p.r, p.kind === 'bomb' ? { kind: 'bomb', restitution: .08, density: .0035 } : {});
  }
  mouseJoint = null; pointer = null; canvas.style.cursor = tool === 'select' ? 'grab' : 'crosshair';
  if (canvas.hasPointerCapture(event.pointerId)) canvas.releasePointerCapture(event.pointerId);
}
canvas.addEventListener('pointerup', event => endPointer(event));
canvas.addEventListener('pointercancel', event => endPointer(event, true));
canvas.addEventListener('lostpointercapture', event => { if (pointer?.id === event.pointerId) endPointer(event, true); });
canvas.addEventListener('contextmenu', event => event.preventDefault());
canvas.addEventListener('wheel', event => {
  event.preventDefault(); if (pointer) return;
  const screen = screenPoint(event), before = toWorld(screen);
  camera.zoom = clamp(camera.zoom * Math.exp(-clamp(event.deltaY, -160, 160) * .0015), .4, 2.5);
  const after = toWorld(screen); camera.x += before.x - after.x; camera.y += before.y - after.y;
}, { passive: false });
function setHint(text) {
  const span = ui.hint.querySelector('span');
  if (span) span.textContent = text; else ui.hint.textContent = text;
}
function chooseTool(name) {
  if (!toolNames.includes(name)) return;
  tool = name; mouseJoint = null;
  if (pointer && pointer.mode !== 'pan') pointer.mode = 'idle';
  for (const button of document.querySelectorAll('.tool-btn')) button.setAttribute('aria-pressed', String(button.dataset.tool === name));
  canvas.style.cursor = name === 'select' ? 'grab' : 'crosshair';
  const hints = { select: 'Drag a body at any point; release to throw. Right-drag or Space-drag to pan.',
    box: 'Click for a 44px crate. Drag horizontally to choose a size from 28–90px.',
    plank: 'Drag between two points to cut a plank. Minimum length: 40px.',
    ball: 'Click to drop a copper ball. Try a ramp, a tower, or zero gravity.',
    bomb: 'Drop a bomb. Hard hits detonate; gentle contact lights a 1.6-second fuse.',
    eraser: 'Click a body to remove it. C clears the workshop and resets demolition.' };
  setHint(hints[name]);
}
function setGravity(mode) {
  gravityMode = mode; cache.clear();
  for (const button of document.querySelectorAll('.grav-btn')) button.setAttribute('aria-pressed', String(button.dataset.grav === mode));
  showToast(`${{ normal: 'Normal', low: 'Moon', zero: 'Zero', flip: 'Reverse' }[mode]} gravity`);
}
function togglePause() {
  paused = !paused; accumulator = 0; ui.pause.setAttribute('aria-pressed', String(paused));
  const label = ui.pause.querySelector('span'); if (label) label.textContent = paused ? 'Resume' : 'Pause';
}
for (const b of document.querySelectorAll('.tool-btn')) b.addEventListener('click', () => chooseTool(b.dataset.tool));
for (const b of document.querySelectorAll('.scene-btn')) b.addEventListener('click', () => loadScene(b.dataset.scene));
for (const b of document.querySelectorAll('.grav-btn')) b.addEventListener('click', () => setGravity(b.dataset.grav));
ui.pause.addEventListener('click', togglePause);
$('#btn-clear').addEventListener('click', () => { clearWorld(true, true); setHint('A clean test floor. Choose a material or load a scene.'); });
ui.wreck.addEventListener('click', toggleWreck); $('#btn-shake').addEventListener('click', shakeWorld);
window.addEventListener('keydown', event => {
  if (/^(INPUT|TEXTAREA|SELECT)$/.test(event.target.tagName) || event.target.isContentEditable) return;
  if (event.ctrlKey || event.metaKey || event.altKey) return;
  const key = event.key.toLowerCase();
  if (event.code === 'Space') {
    event.preventDefault(); if (!event.repeat) { spaceDown = true; spacePanned = pointer?.mode === 'pan'; }
    return;
  }
  if (event.repeat) return;
  if (/^[1-6]$/.test(key)) chooseTool(toolNames[Number(key) - 1]);
  else if ({ v: 'select', p: 'plank', o: 'ball', b: 'bomb', e: 'eraser' }[key]) chooseTool({ v: 'select', p: 'plank', o: 'ball', b: 'bomb', e: 'eraser' }[key]);
  else if (key === 'g') { const modes = Object.keys(gravityValues); setGravity(modes[(modes.indexOf(gravityMode) + 1) % modes.length]); }
  else if (key === 's') { event.preventDefault(); slowMotion = !slowMotion; }
  else if (key === 'w') toggleWreck(); else if (key === 'h') shakeWorld();
  else if (key === 'c') { clearWorld(true, true); setHint('A clean test floor. Choose a material or load a scene.'); }
});
window.addEventListener('keyup', event => {
  if (event.code !== 'Space') return;
  event.preventDefault(); if (spaceDown && !spacePanned) togglePause(); spaceDown = false; spacePanned = false;
});
window.addEventListener('blur', () => {
  spaceDown = false;
  spacePanned = false;
  pointer = null;
  mouseJoint = null;
  canvas.style.cursor = tool === 'select' ? 'grab' : 'crosshair';
});
// ResizeObserver follows the wrap; window resize also catches a monitor's DPR change.
window.addEventListener('resize', resize);
document.addEventListener('visibilitychange', () => { previousFrame = null; accumulator = 0; });
// The markup's legacy tool hints are brought in line with the numeric shortcuts.
for (const [index, name] of toolNames.entries()) {
  const button = document.querySelector(`.tool-btn[data-tool="${name}"]`);
  button.setAttribute('aria-keyshortcuts', String(index + 1));
  button.title = `${name === 'box' ? 'Crate' : name} (${index + 1}${name === 'bomb' ? ' / B' : ''})`;
  const keycap = button.querySelector('kbd'); if (keycap) keycap.textContent = String(index + 1);
}
function frame(timestamp) {
  if (previousFrame === null) previousFrame = timestamp;
  const elapsed = Math.min(.1, Math.max(0, (timestamp - previousFrame) / 1000));
  previousFrame = timestamp;
  if (!paused) {
    accumulator += elapsed * (slowMotion ? .35 : 1);
    while (accumulator >= STEP) { step(); accumulator -= STEP; }
  } else accumulator = 0;
  render(); requestAnimationFrame(frame);
}
resize(); initialized = true; loadScene('tower'); chooseTool('select');
setHint('A seven-storey test. Drag a crate, drop a bomb, or press W to swing. 1–6 tools.');
new ResizeObserver(resize).observe(wrap);
canvas.style.touchAction = 'none'; requestAnimationFrame(frame);
