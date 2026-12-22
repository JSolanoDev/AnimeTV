// Timeline preview frames, made away from the player.
//
// Given a media address and a time, reads the bytes of ONE keyframe near that
// time, decodes that single frame with WebCodecs and returns a small JPEG. It
// has no access to the page's <video>, so it cannot seek, pause or stall it.
// player.js decides when a frame may be made; the size limits live here.
//
// Supported: progressive MP4 (H.264), and HLS in unencrypted fragmented MP4
// (AV1, H.264, HEVC, VP9 where the browser decodes them) or MPEG-TS (H.264,
// plain or standard AES-128).
// Anything else answers { permanent: true } and the card stays timestamp-only.
//
// Classic worker. Uses mp4-remux.js for the progressive MP4 index.
"use strict";
importScripts("./mp4-remux.js" + self.location.search);

const R = self.ZenkaiMp4Remux;
const WIDTH = 240;
const FIRST_READ = 192 * 1024;
const MAX_FRAME_BYTES = 1536 * 1024;
const MAX_INDEX_BYTES = 6 * 1024 * 1024;
const REQUEST_TIMEOUT_MS = 8000;
const DECODE_TIMEOUT_MS = 3000;

const inits = new Map();
const movies = new Map();
const keys = new Map();

class Unsupported extends Error {}

// Several frames may need the same index at once: read it once, share it, and
// forget a failed read so the next frame can try again.
function shared(cache, key, load) {
  if (!cache.has(key)) {
    const pending = load();
    cache.set(key, pending);
    pending.catch((error) => { if (!(error instanceof Unsupported)) cache.delete(key); });
  }
  return cache.get(key);
}

const kind = (b, at) => String.fromCharCode(b[at], b[at + 1], b[at + 2], b[at + 3]);
const view = (b) => new DataView(b.buffer, b.byteOffset, b.byteLength);
const hex = (n) => n.toString(16).padStart(2, "0");

// Bytes [start, start + size) of a resource, never more: a server that ignores
// the Range header is cut off as soon as enough has arrived.
// `enough(bytes)` may end the read early.
async function read(job, url, start, size, enough) {
  const response = await fetch(url, {
    headers: { Range: `bytes=${start}-${start + size - 1}` },
    signal: job.signal, credentials: "same-origin", priority: "low"
  });
  const skip = response.status === 206 ? 0 : start;
  if (!response.ok || !response.body || skip > 0) {
    void response.body?.cancel().catch(() => {});
    throw new Error(`range read refused (${response.status})`);
  }
  const total = Number(/\/(\d+)$/.exec(response.headers.get("content-range") || "")?.[1]) || null;
  const out = new Uint8Array(size);
  const body = response.body.getReader();
  let at = 0;
  let ended = false;
  while (at < size) {
    const { done, value } = await body.read();
    if (done) break;
    job.bytes += value.length;
    const part = value.subarray(0, size - at);
    out.set(part, at);
    at += part.length;
    if (enough?.(out.subarray(0, at))) { ended = true; break; }
  }
  if (ended || at === size) void body.cancel().catch(() => {});
  return { data: out.subarray(0, at), total };
}

// A growing prefix of one resource, so a second read continues the first.
function prefix(job, url, base) {
  let have = new Uint8Array(0);
  return async (size, enough) => {
    if (have.length >= size) return have;
    if (size > MAX_FRAME_BYTES) throw new Error("keyframe too large");
    const { data } = await read(job, url, base + have.length, size - have.length, enough && !have.length ? enough : null);
    const next = new Uint8Array(have.length + data.length);
    next.set(have);
    next.set(data, have.length);
    have = next;
    return have;
  };
}

