const test = require("node:test");
const assert = require("node:assert/strict");
const { samplePlastic, boardLight, createDetector, createTracker } = require("../puck-tracking");

const triangle = { A: {x: 25, y: 10}, B: {x: 25, y: 230}, C: {x: 290, y: 120} };
const config = {
  red: { hueCenter: 0, hueRange: 20, satMin: 0.55, valMin: 0.6 },
  blue: { hueCenter: 215, hueRange: 25, satMin: 0.55, valMin: 0.6 },
  puckRadius: 14,
  detection: { minBlobArea: 200, maxBlobArea: 20000, minCircularity: 0.4 },
};
const red = [206, 32, 44], blue = [35, 96, 210], wood = [185, 149, 102];
function scene({ scale = 1, tint = [1, 1, 1], pieces = [], background = wood } = {}) {
  const width = 320 * scale, height = 240 * scale;
  const data = new Uint8ClampedArray(width * height * 4);
  function pixel(x, y, rgb) {
    const i = 4 * (y * width + x);
    for (let c = 0; c < 3; c++) data[i + c] = rgb[c] * tint[c];
    data[i + 3] = 255;
  }
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) pixel(x, y, background);
  }
  for (const [cx, cy, rgb, r = 14, shape = "disk"] of pieces) {
    for (let dy = -r * scale; dy <= r * scale; dy++) {
      for (let dx = -r * scale; dx <= r * scale; dx++) {
        if (shape !== "square" && Math.hypot(dx, dy) > r * scale) continue;
        if (shape === "ring" && Math.hypot(dx, dy) < 0.62 * r * scale) continue;
        pixel(cx * scale + dx, cy * scale + dy, rgb);
      }
    }
  }
  return { width, height, data };
}
const detect = (detector, frame, cfg = config) => detector.detect(frame, cfg, {
  scale: frame.width / 320, tri: triangle, radiusAt: () => cfg.puckRadius,
});
const positions = pucks => pucks.map(p => [p.x, p.y, p.team]).sort((a,b) => a[0] - b[0]);

test("red samples across the hue seam ignore glare and the wrong team", () => {
  const sample = samplePlastic([
    200, 30, 28, 255, 200, 28, 30, 255, 250, 250, 250, 255, ...blue, 255,
  ], "red");
  assert.equal(sample.h, 0);
  assert.equal(sample.s, 0.86);
  assert.equal(samplePlastic([255, 255, 255, 255, ...blue, 255], "red"), null);
});

test("reference lighting compensates for exposure and channel changes without rewriting settings", () => {
  const pieces = [[86, 90, red], [171, 135, blue]];
  const detector = createDetector();
  const light = boardLight(scene({ pieces }), triangle, 1);
  assert.deepEqual(light, wood);
  const cfg = { ...config, red: {...config.red, boardLight: light}, blue: {...config.blue, boardLight: light} };
  const saved = JSON.stringify(cfg);
  for (const tint of [[0.44, 0.51, 0.56], [0.56, 0.5, 0.4], [1.22, 1.12, 1.03]]) {
    const frame = scene({ tint, pieces });
    assert.deepEqual(positions(detect(detector, frame, cfg)), [[86,90,"red"],[171,135,"blue"]]);
  }
  assert.equal(JSON.stringify(cfg), saved);
});

test("existing calibrations adapt in-session and reset on a camera change", () => {
  const detector = createDetector();
  const pieces = [[130, 120, red]];
  const shadow = scene({ pieces, tint: [0.4, 0.45, 0.48] });
  detect(detector, scene({ pieces }));
  assert.equal(detect(detector, shadow).length, 1);
  detector.reset();
  assert.equal(detect(detector, shadow).length, 0);
});

test("a broad hue range does not turn a reflection, wood, or square into a puck", () => {
  const loose = { hueRange: 60, satMin: 0.1, valMin: 0.1 };
  const cfg = { ...config, red: {...loose, hueCenter: 2}, blue: {...loose, hueCenter: 220} };
  const frame = scene({ scale: 2, pieces: [
    [52, 70, red], [96, 132, blue], [150, 110, [113, 90, 62]],
    [118, 74, [224, 221, 225]], [55, 160, [110, 46, 112]],
    [118, 160, red, 6], [197, 118, blue, 14, "square"], [56, 114, red, 25],
  ] });
  assert.deepEqual(positions(detect(createDetector(), frame, cfg)), [[52,70,"red"], [96,132,"blue"]]);
});

