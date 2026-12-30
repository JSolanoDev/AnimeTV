// Progressive MP4 -> fragmented MP4 remux for Media Source Extensions.
//
// Why this exists: when Chrome loads a progressive MP4 with a non-zero start
// position, it starts its pipeline at time 0. The demuxer has already read the
// first sample, and Chrome can present that frame before its own pending seek
// lands. No page-level ordering prevents it (docs/v1059-decoded-frame-study.md).
// Appending only target-aligned fragments through MSE means no sample before
// the target GOP is ever available to present.
//
// Classic script, no dependencies. Exposes window.ZenkaiMp4Remux. Pure
// functions only: network and MediaSource handling live in mse-session.js.
(function (root) {
  "use strict";

  const MAX_MOOV_BYTES = 32 * 1024 * 1024;
  const MAX_SAMPLES = 4000000;
  const PIECE_SECONDS = 2;

  class RemuxError extends Error {
    constructor(message) { super(message); this.name = "RemuxError"; }
  }
  const fail = message => { throw new RemuxError(message); };

  const type = (b, at) => String.fromCharCode(b[at], b[at + 1], b[at + 2], b[at + 3]);
  const view = b => new DataView(b.buffer, b.byteOffset, b.byteLength);

  // Children of the box payload [from, to). Rejects truncated or overlapping boxes.
  function children(b, from, to) {
    const v = view(b), list = [];
    for (let at = from; at < to;) {
      if (at + 8 > to) fail("truncated box header");
      let size = v.getUint32(at), header = 8;
      if (size === 1) {
        if (at + 16 > to) fail("truncated large box");
        const big = v.getBigUint64(at + 8);
        if (big > BigInt(Number.MAX_SAFE_INTEGER)) fail("box too large");
        size = Number(big); header = 16;
      } else if (size === 0) size = to - at;
      if (size < header || at + size > to) fail("invalid box size");
      list.push({ type: type(b, at + 4), at, end: at + size, body: at + header });
      at += size;
    }
    return list;
  }
  const find = (b, box, kind, offset = 0) => children(b, box.body + offset, box.end).find(c => c.type === kind);
  const need = (box, what) => box || fail("missing " + what);

  // Walk top-level boxes using only their headers. `head` holds bytes from 0.
  // Returns {at, end} for moov, or {next} when another header must be read at
  // that offset (moov after mdat), or null when the layout is unsupported.
  function locateMoov(head, total, base = 0) {
    const v = view(head);
    for (let at = 0; at + 8 <= head.length;) {
      let size = v.getUint32(at), header = 8;
      const kind = type(head, at + 4);
      if (size === 1) {
        if (at + 16 > head.length) return { next: base + at, partial: true };
        size = Number(v.getBigUint64(at + 8)); header = 16;
      } else if (size === 0) size = total - (base + at);
      if (size < header || base + at + size > total || !/^[\x20-\x7e]{4}$/.test(kind)) return null;
      if (kind === "moov") return { at: base + at, end: base + at + size };
      if (kind === "moof") return null; // already fragmented: native handles it
      if (at + size > head.length) return { next: base + at + size };
      at += size;
    }
    return { next: base + head.length, partial: true };
  }

  function fullBox(b, box) {
    return { version: b[box.body], flags: (b[box.body + 1] << 16) | (b[box.body + 2] << 8) | b[box.body + 3], at: box.body + 4 };
  }

  function parseTables(b, stbl, track) {
    const v = view(b);
    const stsz = need(find(b, stbl, "stsz"), "stsz");
    let p = fullBox(b, stsz).at;
    const fixed = v.getUint32(p), count = v.getUint32(p + 4);
    if (!count || count > MAX_SAMPLES) fail("sample count");
    const size = new Uint32Array(count);
    if (fixed) size.fill(fixed);
    else {
      if (p + 8 + count * 4 > stsz.end) fail("stsz truncated");
      for (let i = 0; i < count; i++) size[i] = v.getUint32(p + 8 + i * 4);
    }
    // Decode times
    const stts = need(find(b, stbl, "stts"), "stts");
    p = fullBox(b, stts).at;
    const dts = new Float64Array(count), dur = new Uint32Array(count);
    let n = 0, t = 0;
    for (let e = 0, entries = v.getUint32(p); e < entries; e++) {
      const c = v.getUint32(p + 4 + e * 8), d = v.getUint32(p + 8 + e * 8);
      for (let k = 0; k < c && n < count; k++, n++) { dts[n] = t; dur[n] = d; t += d; }
    }
    if (n !== count) fail("stts count");
    // Composition offsets (signed in practice even with version 0)
    const cts = new Int32Array(count);
    const ctts = find(b, stbl, "ctts");
    if (ctts) {
      p = fullBox(b, ctts).at; n = 0;
      for (let e = 0, entries = v.getUint32(p); e < entries; e++) {
        const c = v.getUint32(p + 4 + e * 8), o = v.getInt32(p + 8 + e * 8);
        for (let k = 0; k < c && n < count; k++) cts[n++] = o;
      }
      if (n !== count) fail("ctts count");
    }
    // Sync samples
    const sync = new Uint8Array(count);
    const stss = find(b, stbl, "stss");
    if (stss) {
      p = fullBox(b, stss).at;
      for (let e = 0, entries = v.getUint32(p); e < entries; e++) {
        const s = v.getUint32(p + 4 + e * 4);
        if (s < 1 || s > count) fail("stss index");
        sync[s - 1] = 1;
      }
    } else sync.fill(1);
    // Chunk offsets and sample-to-chunk
    const stco = find(b, stbl, "stco"), co64 = find(b, stbl, "co64");
    const chunkBox = need(stco || co64, "chunk offsets");
    p = fullBox(b, chunkBox).at;
    const chunks = v.getUint32(p), chunk = new Float64Array(chunks);
    for (let i = 0; i < chunks; i++) {
      chunk[i] = co64 ? Number(v.getBigUint64(p + 4 + i * 8)) : v.getUint32(p + 4 + i * 4);
    }
    const stsc = need(find(b, stbl, "stsc"), "stsc");
    p = fullBox(b, stsc).at;
    const runs = v.getUint32(p);
    const offset = new Float64Array(count);
    n = 0;
    for (let r = 0; r < runs; r++) {
      const first = v.getUint32(p + 4 + r * 12) - 1;
      const per = v.getUint32(p + 8 + r * 12);
      const last = r + 1 < runs ? v.getUint32(p + 4 + (r + 1) * 12) - 1 : chunks;
      if (first < 0 || last > chunks || first >= last || !per) fail("stsc run");
      for (let c = first; c < last && n < count; c++) {
        let at = chunk[c];
        for (let k = 0; k < per && n < count; k++, n++) { offset[n] = at; at += size[n]; }
      }
    }
    if (n !== count) fail("stsc count");
    if (!sync[0]) fail("first sample is not a sync sample");
    Object.assign(track, { count, size, dts, dur, cts, sync, offset });
  }

  function avcCodec(b, entry) {
    const avcC = children(b, entry.body + 78, entry.end).find(c => c.type === "avcC");
    if (!avcC) fail("missing avcC");
    const hex = i => b[avcC.body + i].toString(16).padStart(2, "0");
    return type(b, entry.at + 4) + "." + hex(1) + hex(2) + hex(3);
  }

  // ES descriptor -> "mp4a.40.<audio object type>"
  function aacCodec(b, entry) {
    let esds = children(b, entry.body + 28, entry.end).find(c => c.type === "esds");
    if (!esds) {
      const wave = children(b, entry.body + 28, entry.end).find(c => c.type === "wave");
      esds = wave && children(b, wave.body, wave.end).find(c => c.type === "esds");
    }
    if (!esds) fail("missing esds");
    let p = esds.body + 4;
    const end = esds.end;
    const desc = () => {
      const tag = b[p++];
      let len = 0;
      for (let i = 0; i < 4; i++) { const x = b[p++]; len = (len << 7) | (x & 0x7f); if (!(x & 0x80)) break; }
      return { tag, len, start: p };
    };
    let d = desc();
    if (d.tag !== 3) fail("esds tag");
    const flags = b[p + 2]; p += 3;
    if (flags & 0x80) p += 2;
    if (flags & 0x40) p += 1 + b[p];
    if (flags & 0x20) p += 2;
    d = desc();
    if (d.tag !== 4) fail("decoder config tag");
    const oti = b[p];
    if (oti !== 0x40) fail("unsupported audio object type indication " + oti);
    p += 13;
    if (p >= end) return "mp4a.40.2";
    d = desc();
    if (d.tag !== 5 || p >= end) return "mp4a.40.2";
    let aot = b[p] >> 3;
    if (aot === 31) aot = 32 + (((b[p] & 7) << 3) | (b[p + 1] >> 5));
    return "mp4a.40." + aot;
  }

  // Parse a complete moov box. Keeps the first enabled video track and the
  // first enabled audio track; others are dropped (the native element plays
  // only the default audio track too).
  function parseMoov(b) {
    const moov = children(b, 0, b.length)[0];
    if (!moov || moov.type !== "moov") fail("not a moov box");
    const v = view(b);
    const mvhd = need(find(b, moov, "mvhd"), "mvhd");
    const mh = fullBox(b, mvhd);
    const movieScale = v.getUint32(mh.at + (mh.version ? 16 : 8));
    const movieDuration = mh.version ? Number(v.getBigUint64(mh.at + 20)) : v.getUint32(mh.at + 12);
    if (!movieScale) fail("movie timescale");
    if (find(b, moov, "mvex")) fail("fragmented source");
    const tracks = [];
    for (const trak of children(b, moov.body, moov.end).filter(c => c.type === "trak")) {
      const tkhd = need(find(b, trak, "tkhd"), "tkhd");
      const th = fullBox(b, tkhd);
      const id = v.getUint32(th.at + (th.version ? 16 : 8));
      const mdia = need(find(b, trak, "mdia"), "mdia");
      const hdlr = need(find(b, mdia, "hdlr"), "hdlr");
      const handler = type(b, hdlr.body + 8);
      if (handler !== "vide" && handler !== "soun") continue;
      // First enabled track of each kind; a disabled one only when nothing else exists.
      const prior = tracks.findIndex(t => t.kind === handler);
      if (prior >= 0 && (tracks[prior].enabled || !(th.flags & 1))) continue;
      const mdhd = need(find(b, mdia, "mdhd"), "mdhd");
      const md = fullBox(b, mdhd);
      const scale = v.getUint32(md.at + (md.version ? 16 : 8));
      if (!scale) fail("track timescale");
      const minf = need(find(b, mdia, "minf"), "minf");
      const stbl = need(find(b, minf, "stbl"), "stbl");
      const stsd = need(find(b, stbl, "stsd"), "stsd");
      const entries = children(b, fullBox(b, stsd).at + 4, stsd.end);
      if (entries.length !== 1) fail("expected one sample description");
      const entry = entries[0];
      let codec;
      if (handler === "vide") {
        if (!/^avc[13]$/.test(entry.type)) fail("unsupported video codec " + entry.type);
        codec = avcCodec(b, entry);
      } else {
        if (entry.type !== "mp4a") fail("unsupported audio codec " + entry.type);
        codec = aacCodec(b, entry);
      }
      // Presentation offset from the edit list: empty edits shift right,
      // media_time shifts left. Only the common single-media-edit shape.
      let shift = 0;
      const edts = find(b, trak, "edts");
      if (edts) {
        const elst = need(find(b, edts, "elst"), "elst");
        const el = fullBox(b, elst);
        const entriesCount = v.getUint32(el.at);
        let media = 0, p = el.at + 4;
        for (let e = 0; e < entriesCount; e++) {
          const segDur = el.version ? Number(v.getBigUint64(p)) : v.getUint32(p);
          const mediaTime = el.version ? Number(v.getBigInt64(p + 8)) : v.getInt32(p + 4);
          p += el.version ? 20 : 12;
          if (mediaTime === -1) { shift += segDur / movieScale; continue; }
          if (media++) fail("multiple media edits");
          shift -= mediaTime / scale;
        }
      }
      const track = { id, enabled: Boolean(th.flags & 1), kind: handler, scale, codec, shift, trak, mdia, minf, stbl, stsd };
      parseTables(b, stbl, track);
      if (prior >= 0) tracks[prior] = track; else tracks.push(track);
    }
    const video = tracks.find(t => t.kind === "vide");
    if (!video) fail("no video track");
    const audio = tracks.find(t => t.kind === "soun") || null;
    return { bytes: b, moov, mvhd, movieScale, duration: movieDuration / movieScale, video, audio,
      tracks: audio ? [video, audio] : [video],
      mime: 'video/mp4; codecs="' + [video.codec, audio?.codec].filter(Boolean).join(",") + '"' };
  }

  // Box writer
  function box(kind, ...parts) {
    const flat = parts.flat(Infinity).filter(Boolean);
    const length = 8 + flat.reduce((n, p) => n + p.length, 0);
    const out = new Uint8Array(length);
    view(out).setUint32(0, length);
    for (let i = 0; i < 4; i++) out[4 + i] = kind.charCodeAt(i);
    let at = 8;
    for (const p of flat) { out.set(p, at); at += p.length; }
    return out;
  }
  const u32 = (...values) => { const o = new Uint8Array(values.length * 4); values.forEach((x, i) => view(o).setUint32(i * 4, x >>> 0)); return o; };
  const slice = (b, x) => b.subarray(x.at, x.end);
  const full = (version, flags) => u32(((version & 255) << 24) | (flags & 0xffffff));

  function buildInit(movie) {
    const b = movie.bytes;
    const traks = movie.tracks.map(t => {
      const keep = (parent, kinds) => children(b, parent.body, parent.end).filter(c => kinds.includes(c.type)).map(c => slice(b, c));
      const stbl = box("stbl", slice(b, t.stsd),
        box("stts", full(0, 0), u32(0)), box("stsc", full(0, 0), u32(0)),
        box("stsz", full(0, 0), u32(0, 0)), box("stco", full(0, 0), u32(0)));
      const minf = box("minf", keep(t.minf, ["vmhd", "smhd", "dinf"]), stbl);
      const mdia = box("mdia", keep(t.mdia, ["mdhd", "hdlr"]), minf);
      return box("trak", keep(t.trak, ["tkhd", "edts"]), mdia);
    });
    const mvex = box("mvex", movie.tracks.map(t => box("trex", full(0, 0), u32(t.id, 1, 0, 0, 0))));
    const ftyp = box("ftyp", new TextEncoder().encode("iso6"), u32(0), new TextEncoder().encode("iso6isommp41"));
    return concat([ftyp, box("moov", slice(b, movie.mvhd), traks, mvex)]);
  }

  function concat(list) {
    const out = new Uint8Array(list.reduce((n, p) => n + p.length, 0));
    let at = 0;
    for (const p of list) { out.set(p, at); at += p.length; }
    return out;
  }

  // Split the timeline into pieces: a new piece at every video sync sample and
  // at most every PIECE_SECONDS of decode time inside long GOPs. Audio samples
  // are assigned by aligned decode time so each piece is self-consistent.
  function plan(movie, shortOpening = false) {
    const { video, audio } = movie;
    const vt = i => video.dts[i] / video.scale + video.shift;
    const pieces = [];
    let start = 0;
    for (let i = 1; i <= video.count; i++) {
      // Short fragments let MEGA playback consume the opening bitrate
      // burst one second at a time. Keep all sync boundaries for seeks.
      const limit = shortOpening && vt(start) < 10 ? 1 : PIECE_SECONDS;
      if (i === video.count || video.sync[i] || vt(i) - vt(start) >= limit) {
        pieces.push({ v: [start, i], sync: video.sync[start] === 1, time: vt(start) });
        start = i;
      }
    }
    // Presentation start of the GOP's earliest frame for seek lookup.
    for (const p of pieces) {
      let min = Infinity;
      for (let i = p.v[0]; i < p.v[1]; i++) min = Math.min(min, (video.dts[i] + video.cts[i]) / video.scale + video.shift);
      p.pts = min;
    }
    if (audio) {
      let a = 0;
      const at = i => audio.dts[i] / audio.scale + audio.shift;
      pieces.forEach((p, k) => {
        const until = k + 1 < pieces.length ? pieces[k + 1].time : Infinity;
        const from = a;
        while (a < audio.count && at(a) < until) a++;
        p.a = [from, a];
      });
    }
    return pieces;
  }

  // Index of the sync piece to start from so that `target` is decodable.
  function pieceFor(pieces, target) {
    let best = 0;
    for (let k = 0; k < pieces.length; k++) {
      if (!pieces[k].sync) continue;
      if (pieces[k].pts <= target + 0.001) best = k; else break;
    }
    return best;
  }

  // Byte intervals needed for pieces [from, to), merged when gaps are small.
  function spans(movie, pieces, from, to, gap = 256 * 1024) {
    const list = [];
    for (let k = from; k < to; k++) {
      const p = pieces[k];
      const add = (t, [s, e]) => { for (let i = s; i < e; i++) list.push([t.offset[i], t.offset[i] + t.size[i]]); };
      add(movie.video, p.v);
      if (movie.audio && p.a) add(movie.audio, p.a);
    }
    list.sort((x, y) => x[0] - y[0]);
    const merged = [];
    for (const [s, e] of list) {
      const last = merged[merged.length - 1];
      if (last && s <= last[1] + gap) last[1] = Math.max(last[1], e);
      else merged.push([s, e]);
    }
    return merged;
  }

  // moof+mdat for one piece. `read(offset, size)` returns the sample bytes.
  function buildFragment(movie, piece, sequence, read) {
    const parts = [];
    const trafs = [];
    const trackRanges = [[movie.video, piece.v]];
    if (movie.audio && piece.a && piece.a[1] > piece.a[0]) trackRanges.push([movie.audio, piece.a]);
    const dataSizes = trackRanges.map(([t, [s, e]]) => { let n = 0; for (let i = s; i < e; i++) n += t.size[i]; return n; });
    // Fixed-size trun entries make the moof size computable before offsets.
    const trunSize = ([t, [s, e]]) => 8 + 4 + 4 + 4 + (e - s) * (t.kind === "vide" ? 16 : 12);
    const trafSize = r => 8 + 16 + 20 + trunSize(r);
    const moofSize = 8 + 16 + trackRanges.reduce((n, r) => n + trafSize(r), 0);
    let dataOffset = moofSize + 8;
    trackRanges.forEach(([t, [s, e]], k) => {
      const video = t.kind === "vide";
      const flags = 0x1 | 0x100 | 0x200 | 0x400 | (video ? 0x800 : 0);
      const rows = new Uint8Array((e - s) * (video ? 16 : 12));
      const rv = view(rows);
      for (let i = s, at = 0; i < e; i++) {
        rv.setUint32(at, t.dur[i]); rv.setUint32(at + 4, t.size[i]);
        rv.setUint32(at + 8, t.sync[i] ? 0x02000000 : 0x01010000);
        if (video) rv.setInt32(at + 12, t.cts[i]);
        at += video ? 16 : 12;
      }
      const base = new Uint8Array(8);
      view(base).setBigUint64(0, BigInt(t.dts[s]));
      trafs.push(box("traf",
        box("tfhd", full(0, 0x020000), u32(t.id)),
        box("tfdt", full(1, 0), base),
        box("trun", full(video ? 1 : 0, flags), u32(e - s, dataOffset), rows)));
      dataOffset += dataSizes[k];
      for (let i = s; i < e; i++) parts.push(read(t.offset[i], t.size[i]));
    });
    const moof = box("moof", box("mfhd", full(0, 0), u32(sequence)), trafs);
    if (moof.length !== moofSize) fail("moof size mismatch");
    return concat([moof, box("mdat", parts)]);
  }

  root.ZenkaiMp4Remux = { RemuxError, locateMoov, parseMoov, buildInit, plan, pieceFor, spans, buildFragment, children };
})(typeof window !== "undefined" ? window : globalThis);
