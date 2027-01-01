// Camera-independent detection and tracking. Coordinates outside the pixel
// classifier are CSS pixels, like the saved calibration and scoring geometry.
const PuckTracking = (() => {
  const clamp = (x, lo, hi) => Math.max(lo, Math.min(hi, x));
  function hueDistance(a, b) {
    const d = Math.abs(a - b);
    return Math.min(d, 360 - d);
  }

  function rgbToHsv(r, g, b) {
    const max = Math.max(r, g, b);
    const delta = max - Math.min(r, g, b);
    let h = 0;
    if (delta) {
      if (max === r) h = (g - b) / delta;
      else if (max === g) h = (b - r) / delta + 2;
      else h = (r - g) / delta + 4;
      h *= 60;
      if (h < 0) h += 360;
    }
    return { h, s: max ? delta / max : 0, v: max / 255 };
  }

  function median(values) {
    values.sort((a, b) => a - b);
    return values[Math.floor(values.length / 2)];
  }

  // Exclude metal, glare, and the wrong team's plastic. Red crosses the hue
  // seam, so 359° and 1° must average to 0°, not 180°.
  function samplePlastic(data, team) {
    const saturation = [], brightness = [];
    let x = 0, y = 0;
    for (let i = 0; i < data.length; i += 4) {
      const r = data[i], g = data[i + 1], b = data[i + 2];
      if ((team === "red" ? r - Math.max(g, b) : b - Math.max(r, g)) < 10) continue;
      const { h, s, v } = rgbToHsv(r, g, b);
      if (s < 0.18 || v < 0.12) continue;
      x += Math.cos(h * Math.PI / 180) * s;
      y += Math.sin(h * Math.PI / 180) * s;
      saturation.push(s);
      brightness.push(v);
    }
    if (!saturation.length || saturation.length < data.length / 4 * 0.25) return null;
    return {
      h: (Math.round(Math.atan2(y, x) * 180 / Math.PI) + 360) % 360,
      s: median(saturation),
      v: median(brightness),
    };
  }

  // A sparse grid inside the triangle measures the same patch of board over
  // time. Channel medians are robust to a handful of pucks and painted lines.
  function boardLight({ data, width, height }, { A, B, C }, scale) {
    const channels = [[], [], []];
    const n = 24;
    for (let i = 0; i < n; i++) {
      for (let j = 0; j < n - i; j++) {
        const u = (i + 1/3) / n, v = (j + 1/3) / n;
        const x = Math.floor((A.x + u * (B.x - A.x) + v * (C.x - A.x)) * scale);
        const y = Math.floor((A.y + u * (B.y - A.y) + v * (C.y - A.y)) * scale);
        if (x < 0 || y < 0 || x >= width || y >= height) continue;
        const k = 4 * (y * width + x);
        const peak = Math.max(data[k], data[k + 1], data[k + 2]);
        if (peak < 30 || peak > 250) continue;
        for (let c = 0; c < 3; c++) channels[c].push(data[k + c]);
      }
    }
    return channels[0].length >= 50 ? channels.map(median) : null;
  }

  // Correct exposure and tint separately. Never learn from detected puck
  // colors or write a changing lighting estimate back to the calibration.
  function colorModel(team, light, fallback) {
    const ref = team.boardLight || fallback;
    let gains = [1, 1, 1];
    if (light && Array.isArray(ref) && ref.length === 3 &&
        light.every(c => c >= 12) && ref.every(c => Number.isFinite(c) && c >= 12)) {
      const ratio = (ref[0] + ref[1] + ref[2]) / (light[0] + light[1] + light[2]);
      const exposure = clamp(ratio, 0.55, 2.2);
      gains = light.map((value, i) => exposure * clamp(ref[i] / value / ratio, 0.80, 1.25));
    }
    return { ...team, gains };
  }

  function classify(r, g, b, red, blue) {
    // Require unambiguous channel dominance even with both hue sliders wide.
    // Reject gray shadows and reflections before doing HSV arithmetic.
    const isRed = r > b;
    const peak = isRed ? r : b;
    const advantage = peak - Math.max(g, isRed ? b : r);
    if (advantage < 8 || advantage < peak * 0.07) return 0;
    const model = isRed ? red : blue;
    const other = isRed ? blue : red;
    const gain = model.gains;
    const { h, s, v } = rgbToHsv(r * gain[0], g * gain[1], b * gain[2]);
    const distance = hueDistance(h, model.hueCenter);
    if (distance > model.hueRange || distance + 8 >= hueDistance(h, other.hueCenter)) return 0;
    // A near-perfect hue can survive a local shadow. At the fringes of a
    // wide hue range demand stronger color, especially on warm wood.
    const near = distance <= Math.min(12, model.hueRange / 2);
    if (v < Math.max(0.11, model.valMin * (near ? 0.65 : 1))) return 0;
    if (s < Math.max(0.16, model.satMin * (near ? 0.8 : 1))) return 0;
    if (distance > 20 && advantage < peak * 0.30) return 0;
    return isRed ? 1 : 2;
  }

  // Scan only the triangle plus a margin. Clip by row before classifying,
  // so an edge-straddling puck retains its full silhouette.
  function scanRows(tri, scale, radius, width, height, scan) {
    if (!tri) {
      for (let y = 0; y < height; y++) scan(y, 0, width);
      return;
    }
    const vertices = [tri.A, tri.B, tri.C];
    const cx = (tri.A.x + tri.B.x + tri.C.x) / 3;
    const cy = (tri.A.y + tri.B.y + tri.C.y) / 3;
    const points = vertices.map(p => {
      const dx = p.x - cx, dy = p.y - cy;
      const factor = 8 * radius / (Math.hypot(dx, dy) || 1);
      return { x: (p.x + dx * factor) * scale, y: (p.y + dy * factor) * scale };
    });
    for (let y = 0; y < height; y++) {
      let left = width, right = 0;
      for (let i = 0; i < 3; i++) {
        const a = points[i], b = points[(i + 1) % 3];
        if ((a.y > y) === (b.y > y)) continue;
        const x = a.x + (y - a.y) * (b.x - a.x) / (b.y - a.y);
        left = Math.min(left, x);
        right = Math.max(right, x);
      }
      if (right > left) scan(y, Math.max(0, Math.ceil(left)), Math.min(width, Math.ceil(right)));
    }
  }

  // Two touching pucks of one color can form a single connected component.
  // Split along its long axis only if the two halves fit separate disks of
  // the calibrated size, with a narrow join between them.
  function touchingPair(pixels, count, width, cx, cy, radius, limits) {
    let xx = 0, xy = 0, yy = 0;
    for (let i = 0; i < count; i++) {
      const dx = pixels[i] % width - cx, dy = Math.floor(pixels[i] / width) - cy;
      xx += dx * dx; xy += dx * dy; yy += dy * dy;
    }
    const angle = Math.atan2(2 * xy, xx - yy) / 2;
    const ux = Math.cos(angle), uy = Math.sin(angle);
    const pair = [{ x: 0, y: 0, area: 0 }, { x: 0, y: 0, area: 0 }];
    let neck = 0;
    for (let i = 0; i < count; i++) {
      const x = pixels[i] % width, y = Math.floor(pixels[i] / width);
      const along = (x - cx) * ux + (y - cy) * uy;
      if (Math.abs(along) < radius * 0.12) neck++;
      const p = pair[along < 0 ? 0 : 1];
      p.x += x; p.y += y; p.area++;
    }
    if (neck > 0.055 * count) return null;
    for (const p of pair) {
      if (p.area < limits.minBlobArea || p.area > limits.maxBlobArea) return null;
      p.x /= p.area; p.y /= p.area;
    }
    const [a, b] = pair;
    const separation = Math.hypot(a.x - b.x, a.y - b.y) / radius;
    if (separation < 1.75 || separation > 2.25) return null;
    let outside = 0;
    const limit = (radius * 1.12) ** 2;
    for (let i = 0; i < count; i++) {
      const x = pixels[i] % width, y = Math.floor(pixels[i] / width);
      if ((x-a.x)**2 + (y-a.y)**2 > limit && (x-b.x)**2 + (y-b.y)**2 > limit) outside++;
    }
    return outside <= count * 0.04 ? pair : null;
  }

  function createDetector() {
    // Reuse flood-fill buffers across scans instead of allocating per pixel.
    let mask = new Uint8Array(0), queue = new Int32Array(0);
    let sessionLight = null;
    function detect(frame, cfg, { scale, tri, radiusAt }) {
      const { width, height, data } = frame;
      const size = width * height;
      if (mask.length !== size) {
        mask = new Uint8Array(size);
        queue = new Int32Array(size);
      } else mask.fill(0);
      const light = tri && boardLight(frame, tri, scale);
      if (!sessionLight && light) sessionLight = light;
      const red = colorModel(cfg.red, light, sessionLight);
      const blue = colorModel(cfg.blue, light, sessionLight);
      scanRows(tri, scale, cfg.puckRadius, width, height, (y, from, to) => {
        const stop = y * width + to;
        for (let i = y * width + from; i < stop; i++) {
          const k = i * 4;
          mask[i] = classify(data[k], data[k + 1], data[k + 2], red, blue);
        }
      });

      const candidates = [];
      const { minBlobArea, maxBlobArea, minCircularity } = cfg.detection;
      for (let start = 0; start < size; start++) {
        const color = mask[start];
        if (!color) continue;
        let area = 0, sx = 0, sy = 0;
        let minX = width, maxX = 0, minY = height, maxY = 0;
        const visit = i => {
          if (mask[i] !== color) return;
          mask[i] = 0;
          queue[area++] = i;
        };
        visit(start);
        for (let head = 0; head < area; head++) {
          const i = queue[head], x = i % width, y = Math.floor(i / width);
          sx += x; sy += y;
          minX = Math.min(minX, x); maxX = Math.max(maxX, x);
          minY = Math.min(minY, y); maxY = Math.max(maxY, y);
          if (x > 0) visit(i - 1);
          if (x + 1 < width) visit(i + 1);
          if (y > 0) visit(i - width);
          if (y + 1 < height) visit(i + width);
        }
        if (area < minBlobArea || area > 2 * maxBlobArea) continue;
        const team = color === 1 ? "red" : "blue";
        const x = sx / area / scale, y = sy / area / scale;
        const diameter = 2 * radiusAt(x, y) * scale;
        const w = maxX - minX + 1, h = maxY - minY + 1;
        const fill = area / (w * h);
        const extent = Math.max(w, h) / diameter;
        if (Math.min(w, h) < diameter * 0.55 || extent > 2.3) continue;
        if (extent > 1.4) {
          if (extent >= 1.55 && area >= 2 * minBlobArea && area >= diameter ** 2 * 0.6) {
            const pair = touchingPair(queue, area, width, sx / area, sy / area, diameter / 2, cfg.detection);
            if (pair) {
              for (const p of pair) candidates.push({ x: p.x / scale, y: p.y / scale, area: p.area, team });
            }
          }
          continue;
        }
        if (area > maxBlobArea) continue;
        if (Math.min(w, h) < 0.65 * Math.max(w, h) || fill > 0.94) continue;
        if (fill < minCircularity) continue;
        candidates.push({ x, y, team, area });
      }
      // A highlight of the opposite color cannot be a second puck inside
      // the first one. Prefer the larger continuous region.
      const pucks = [];
      const counts = { red: 0, blue: 0 };
      for (const p of candidates.sort((a, b) => b.area - a.area)) {
        if (counts[p.team] >= 8) continue;
        if (pucks.some(q => Math.hypot(p.x - q.x, p.y - q.y) < cfg.puckRadius * 1.2)) continue;
        pucks.push(p);
        counts[p.team]++;
      }
      return pucks;
    }
    return { detect, reset: () => { sessionLight = null; } };
  }

  function createTracker() {
    let tracks = [], nextId = 1;
    function update(detections, radius, now) {
      // Never carry positions through a suspended tab or a stalled camera.
      tracks = tracks.filter(t => now - t.lastSeen < 500);
      const pairs = [];
      for (const t of tracks) {
        for (const p of detections) {
          const d = Math.hypot(p.x - t.x, p.y - t.y);
          if (d <= radius * 1.4) pairs.push({ t, p, d });
        }
        t.observed = false;
      }
      // Closest pairs first. One observation can never confirm two tracks.
      const used = new Set();
      for (const { t, p, d } of pairs.sort((a, b) => a.d - b.d)) {
        if (t.observed || used.has(p)) continue;
        used.add(p);
        t.observed = true;
        t.lastSeen = now;
        t.misses = 0;
        t.opposite = p.team === t.team ? 0 : t.opposite + 1;
        if (t.opposite) {
          if (t.confirmed && t.opposite < 3) continue;
          t.team = p.team;
          t.opposite = 0;
          t.hits = t.confirmed ? 1 : 0;
        }
        t.hits++;
        t.confirmed = t.hits >= 2;
        // Smooth small variations in the centroid, but follow real moves
        // immediately. A moving puck must settle before it can score.
        t.moving = d > Math.max(2, radius * 0.2);
        const weight = t.moving ? 1 : 0.45;
        t.x += (p.x - t.x) * weight;
        t.y += (p.y - t.y) * weight;
      }
      tracks = tracks.filter(t => {
        if (t.observed) return true;
        t.opposite = 0; // A team switch needs consecutive observations.
        t.misses++;
        return t.confirmed && t.misses <= 2;
      });
      for (const p of detections) {
        if (used.has(p)) continue;
        tracks.push({
          id: nextId++, x: p.x, y: p.y, team: p.team, lastSeen: now,
          hits: 1, opposite: 0, misses: 0, confirmed: false, observed: true,
        });
      }
      const pucks = tracks.filter(t => t.confirmed).map(t => ({
        x: t.x, y: t.y, team: t.team, trackId: t.id,
      }));
      const settled = tracks.every(t => t.confirmed && t.observed && !t.opposite && !t.moving);
      return { pucks, settled };
    }
    return { update, reset: () => { tracks = []; } };
  }

  return { rgbToHsv, samplePlastic, boardLight, createDetector, createTracker };
})();

if (typeof module !== "undefined") module.exports = PuckTracking;
