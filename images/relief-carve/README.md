# Relief Carve

Image → high-resolution CNC relief, packaged for umbrelOS (`maker-relief-carve`, port 8733).

- **Height from brightness** (logos, line art) or **AI depth** (photos) on the Umbrel's
  CPU: Depth Anything 3 Mono-Large (best) or Depth Anything V2 Small (fast), both
  Apache-2.0. Detail levels: *Standard* (one pass), *High* (larger pass averaged with its
  mirror image) and *Max* (High plus overlapping 518 px close-up tiles, each fitted to the
  whole-image depth and merged as fine detail only, so tiles never bend the big shapes).
- **Bas-relief compression**: slopes are compressed logarithmically (and the steepest
  cliffs optionally capped) and the height map is rebuilt with a multigrid Poisson solver,
  so fine detail keeps its height while big depth jumps shrink.
- **Shape controls**: depth, invert, background cutoff, height curve, smoothing, sharpen,
  fine photo detail, flat frame rim, transparency as floor.
- **Fusion 360 / other CAM**: watertight binary STL (adjustable mesh spacing and base) and
  a 16-bit grayscale PNG height map with its physical size in `pHYs`.
- **Snapmaker Artisan (200W CNC)**: roughing (flat or ball end mill, layered) and finishing
  (ball, V-bit, tapered ball nose; X, Y or X+Y raster), simulated result preview, and
  `.cnc` files with the same header Luban writes for the Artisan (`levelTwoCNCToolheadForSM2`,
  machine `A400`) so the touchscreen shows the thumbnail, size and time.
- **STL input**: *Exact* carves a part at its drawn size and heights (no smoothing or
  rescaling); *Relief* flattens a 3D model to a chosen depth. Any side or viewing angle,
  mm/cm/inch, scaling, space around the part and a depth limit. Height maps are computed on
  the CPU: heights are exact, walls are placed to within one grid step, undercuts stay solid.
- **Edges and relief type**: edge roll-off (soft, rounded or bevel) where the subject meets
  the flat background, a fade at the outer border that follows the printed outline, and
  raised, sunken (natural shape set into the surface) or intaglio (mold) reliefs. Distances
  are exact and placed between grid cells, so slopes don't copy the outline's stair-steps.
- **3D printing**: relief prints in 1-4 colours and lithophanes (dark = thick, frame,
  optional mirror, backlit preview). Colours are height bands (each printed layer is one
  colour, so an AMS only swaps at the change heights), exported as one STL per colour, a
  3MF with every part in place, and a one-body STL plus the change heights for slicer
  colour changes, optionally with the side walls wrapped in
  one color by a full-height skin. Rectangle, circle, oval or image-outline
  shapes, optional hanging hole. Meshes are watertight and adaptively simplified (RTIN, the
  scheme behind Mapbox's Martini) to a chosen tolerance; output as STL per body and a 3MF
  with all parts in place.
- **Bit library**: Snapmaker's 3.175 mm and 4 mm shank sets with the feeds from Snapmaker's
  *Recommended parameters for 200W CNC module*, plus custom bits saved in `/data/tools.json`.

## How it is built

| Part | Where it runs |
|---|---|
| `server/server.py` | Python stdlib HTTP server: static files, depth jobs (`POST /api/depth?model=&quality=`, `GET /api/depth/<id>`, `GET /api/depth/<id>/result`; `&wait=1` for a direct answer), `GET/PUT /api/tools`, `GET/PUT /api/settings`, `GET /api/health` |
| `server/depth.py` | ONNX Runtime (CPU) inference, quality presets, mirror averaging, tiled detail merge |
| `server/fp16_to_fp32.py` | Build-time conversion of the fp16 DA3 export to fp32 for CPU inference |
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
    node tests/relief.test.mjs
    node tests/model.test.mjs
    python3 tests/test_depth.py      # numpy, pillow, onnx, onnxruntime

The tests simulate the material on the design grid and check that no move gouges the final
surface, no rapid move touches remaining stock, the finish gets within tolerance, and the
G-code header and moves read back correctly. The print mesh tests check that every shape is
watertight and manifold with outward normals, matches the reference volume, stays within
the mesh tolerance, and that 1-4 colour bodies stack without overlap and add up to the
single solid (including a noisy surface that creates many single-corner contacts).

## Run without Umbrel

    docker build -t relief-carve images/relief-carve
    docker run --rm -p 8080:8080 -v "$PWD/rc-data:/data" relief-carve    # http://localhost:8080

## Models and licences

| Model | Licence | Source |
|---|---|---|
| Depth Anything 3 Mono-Large | Apache-2.0 (ByteDance) | fp16 ONNX export `Jens-Duttke/Depth-Anything-3-MONO-ONNX` (Apache-2.0), converted to fp32 at build time |
| Depth Anything V2 Small | Apache-2.0 | `onnx-community/depth-anything-v2-small` |

Both allow commercial use of what you make. (DA3 Large/Giant and DA2 Base/Large are
non-commercial and are not included.)