// ── MP4 sample description -> decoder configuration
function decoderConfig(b, entry) {
  const boxes = R.children(b, entry.body + 78, entry.end);
  const payload = (name) => {
    const found = boxes.find((child) => child.type === name);
    return found ? b.slice(found.body, found.end) : null;
  };
  if (/^avc[13]$/.test(entry.type)) {
    const c = payload("avcC");
    if (c) return { codec: `${entry.type}.${hex(c[1])}${hex(c[2])}${hex(c[3])}`, description: c };
  } else if (entry.type === "av01") {
    const c = payload("av1C");
    if (c) {
      const depth = c[2] & 0x40 ? (c[2] & 0x20 ? 12 : 10) : 8;
      return { codec: `av01.${c[1] >> 5}.${String(c[1] & 31).padStart(2, "0")}${c[2] & 0x80 ? "H" : "M"}.${String(depth).padStart(2, "0")}` };
    }
  } else if (/^(hvc1|hev1)$/.test(entry.type)) {
    const c = payload("hvcC");
    if (c) {
      let compat = 0;
      for (let i = 0; i < 32; i += 1) if ((view(c).getUint32(2) >>> i) & 1) compat |= 1 << (31 - i);
      const profile = `${["", "A", "B", "C"][c[1] >> 6]}${c[1] & 31}`;
      return { codec: `${entry.type}.${profile}.${(compat >>> 0).toString(16).toUpperCase()}.${c[1] & 32 ? "H" : "L"}${c[12]}.${hex(c[6]).toUpperCase()}`, description: c };
    }
  } else if (entry.type === "vp09") {
    const c = payload("vpcC");
    if (c) return { codec: `vp09.${hex(c[4])}.${c[5]}.${String(c[6] >> 4).padStart(2, "0")}` };
  }
  throw new Unsupported(`no preview decoder for ${entry.type}`);
}

const child = (b, parent, name, offset = 0) => R.children(b, parent.body + offset, parent.end).find((c) => c.type === name);

function parseInit(b) {
  const moov = R.children(b, 0, b.length).find((c) => c.type === "moov");
  if (!moov) throw new Unsupported("no moov in the init segment");
  const v = view(b);
  for (const trak of R.children(b, moov.body, moov.end).filter((c) => c.type === "trak")) {
    const mdia = child(b, trak, "mdia");
    const hdlr = mdia && child(b, mdia, "hdlr");
    if (!hdlr || kind(b, hdlr.body + 8) !== "vide") continue;
    const tkhd = child(b, trak, "tkhd");
    const id = v.getUint32(tkhd.body + (b[tkhd.body] ? 20 : 12));
    const stsd = child(b, child(b, child(b, mdia, "minf"), "stbl"), "stsd");
    const entry = R.children(b, stsd.body + 8, stsd.end)[0];
    const mvex = child(b, moov, "mvex");
    const trex = mvex && R.children(b, mvex.body, mvex.end).find((c) => c.type === "trex" && v.getUint32(c.body + 4) === id);
    return { id, config: decoderConfig(b, entry), defaultSize: trex ? v.getUint32(trex.body + 16) : 0 };
  }
  throw new Unsupported("no video track");
}

// Where the first video sample of a fragment lives: { at, size }, or the number
// of bytes needed before that can be answered.
function firstSample(b, track) {
  const v = view(b);
  for (let at = 0; at + 8 <= b.length;) {
    const size = v.getUint32(at);
    if (size < 8) throw new Unsupported("unexpected box size");
    if (kind(b, at + 4) !== "moof") { at += size; if (at > MAX_FRAME_BYTES) break; continue; }
    if (at + size > b.length) return { need: at + size };
    const moof = { body: at + 8, end: at + size };
    for (const traf of R.children(b, moof.body, moof.end).filter((c) => c.type === "traf")) {
      const tfhd = child(b, traf, "tfhd");
      if (v.getUint32(tfhd.body + 4) !== track.id) continue;
      const flags = v.getUint32(tfhd.body) & 0xffffff;
      let p = tfhd.body + 8, base = at, sampleSize = track.defaultSize;
      if (flags & 0x1) { base = null; p += 8; }           // absolute offsets: not used by HLS
      if (flags & 0x2) p += 4;
      if (flags & 0x8) p += 4;
      if (flags & 0x10) sampleSize = v.getUint32(p);
      const trun = child(b, traf, "trun");
      if (base === null || !trun) throw new Unsupported("fragment layout");
      const tf = v.getUint32(trun.body) & 0xffffff;
      let q = trun.body + 8, data = 8 + size;
      if (tf & 0x1) { data = v.getInt32(q); q += 4; }
      if (tf & 0x4) q += 4;
      if (tf & 0x100) q += 4;
      if (tf & 0x200) sampleSize = v.getUint32(q);
      if (!sampleSize) throw new Unsupported("sample size");
      return { at: base + data, size: sampleSize };
    }
    throw new Unsupported("no video fragment");
  }
  return { need: b.length + FIRST_READ };
}

