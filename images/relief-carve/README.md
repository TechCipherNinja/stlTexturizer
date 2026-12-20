# Relief Carve

Image → high-resolution CNC relief, packaged for umbrelOS (`maker-relief-carve`, port 8733).

- **Height from brightness** (logos, line art) or **AI depth** (photos) using
  Depth Anything V2 Small (Apache-2.0) running on the Umbrel's CPU.
- **Shape controls**: depth, invert, background cutoff, height curve, smoothing, sharpen,
  fine photo detail, flat frame rim, transparency as floor.
- **Fusion 360 / other CAM**: watertight binary STL (adjustable mesh spacing and base) and
  a 16-bit grayscale PNG height map with its physical size in `pHYs`.
- **Snapmaker Artisan (200W CNC)**: roughing (flat or ball end mill, layered) and finishing
  (ball, V-bit, tapered ball nose; X, Y or X+Y raster), simulated result preview, and
  `.cnc` files with the same header Luban writes for the Artisan (`levelTwoCNCToolheadForSM2`,
  machine `A400`) so the touchscreen shows the thumbnail, size and time.
- **3D printing**: relief prints, lithophanes (dark = thick, frame, optional mirror, backlit
  preview) and two-color splits (base body + raised body for dual extrusion, plus the Z
  height for a single-extruder filament change), optionally with the side walls wrapped in
  one color by a full-height skin. Rectangle, circle, oval or image-outline
  shapes, optional hanging hole. Meshes are watertight and adaptively simplified (RTIN, the
  scheme behind Mapbox's Martini) to a chosen tolerance; output as STL per body and a 3MF
  with all parts in place.
- **Bit library**: Snapmaker's 3.175 mm and 4 mm shank sets with the feeds from Snapmaker's
  *Recommended parameters for 200W CNC module*, plus custom bits saved in `/data/tools.json`.

## How it is built

| Part | Where it runs |
|---|---|
| `server/server.py` | Python stdlib HTTP server: static files, `POST /api/depth`, `GET/PUT /api/tools`, `GET/PUT /api/settings`, `GET /api/health` |
| `server/depth.py` | ONNX Runtime (CPU) inference, ImageNet normalisation, sides rounded to multiples of 14 |
| `web/js/relief.js` | Height-map pipeline (browser worker) |
| `web/js/toolpath.js` | Drop-cutter on the height grid for flat / ball / V / tapered ball profiles, raster roughing and finishing, staircase handling at steep walls, G-code writer, cut simulation |
| `web/js/export.js` | STL and 16-bit PNG writers |
| `web/js/printmesh.js` | Shape masks, adaptive watertight solids, STL/3MF writers for 3D printing |

The Dockerfile downloads three.js, fflate and the ONNX model at build time, so the running
app makes no outside requests.

## G-code conventions

- Z0 = top of the stock; XY origin = relief centre or a corner (your choice).
- Each operation is its own file: change the bit and re-zero Z between files.
- Spindle: `M3 P<percent>` (Luban's style; P100 = 18,000 rpm on the 200W module) or
  `M3 S<rpm>`, then a spin-up dwell. Ends with `M5` and a park move.
- *Keep the bit inside the relief* never lets the bit cut outside the relief rectangle
  (it leaves a rim as wide as the bit radius). *Run past the edges* lets the bit centre go
  one radius past the edge for clean borders.

## Tests

    node tests/toolpath.test.mjs
    node tests/printmesh.test.mjs

The tests simulate the material on the design grid and check that no move gouges the final
surface, no rapid move touches remaining stock, the finish gets within tolerance, and the
G-code header and moves read back correctly. The print mesh tests check that every shape is
watertight with outward normals, matches the reference volume, stays within the mesh
tolerance, and that the two-color bodies add up to the single solid.

## Run without Umbrel

    docker build -t relief-carve images/relief-carve
    docker run --rm -p 8080:8080 -v "$PWD/rc-data:/data" relief-carve    # http://localhost:8080
