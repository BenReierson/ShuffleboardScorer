Shed Shuffle Scorer (iPad Safari)

What you got:
- Serve index.html, app.js, puck-tracking.js and style.css together.
- Runs all processing locally in the browser (no backend).
- Uses the iPad back camera (getUserMedia).

IMPORTANT: iPad Safari requires HTTPS for camera access.
You must serve these files over HTTPS (secure context).

Fastest option (recommended): mkcert + http-server (Mac/Linux)
1) Install mkcert:
   https://github.com/FiloSottile/mkcert

2) In this folder:
   mkcert -install
   mkcert localhost 127.0.0.1 ::1

   This creates:
   - localhost+2.pem
   - localhost+2-key.pem

3) Install and run http-server:
   npm i -g http-server
   http-server -S -C localhost+2.pem -K localhost+2-key.pem -p 8443

4) On your iPad (same Wi‑Fi), open:
   https://<YOUR_COMPUTER_IP>:8443

   Safari will warn about the certificate — accept it.
   Then allow camera permissions.

Usage
1) Calibration:
   - Triangle: drag 3 points to the triangle corners (right-most point is treated as the 10-point tip).
   - Boundaries: drag the 3 line segments to match 10/8, 8/7, 7/-10 boundaries.
   - Match the puck radius to the outer edge of a real puck. The detector uses this size to reject spots and oversized objects.
   - Tap “Sample Red Puck” and tap the colored plastic away from the metal and glare. Repeat for blue. Each sample also saves a lighting reference for the board.
   - Finish.

2) Game:
   - Start game, choose goal type/value.
   - Click “Score round” (or press Space).
   - App detects red/blue pucks and scores only those fully inside a zone, not touching any lines.

Tracking and light changes
- Existing calibrations work with a temporary lighting reference. Sample each puck color once to save a reference that carries across sessions.
- The app compares the current board color with the reference to compensate for exposure and tint. A hard shadow across just one puck or strong glare can still hide its color.
- Live tracking confirms new pucks over two scans. The overlay can hold a missing puck for two scans. Scoring waits for a fresh, stable reading and asks you to retry if the board is still changing after 1.2 seconds.
- Calibration and Test images show the current detection immediately. Use a still photo to check size and color settings.
- Scoring uses “circle must be farther than puckRadius + lineThickness/2 + epsilon from any boundary”.
- If you move the iPad, you may need to recalibrate (or tweak line thickness / epsilon).

Run the synthetic detection and tracking tests with `node --test` from this folder.