async function hlsFmp4Frame(job, spec) {
  const track = await shared(inits, `${spec.initUrl}#${spec.initStart || 0}`, async () =>
    parseInit((await read(job, spec.initUrl, spec.initStart || 0, spec.initSize || 64 * 1024)).data));
  const grow = prefix(job, spec.url, spec.start || 0);
  // Decode as soon as the keyframe itself has arrived.
  let bytes = await grow(FIRST_READ, (part) => {
    const sample = firstSample(part, track);
    return !sample.need && sample.at + sample.size <= part.length;
  });
  for (let hops = 0; hops < 4; hops += 1) {
    const sample = firstSample(bytes, track);
    const need = sample.need || sample.at + sample.size;
    if (!sample.need && need <= bytes.length) return { config: track.config, data: bytes.slice(sample.at, need) };
    const before = bytes.length;
    bytes = await grow(need);
    if (bytes.length === before) break;
  }
  throw new Error("keyframe not reached");
}

// ── Standard HLS AES-128: the whole segment is encrypted with a key the playlist
// hands to every player, and this one already used it to play. DRM schemes are
// not handled and never reach this worker.
async function decryptPrefix(job, spec, bytes) {
  const whole = bytes.length - (bytes.length % 16);
  if (!whole) return new Uint8Array(0);
  const key = await shared(keys, spec.keyUrl, async () => {
    const data = spec.keyData || (await read(job, spec.keyUrl, 0, 16)).data;
    if (data.length !== 16) throw new Error("segment key unavailable");
    return crypto.subtle.importKey("raw", data, "AES-CBC", false, ["encrypt", "decrypt"]);
  });
  // WebCrypto insists on padding at the end. One extra block that decrypts to
  // exactly that lets it decrypt a prefix.
  const tail = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-CBC", iv: bytes.slice(whole - 16, whole) }, key, new Uint8Array(0)));
  const padded = new Uint8Array(whole + 16);
  padded.set(bytes.subarray(0, whole));
  padded.set(tail, whole);
  return new Uint8Array(await crypto.subtle.decrypt({ name: "AES-CBC", iv: spec.iv }, key, padded));
}