test("edge-straddling pucks and plastic around a metal center retain their CSS positions", () => {
  for (const scale of [1, 2]) {
    const frame = scene({ scale, pieces: [[25, 100, red], [125,120,blue,14,"ring"]] });
    assert.deepEqual(positions(detect(createDetector(), frame)), [[25,100,"red"], [125,120,"blue"]]);
  }
});

test("same-color touching pairs stay distinct, including diagonal contact", () => {
  for (const scale of [1, 2]) {
    for (const [dx, dy] of [[28,0], [0,28], [20,19]]) {
      const frame = scene({ scale, pieces: [[95,95,blue], [95+dx,95+dy,blue]] });
      const pucks = detect(createDetector(), frame);
      assert.equal(pucks.length, 2);
      for (const [x, y] of [[95,95], [95+dx,95+dy]]) {
        assert.ok(pucks.some(p => p.team === "blue" && Math.hypot(p.x - x, p.y - y) < 0.5));
      }
    }
  }
});

test("a broad red stripe cannot impersonate a touching pair", () => {
  const frame = scene({pieces:[[94,115,red,14,"square"],[121,115,red,14,"square"]]});
  assert.deepEqual(detect(createDetector(),frame), []);
});

function timeline() {
  const tracker = createTracker();
  let now = 0;
  return (pucks, dt = 125) => tracker.update(pucks, 14, now += dt);
}
const puck = (x = 50, team = "red") => ({ x, y: 80, team });

test("a one-frame flash is never confirmed, jitter is smoothed and two missed frames recover", () => {
  const scan = timeline();
  assert.deepEqual(scan([puck()]), {pucks: [], settled: false});
  assert.deepEqual(scan([]), {pucks: [], settled: true});
  scan([puck()]);
  const stable = scan([puck(52)]);
  assert.ok(stable.settled);
  const [p] = stable.pucks;
  assert.ok(p.x > 50 && p.x < 52);
  for (let i = 0; i < 2; i++) assert.deepEqual(scan([]), {pucks:[p], settled:false});
  const recovered = scan([puck(51)]);
  assert.equal(recovered.pucks[0].trackId, p.trackId);
  assert.ok(recovered.settled);
});

test("a removed puck is never score-ready while held, and a paused feed expires tracks", () => {
  const scan = timeline();
  scan([puck()]); scan([puck()]);
  assert.equal(scan([]).settled, false);
  assert.equal(scan([]).settled, false);
  assert.deepEqual(scan([]), {pucks: [], settled: true});
  scan([puck()]); scan([puck()]);
  assert.deepEqual(scan([puck()], 900), {pucks: [], settled:false});
});

test("an isolated color error cannot switch teams or count twice, a real replacement can", () => {
  const scan = timeline();
  const r = puck(), b = puck(50, "blue");
  scan([r]); scan([r]);
  const uncertain = scan([b]);
  assert.equal(uncertain.settled, false);
  assert.deepEqual(positions(uncertain.pucks), [[50,80,"red"]]);
  assert.ok(scan([r]).settled);
  scan([b]); scan([]); scan([b]);
  assert.deepEqual(positions(scan([b]).pucks), [[50,80,"red"]]);
  scan([r]);
  scan([b]); scan([b]);
  const replaced = scan([b]);
  assert.deepEqual(positions(replaced.pucks), [[50,80,"blue"]]);
  assert.ok(replaced.settled);
});

test("a reset discards pending and confirmed observations before the next camera frame", () => {
  const tracker = createTracker();
  tracker.update([puck()], 14, 0);
  tracker.update([puck(), puck(95)], 14, 125);
  tracker.reset();
  assert.deepEqual(tracker.update([puck(95)], 14, 250), {pucks:[], settled:false});
});

test("nearby pucks keep unique tracks and significant movement bypasses smoothing", () => {
  const scan = timeline();
  scan([puck(50),puck(80)]);
  const stable = scan([puck(80),puck(50)]);
  const moved = scan([puck(81),puck(65)]);
  assert.equal(moved.settled, false);
  assert.equal(moved.pucks[0].x,65);
  assert.deepEqual(moved.pucks.map(p=>p.trackId), stable.pucks.map(p=>p.trackId));
  assert.ok(scan([puck(65),puck(81)]).settled);
});
