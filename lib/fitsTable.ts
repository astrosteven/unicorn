// Minimal client-side FITS binary-table writer (astropy/topcat-readable): empty primary HDU + one
// BINTABLE. Column types: "D" float64, "E" float32, "J" int32 (blank → -99), "A" fixed-width ASCII.
// Blank floats are written as NaN. Same card layout as Search's download writer.
export type FitsCol = { name: string; type: "D" | "E" | "J" | "A"; width?: number; values: unknown[] };

function card(s: string): string { return s.length > 80 ? s.slice(0, 80) : s.padEnd(80); }
function kv(key: string, val: string | number, comment?: string): string {
  const v = typeof val === "string" ? `'${val.replace(/'/g, "''").padEnd(8)}'`.padEnd(20) : String(val).padStart(20);
  return card(key.padEnd(8) + "= " + v + (comment ? " / " + comment : ""));
}
function block(cards: string[]): Uint8Array {
  let s = cards.join("");
  s += " ".repeat((2880 - (s.length % 2880)) % 2880);
  const b = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) b[i] = s.charCodeAt(i) & 0x7f;
  return b;
}

export function buildFitsTable(cols: FitsCol[], nrows: number, comments: string[] = []): Uint8Array {
  const spec = cols.map(c => {
    const w = c.type === "A" ? Math.max(1, c.width ?? 16) : c.type === "D" ? 8 : 4;
    return { ...c, w, form: c.type === "A" ? `${w}A` : `1${c.type}` };
  });
  const rowBytes = spec.reduce((a, c) => a + c.w, 0);
  const data = new Uint8Array(nrows * rowBytes + ((2880 - ((nrows * rowBytes) % 2880)) % 2880));
  const dv = new DataView(data.buffer);
  for (let r = 0; r < nrows; r++) {
    let off = r * rowBytes;
    for (const c of spec) {
      const raw = c.values[r];
      if (c.type === "A") {
        const str = String(raw ?? "").slice(0, c.w).padEnd(c.w);
        for (let j = 0; j < c.w; j++) data[off + j] = str.charCodeAt(j) & 0x7f;
      } else {
        const num = raw == null || raw === "" ? NaN : Number(raw);
        if (c.type === "J") dv.setInt32(off, Number.isFinite(num) ? Math.round(num) : -99, false);
        else if (c.type === "D") dv.setFloat64(off, num, false);
        else dv.setFloat32(off, num, false);
      }
      off += c.w;
    }
  }
  const primary = [card("SIMPLE  = " + "T".padStart(20) + " / conforms to FITS standard"), kv("BITPIX", 8), kv("NAXIS", 0),
    card("EXTEND  = " + "T".padStart(20)), card("END")];
  const table = [
    kv("XTENSION", "BINTABLE"), kv("BITPIX", 8), kv("NAXIS", 2),
    kv("NAXIS1", rowBytes, "bytes per row"), kv("NAXIS2", nrows, "number of rows"),
    kv("PCOUNT", 0), kv("GCOUNT", 1), kv("TFIELDS", spec.length),
    ...spec.flatMap((c, i) => [kv(`TTYPE${i + 1}`, c.name), kv(`TFORM${i + 1}`, c.form)]),
    ...comments.map(t => card("COMMENT  " + t)),
    card("END"),
  ];
  const parts = [block(primary), block(table), data];
  const out = new Uint8Array(parts.reduce((a, p) => a + p.length, 0));
  let o = 0; for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
}