// ── MPEG-TS: collect the first H.264 picture that is an IDR, from its parameter
// sets to the start of the next picture. Packet groups (PES) are not picture
// boundaries: some encoders put a picture's last bytes in the following group.
function tsKeyframe(b) {
  let pid = -1, started = false;
  const stream = new Uint8Array(b.length);
  let size = 0, scanned = 0, begin = -1, sps = null, idr = false;
  const scan = () => {
    for (; scanned + 6 < size; scanned += 1) {
      const i = scanned;
      if (stream[i] || stream[i + 1] || stream[i + 2] !== 1) continue;
      const nal = stream[i + 3] & 31;
      if (idr && (nal === 9 || nal === 7 || nal === 1)) {
        return { config: { codec: `avc1.${hex(sps[0])}${hex(sps[1])}${hex(sps[2])}` }, data: stream.slice(begin, i) };
      }
      if (nal === 7) { begin = i; sps = stream.slice(i + 4, i + 7); }
      if (nal === 5 && sps) idr = true;
    }
    return null;
  };
  for (let at = 0; at + 188 <= b.length; at += 188) {
    if (b[at] !== 0x47) throw new Unsupported("not a transport stream");
    if (b[at + 3] & 0xc0) throw new Unsupported("scrambled transport stream");
    const start = Boolean(b[at + 1] & 0x40);
    const id = ((b[at + 1] & 31) << 8) | b[at + 2];
    let p = at + 4;
    if (b[at + 3] & 0x20) p += 1 + b[p];
    if (!(b[at + 3] & 0x10) || p >= at + 188) continue;
    // The programme map is recognised by its own table id, not through the table
    // that points to it: one host garbles the first 16 bytes of its segments,
    // which players shrug off.
    if (pid < 0 && start && !b[p] && b[p + 1] === 2 && (b[p + 2] & 0xf0) === 0xb0) {
      p += 1 + b[p];
      const end = p + 3 + (((b[p + 1] & 15) << 8) | b[p + 2]) - 4;
      for (let q = p + 12 + (((b[p + 10] & 15) << 8) | b[p + 11]); q + 5 <= end; q += 5 + (((b[q + 3] & 15) << 8) | b[q + 4])) {
        if (b[q] === 0x1b) { pid = ((b[q + 1] & 31) << 8) | b[q + 2]; break; }
      }
      if (pid < 0) throw new Unsupported("no H.264 in the transport stream");
    } else if (id === pid) {
      if (start) {
        started = true;
        p += 9 + b[p + 8];
      }
      if (started && p < at + 188) {
        stream.set(b.subarray(p, at + 188), size);
        size += at + 188 - p;
        const frame = scan();
        if (frame) return frame;
      }
    }
  }
  return null;
}

async function hlsTsFrame(job, spec) {
  // The start of a segment playback has already downloaded.
  if (spec.piece) {
    const frame = tsKeyframe(spec.keyUrl ? await decryptPrefix(job, spec, spec.piece) : spec.piece);
    if (frame) return frame;
    throw new Error("keyframe not in the downloaded piece");
  }
  const grow = prefix(job, spec.url, spec.start || 0);
  for (let size = FIRST_READ; size <= MAX_FRAME_BYTES; size *= 2) {
    const bytes = await grow(size, spec.keyUrl ? null : (part) => part.length > 48 * 1024 && Boolean(tsKeyframe(part)));
    const frame = tsKeyframe(spec.keyUrl ? await decryptPrefix(job, spec, bytes) : bytes);
    if (frame) return frame;
    if (bytes.length < size) break;
  }
  throw new Error("keyframe not reached");
}

// ── Progressive MP4: read the index once, then one sample per preview.
async function loadMovie(job, url) {
  const first = await read(job, url, 0, 64 * 1024);
  const total = first.total;
  if (!total) throw new Unsupported("no byte ranges");
  let where = R.locateMoov(first.data, total);
  for (let hops = 0; where && where.next !== undefined; hops += 1) {
    if (hops > 8 || where.next >= total) throw new Unsupported("no index");
    const at = where.next;
    where = R.locateMoov((await read(job, url, at, Math.min(4096, total - at))).data, total, at);
  }
  if (!where || where.end - where.at > MAX_INDEX_BYTES) throw new Unsupported("index missing or too large");
  const moov = new Uint8Array(where.end - where.at);
  const known = first.data.subarray(Math.min(where.at, first.data.length), Math.min(where.end, first.data.length));
  moov.set(known);
  if (known.length < moov.length) {
    const rest = await read(job, url, where.at + known.length, moov.length - known.length);
    if (rest.data.length !== moov.length - known.length) throw new Error("index cut short");
    moov.set(rest.data, known.length);
  }
  let movie;
  try { movie = R.parseMoov(moov); } catch (error) { throw new Unsupported(error.message); }
  const entry = R.children(moov, movie.video.stsd.body + 8, movie.video.stsd.end)[0];
  return { video: movie.video, config: decoderConfig(moov, entry) };
}

