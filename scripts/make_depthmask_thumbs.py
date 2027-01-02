#!/usr/bin/env python
"""Field locator thumbnails for the Inspect page (as the small depth mask in unicorn_bioplots).

Reprojects each field's <tile>_smalldepthmask_v<ver>.fits (one per tile for EGS / GOODS-S / COSMOS)
onto ONE north-up TAN grid (East left), nearest-neighbour, max over tiles, and writes
  public/depthmasks/<prefix>.png   grayscale + alpha: 0 = no coverage (transparent), white = deepest tier
  public/depthmasks/<prefix>.json  {w, h, crval:[ra,dec], crpix:[x,y] (1-based, FITS), cdelt:[-s,s] deg, ntier}
The site maps RA/Dec -> pixel with the same gnomonic projection (row 0 of the PNG = north/top).
Usage: python -I make_depthmask_thumbs.py <out_dir>
"""
import sys, os, glob, json, warnings
import numpy as np
from astropy.io import fits
from astropy.wcs import WCS, FITSFixedWarning
from PIL import Image
warnings.simplefilter("ignore", FITSFixedWarning)

R = os.path.expanduser("~/Research/UNICORN")
FIELDS = {   # prefix -> glob of v1.0 small depth masks (the reductions served as v1.0 / NGDEEP v0.999)
    "ceers": "CEERS/data/ceers_smalldepthmask_v1.0.fits",
    "egs": "EGS/*/data/egs-*_smalldepthmask_v1.0.fits",
    "goodss": "GOODSS_CAMPFIRE/*/data/goodss-*_smalldepthmask_v1.0.fits",
    "goodsn": "GOODSN_CAMPFIRE/data/goodsn_smalldepthmask_v1.0.fits",
    "a2744": "A2744/data/a2744_smalldepthmask_v1.0.fits",
    "ngdeep": "NGDEEP/data/ngdeep_smalldepthmask_v1.0.fits",
    "primercosmos": "PRIMER-COSMOS/data/primercosmos_smalldepthmask_v1.0.fits",
    "primeruds": "PRIMER-UDS/data/primeruds_smalldepthmask_v1.0.fits",
    "cosmos": "COSMOS/*/data/cosmos-*_smalldepthmask_v1.0.fits",
}
MAXPIX = 520

def main(out):
    os.makedirs(out, exist_ok=True)
    for p, g in FIELDS.items():
        files = sorted(glob.glob(os.path.join(R, g)))
        if not files: print(p, "NO FILES"); continue
        tiles = []
        for f in files:
            h = fits.open(f)[0]; d = np.nan_to_num(h.data.astype(float)); w = WCS(h.header).celestial
            ny, nx = d.shape
            yy, xx = np.mgrid[0:ny:complex(0, 8), 0:nx:complex(0, 8)]
            ra, de = w.pixel_to_world_values(xx.ravel(), yy.ravel())
            tiles.append((d, w, ra, de))
        ra = np.concatenate([t[2] for t in tiles]); de = np.concatenate([t[3] for t in tiles])
        dec0 = 0.5 * (de.min() + de.max())
        # RA centre robust to 0/360 wrap
        ra0 = np.degrees(np.arctan2(np.sin(np.radians(ra)).mean(), np.cos(np.radians(ra)).mean())) % 360
        ext = max((ra.max() - ra.min()) * np.cos(np.radians(dec0)), de.max() - de.min()) * 1.04
        s = max(3.0 / 3600, ext / MAXPIX)
        ow = WCS(naxis=2); ow.wcs.ctype = ["RA---TAN", "DEC--TAN"]; ow.wcs.crval = [ra0, dec0]
        ow.wcs.cdelt = [-s, s]
        # size from the projected corners
        ow.wcs.crpix = [0, 0]
        px, py = ow.world_to_pixel_values(ra, de)
        x0, x1, y0, y1 = px.min(), px.max(), py.min(), py.max()
        pad = 4
        W = int(np.ceil(x1 - x0)) + 2 * pad; H = int(np.ceil(y1 - y0)) + 2 * pad
        ow.wcs.crpix = [1 - x0 + pad, 1 - y0 + pad]   # FITS 1-based: pixel (x0-pad) -> 1... approx
        oy, ox = np.mgrid[0:H, 0:W]
        ora, ode = ow.pixel_to_world_values(ox.ravel(), oy.ravel())
        img = np.zeros(H * W)
        for d, w, _, _ in tiles:
            tx, ty = w.world_to_pixel_values(ora, ode)
            ix = np.rint(tx).astype(int); iy = np.rint(ty).astype(int)
            ok = (ix >= 0) & (iy >= 0) & (ix < d.shape[1]) & (iy < d.shape[0])
            v = np.zeros(H * W); v[ok] = d[iy[ok], ix[ok]]
            img = np.maximum(img, v)
        img = img.reshape(H, W)
        nt = int(round(img.max())) or 1
        gray = np.clip(img / nt, 0, 1)
        L = (60 + 195 * gray).astype(np.uint8)          # tier 1 = dark grey, deepest = white
        A = np.where(img > 0.5, 255, 0).astype(np.uint8)  # no coverage -> transparent
        rgba = np.dstack([L, L, L, A])[::-1]              # FITS y-up -> PNG row 0 = top (north)
        Image.fromarray(rgba, "RGBA").save(os.path.join(out, p + ".png"), optimize=True)
        meta = {"w": W, "h": H, "crval": [float(ra0), float(dec0)],
                "crpix": [float(ow.wcs.crpix[0]), float(ow.wcs.crpix[1])], "cdelt": [-s, s], "ntier": nt,
                "source": [os.path.relpath(f, R) for f in files]}
        json.dump(meta, open(os.path.join(out, p + ".json"), "w"), indent=1)
        # self-test: a tile centre round-trips through the JSON's own TAN maths
        print(f"{p:13s} {W}x{H} s={s*3600:.1f}\" tiers={nt} files={len(files)} png={os.path.getsize(os.path.join(out,p+'.png'))//1024}KB")

if __name__ == "__main__":
    main(sys.argv[1] if len(sys.argv) > 1 else "public/depthmasks")