async function mp4Frame(job, spec) {
  const movie = await shared(movies, spec.url, () => loadMovie(job, spec.url));
  const { video, config } = movie;
  let best = -1;
  for (let i = 0; i < video.count; i += 1) {
    if (!video.sync[i]) continue;
    if (best >= 0 && (video.dts[i] + video.cts[i]) / video.scale + video.shift > spec.time + 0.05) break;
    best = i;
  }
  if (best < 0 || video.size[best] > MAX_FRAME_BYTES) throw new Unsupported("no usable keyframe");
  const { data } = await read(job, spec.url, video.offset[best], video.size[best]);
  if (data.length !== video.size[best]) throw new Error("keyframe cut short");
  return { config, data };
}

// ── One frame, one short-lived decoder. Software first: a TV or phone may have
// a single hardware decoder, and it belongs to the episode that is playing.
async function pickConfig(config, softwareOnly) {
  for (const hardwareAcceleration of softwareOnly ? ["prefer-software"] : ["prefer-software", "no-preference"]) {
    const candidate = { ...config, hardwareAcceleration, optimizeForLatency: true };
    const { supported } = await VideoDecoder.isConfigSupported(candidate).catch(() => ({ supported: false }));
    if (supported) return candidate;
  }
  throw new Unsupported(`cannot decode ${config.codec} here`);
}

async function decode(frame, softwareOnly) {
  const config = await pickConfig(frame.config, softwareOnly);
  let timer;
  let decoder;
  try {
    const picture = await new Promise((resolve, reject) => {
      timer = setTimeout(() => reject(new Error("decode timed out")), DECODE_TIMEOUT_MS);
      let first = null;
      decoder = new VideoDecoder({
        output(output) { if (first) output.close(); else { first = output; resolve(output); } },
        error: reject
      });
      decoder.configure(config);
      decoder.decode(new EncodedVideoChunk({ type: "key", timestamp: 0, data: frame.data }));
      decoder.flush().then(() => { if (!first) reject(new Error("no picture")); }, reject);
    });
    const height = Math.max(1, Math.round(WIDTH * picture.displayHeight / picture.displayWidth));
    const canvas = new OffscreenCanvas(WIDTH, height);
    canvas.getContext("2d", { alpha: false }).drawImage(picture, 0, 0, WIDTH, height);
    picture.close();
    return await canvas.convertToBlob({ type: "image/jpeg", quality: 0.72 });
  } finally {
    clearTimeout(timer);
    try { if (decoder && decoder.state !== "closed") decoder.close(); } catch { /* already closed */ }
  }
}

const running = new Map();

self.onmessage = async ({ data: message }) => {
  // Playback needs the connection: drop everything at once.
  if (message.cancel) { for (const controller of running.values()) controller.abort(); return; }
  const controller = new AbortController();
  running.set(message.id, controller);
  const job = { signal: controller.signal, bytes: 0 };
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  try {
    if (typeof VideoDecoder !== "function" || typeof OffscreenCanvas !== "function") throw new Unsupported("WebCodecs is not available");
    const { spec } = message;
    const frame = spec.kind === "mp4" ? await mp4Frame(job, spec)
      : spec.initUrl ? await hlsFmp4Frame(job, spec) : await hlsTsFrame(job, spec);
    const blob = await decode(frame, message.softwareOnly);
    self.postMessage({ id: message.id, blob, bytes: job.bytes });
  } catch (error) {
    controller.abort();
    self.postMessage({ id: message.id, error: String(error?.message || error).slice(0, 160), permanent: error instanceof Unsupported, bytes: job.bytes });
  } finally {
    clearTimeout(timer);
    running.delete(message.id);
  }
};
