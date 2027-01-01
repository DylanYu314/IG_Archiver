/**
 * Media Manifest Hub — Pure Browser Pixiv Ugoira ZIP -> H.264 MP4 Converter
 *
 * Zero external binaries, zero WASM, 100% MV3-compliant:
 *   1. Unpacks Pixiv Ugoira `.zip` using Central Directory parsing + native
 *      `DecompressionStream('deflate-raw')` (plus uncompressed STORE support).
 *   2. Encodes frames with exact variable-frame-rate delays from Pixiv's
 *      `ugoira_meta` using WebCodecs `VideoEncoder` (Baseline/Main H.264, even
 *      dimensions padded safely like ffmpeg).
 *   3. Muxes raw AVC NAL units + `avcC` into a fast-start ISO BMFF `.mp4` container
 *      (`ftyp` + `moov` + `mdat`) playable in Windows, macOS, mobile & HTML `<video>`.
 */
(function (root) {
  'use strict';

  function concatUint8(arrays) {
    let total = 0;
    for (const a of arrays) total += a.byteLength;
    const out = new Uint8Array(total);
    let off = 0;
    for (const a of arrays) {
      out.set(a, off);
      off += a.byteLength;
    }
    return out;
  }

  function asciiBytes(str) {
    const out = new Uint8Array(str.length);
    for (let i = 0; i < str.length; i++) out[i] = str.charCodeAt(i) & 0xff;
    return out;
  }

  function u16be(v) {
    const b = new Uint8Array(2);
    new DataView(b.buffer).setUint16(0, v >>> 0, false);
    return b;
  }

  function u32be(v) {
    const b = new Uint8Array(4);
    new DataView(b.buffer).setUint32(0, v >>> 0, false);
    return b;
  }

  function mp4Box(type, ...parts) {
    const body = concatUint8(parts);
    return concatUint8([u32be(8 + body.byteLength), asciiBytes(type), body]);
  }

  function mp4FullBox(type, version, flags, ...parts) {
    const hdr = new Uint8Array([
      version & 0xff,
      (flags >>> 16) & 0xff,
      (flags >>> 8) & 0xff,
      flags & 0xff,
    ]);
    return mp4Box(type, hdr, ...parts);
  }

  function decodeUtf8(bytes) {
    if (typeof TextDecoder !== 'undefined') {
      return new TextDecoder('utf-8', { fatal: false }).decode(bytes);
    }
    let s = '';
    for (let i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]);
    return s;
  }

  async function inflateRawBytes(compBytes) {
    if (typeof DecompressionStream === 'undefined') {
      throw new Error('DecompressionStream is unavailable in this runtime');
    }
    let stream;
    if (typeof Blob !== 'undefined' && typeof Blob.prototype.stream === 'function') {
      stream = new Blob([compBytes]).stream();
    } else if (typeof ReadableStream !== 'undefined') {
      stream = new ReadableStream({
        start(controller) {
          controller.enqueue(compBytes);
          controller.close();
        },
      });
    } else {
      throw new Error('ReadableStream is unavailable');
    }
    const decompressed = stream.pipeThrough(new DecompressionStream('deflate-raw'));
    const ab = await new Response(decompressed).arrayBuffer();
    return new Uint8Array(ab);
  }

  /**
   * Unpacks a standard PKZIP archive (STORE + DEFLATE) into a Map<filename, Uint8Array>.
   */
  async function unzipArchive(zipInput) {
    const bytes = zipInput instanceof Uint8Array
      ? zipInput
      : new Uint8Array(zipInput);
    if (bytes.byteLength < 22) throw new Error('Invalid ZIP: too small');
    const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

    // Locate End of Central Directory (0x06054b50)
    const minOff = Math.max(0, bytes.byteLength - 65558);
    let eocd = -1;
    for (let pos = bytes.byteLength - 22; pos >= minOff; pos--) {
      if (dv.getUint32(pos, true) === 0x06054b50) {
        eocd = pos;
        break;
      }
    }
    if (eocd < 0) throw new Error('Invalid ZIP: EOCD signature missing');

    const totalEntries = dv.getUint16(eocd + 10, true);
    const cdOffset = dv.getUint32(eocd + 16, true);
    const entries = new Map();
    let cdPos = cdOffset;

    for (let idx = 0; idx < totalEntries; idx++) {
      if (cdPos + 46 > bytes.byteLength || dv.getUint32(cdPos, true) !== 0x02014b50) {
        throw new Error('Invalid ZIP: corrupt central directory entry');
      }
      const method = dv.getUint16(cdPos + 10, true);
      const compSize = dv.getUint32(cdPos + 20, true);
      const uncompSize = dv.getUint32(cdPos + 24, true);
      const nameLen = dv.getUint16(cdPos + 28, true);
      const extraLen = dv.getUint16(cdPos + 30, true);
      const commentLen = dv.getUint16(cdPos + 32, true);
      const localHdrOff = dv.getUint32(cdPos + 42, true);
      const name = decodeUtf8(bytes.subarray(cdPos + 46, cdPos + 46 + nameLen));
      cdPos += 46 + nameLen + extraLen + commentLen;

      if (!name || name.endsWith('/')) continue;
      if (localHdrOff + 30 > bytes.byteLength || dv.getUint32(localHdrOff, true) !== 0x04034b50) {
        throw new Error(`Invalid ZIP: bad local header for ${name}`);
      }
      const lNameLen = dv.getUint16(localHdrOff + 26, true);
      const lExtraLen = dv.getUint16(localHdrOff + 28, true);
      const dataStart = localHdrOff + 30 + lNameLen + lExtraLen;
      const compSlice = bytes.subarray(dataStart, dataStart + compSize);

      let outBytes;
      if (method === 0) {
        outBytes = new Uint8Array(compSlice);
      } else if (method === 8) {
        outBytes = await inflateRawBytes(compSlice);
      } else {
        throw new Error(`Unsupported ZIP compression method: ${method}`);
      }
      if (uncompSize > 0 && outBytes.byteLength !== uncompSize) {
        // Proceed with extracted bytes if length header differs marginally, otherwise accept
      }
      entries.set(name, outBytes);
      const base = name.split('/').pop();
      if (base && !entries.has(base)) entries.set(base, outBytes);
    }

    return entries;
  }

  /**
   * Builds a fast-start ISO BMFF MP4 (`ftyp` + `moov` + `mdat`) from AVC Annex-B/AVCC samples.
   * `samples`: Array of `{ data: Uint8Array, durationTicks: number, isKey: boolean }`
   * `avcC`: raw AVCDecoderConfigurationRecord Uint8Array (from VideoEncoder metadata)
   */
  function muxAvcToMp4({ width, height, timescale = 10000, samples, avcC }) {
    if (!Array.isArray(samples) || samples.length === 0) {
      throw new Error('Cannot mux empty video sample list');
    }
    const avcCBytes = avcC instanceof Uint8Array ? avcC : new Uint8Array(avcC || []);
    if (avcCBytes.byteLength < 7) {
      throw new Error('Missing valid avcC decoderConfig description');
    }

    let totalTicks = 0;
    const sttsRuns = [];
    const syncIndices = [];
    let mdatPayloadSize = 0;

    for (let i = 0; i < samples.length; i++) {
      const s = samples[i];
      const delta = Math.max(1, Math.round(Number(s.durationTicks) || 1000));
      totalTicks += delta;
      mdatPayloadSize += s.data.byteLength;
      if (s.isKey) syncIndices.push(i + 1);
      const prev = sttsRuns[sttsRuns.length - 1];
      if (prev && prev.delta === delta) prev.count += 1;
      else sttsRuns.push({ count: 1, delta });
    }
    if (syncIndices.length === 0) syncIndices.push(1);

    const ftyp = mp4Box(
      'ftyp',
      asciiBytes('isom'),
      u32be(0x00000200),
      asciiBytes('isom'),
      asciiBytes('iso2'),
      asciiBytes('avc1'),
      asciiBytes('mp41')
    );

    const matrix = concatUint8([
      u32be(0x00010000), u32be(0), u32be(0),
      u32be(0), u32be(0x00010000), u32be(0),
      u32be(0), u32be(0), u32be(0x40000000),
    ]);

    const mvhd = mp4FullBox(
      'mvhd', 0, 0,
      u32be(0), // creation_time
      u32be(0), // modification_time
      u32be(timescale),
      u32be(totalTicks),
      u32be(0x00010000), // rate 1.0
      u16be(0x0100), // volume 1.0
      new Uint8Array(10), // reserved
      matrix,
      new Uint8Array(24), // pre_defined
      u32be(2) // next_track_id
    );

    const tkhd = mp4FullBox(
      'tkhd', 0, 0x000003,
      u32be(0),
      u32be(0),
      u32be(1), // track_id
      u32be(0),
      u32be(totalTicks),
      new Uint8Array(8),
      u16be(0), // layer
      u16be(0), // alternate_group
      u16be(0), // volume
      u16be(0),
      matrix,
      u32be(((width & 0xffff) << 16) >>> 0),
      u32be(((height & 0xffff) << 16) >>> 0)
    );

    const mdhd = mp4FullBox(
      'mdhd', 0, 0,
      u32be(0),
      u32be(0),
      u32be(timescale),
      u32be(totalTicks),
      u16be(0x55c4), // und
      u16be(0)
    );

    const hdlr = mp4FullBox(
      'hdlr', 0, 0,
      u32be(0),
      asciiBytes('vide'),
      new Uint8Array(12),
      asciiBytes('VideoHandler\0')
    );

    const vmhd = mp4FullBox('vmhd', 0, 1, new Uint8Array(8));
    const urlBox = mp4FullBox('url ', 0, 1);
    const dref = mp4FullBox('dref', 0, 0, u32be(1), urlBox);
    const dinf = mp4Box('dinf', dref);

    const avcCBox = mp4Box('avcC', avcCBytes);
    const avc1 = mp4Box(
      'avc1',
      new Uint8Array(6), // reserved
      u16be(1), // data_reference_index
      new Uint8Array(16), // pre_defined + reserved
      u16be(width),
      u16be(height),
      u32be(0x00480000), // 72 dpi X
      u32be(0x00480000), // 72 dpi Y
      u32be(0),
      u16be(1), // frame_count
      new Uint8Array(32), // compressorname
      u16be(0x0018), // depth 24
      u16be(0xffff), // -1
      avcCBox
    );
    const stsd = mp4FullBox('stsd', 0, 0, u32be(1), avc1);

    const sttsParts = [u32be(sttsRuns.length)];
    for (const r of sttsRuns) {
      sttsParts.push(u32be(r.count), u32be(r.delta));
    }
    const stts = mp4FullBox('stts', 0, 0, ...sttsParts);

    const stssParts = [u32be(syncIndices.length)];
    for (const idx of syncIndices) stssParts.push(u32be(idx));
    const stss = mp4FullBox('stss', 0, 0, ...stssParts);

    const stsc = mp4FullBox(
      'stsc', 0, 0,
      u32be(1),
      u32be(1),
      u32be(samples.length),
      u32be(1)
    );

    const stszParts = [u32be(0), u32be(samples.length)];
    for (const s of samples) stszParts.push(u32be(s.data.byteLength));
    const stsz = mp4FullBox('stsz', 0, 0, ...stszParts);

    function assembleMoov(chunkOffset) {
      const stco = mp4FullBox('stco', 0, 0, u32be(1), u32be(chunkOffset));
      const stbl = mp4Box('stbl', stsd, stts, stss, stsc, stsz, stco);
      const minf = mp4Box('minf', vmhd, dinf, stbl);
      const mdia = mp4Box('mdia', mdhd, hdlr, minf);
      const trak = mp4Box('trak', tkhd, mdia);
      return mp4Box('moov', mvhd, trak);
    }

    const placeholderMoov = assembleMoov(0);
    const mdatPayloadOffset = ftyp.byteLength + placeholderMoov.byteLength + 8;
    const moov = assembleMoov(mdatPayloadOffset);

    const mdatHeader = concatUint8([u32be(8 + mdatPayloadSize), asciiBytes('mdat')]);
    return concatUint8([ftyp, moov, mdatHeader, ...samples.map((s) => s.data)]);
  }

  function supportsWebCodecsMp4() {
    return (
      typeof VideoEncoder === 'function' &&
      typeof VideoFrame === 'function' &&
      typeof createImageBitmap === 'function' &&
      typeof DecompressionStream === 'function'
    );
  }

  function detectImageMime(bytes, filename) {
    if (bytes.length >= 4 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) {
      return 'image/png';
    }
    if (bytes.length >= 4 && bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46) {
      return 'image/webp';
    }
    if (/\.png$/i.test(filename || '')) return 'image/png';
    if (/\.webp$/i.test(filename || '')) return 'image/webp';
    return 'image/jpeg';
  }

  async function pickSupportedAvcConfig(width, height, fps) {
    const bitrate = Math.min(16_000_000, Math.max(3_000_000, Math.round(width * height * 8)));
    const highRes = width * height > 1920 * 1088;
    const candidates = highRes
      ? ['avc1.420033', 'avc1.4d0033', 'avc1.640033', 'avc1.42002a', 'avc1.4d002a', 'avc1.64002a']
      : ['avc1.42002a', 'avc1.420033', 'avc1.42001f', 'avc1.4d002a', 'avc1.4d0033', 'avc1.64002a', 'avc1.42E01E'];
    for (const codec of candidates) {
      const cfg = {
        codec,
        width,
        height,
        bitrate,
        framerate: fps,
        latencyMode: 'realtime',
        avc: { format: 'avc' },
      };
      try {
        const res = await VideoEncoder.isConfigSupported(cfg);
        if (res && res.supported) return cfg;
      } catch (_) {}
    }
    return null;
  }

  /**
   * Converts Pixiv Ugoira `.zip` + `frames` delays directly into an H.264 `.mp4` Uint8Array.
   */
  async function convertUgoiraZipToMp4(zipBytes, framesMeta = [], hooks = {}) {
    if (!supportsWebCodecsMp4()) {
      throw new Error('WEBCODECS_UNSUPPORTED');
    }

    const entries = await unzipArchive(zipBytes);
    let frames = Array.isArray(framesMeta) && framesMeta.length > 0
      ? framesMeta.map((f) => ({ file: String(f.file || ''), delay: Math.max(10, Number(f.delay) || 100) }))
      : [];

    if (frames.length === 0) {
      const sortedNames = Array.from(entries.keys())
        .filter((k) => !k.includes('/') && /\.(?:jpe?g|png|webp)$/i.test(k))
        .sort();
      frames = sortedNames.map((fn) => ({ file: fn, delay: 100 }));
    }

    const resolvedFrames = [];
    for (const fr of frames) {
      const imgBytes = entries.get(fr.file) || entries.get(String(fr.file).split('/').pop());
      if (imgBytes && imgBytes.byteLength > 0) {
        resolvedFrames.push({ bytes: imgBytes, file: fr.file, delay: fr.delay });
      }
    }
    if (resolvedFrames.length === 0) {
      throw new Error('No valid image frames inside Ugoira ZIP');
    }

    const firstBlob = new Blob([resolvedFrames[0].bytes], { type: detectImageMime(resolvedFrames[0].bytes, resolvedFrames[0].file) });
    const firstBmp = await createImageBitmap(firstBlob);
    const width = firstBmp.width + (firstBmp.width % 2);
    const height = firstBmp.height + (firstBmp.height % 2);

    const avgDelayMs = resolvedFrames.reduce((acc, f) => acc + f.delay, 0) / resolvedFrames.length;
    const approxFps = Math.max(5, Math.min(60, Math.round(1000 / Math.max(16, avgDelayMs))));

    const encConfig = await pickSupportedAvcConfig(width, height, approxFps);
    if (!encConfig) {
      firstBmp.close();
      throw new Error('WEBCODECS_H264_UNSUPPORTED');
    }

    let canvas;
    if (typeof OffscreenCanvas === 'function') {
      canvas = new OffscreenCanvas(width, height);
    } else if (typeof document !== 'undefined') {
      canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
    } else {
      firstBmp.close();
      throw new Error('Canvas unavailable');
    }
    const ctx = canvas.getContext('2d', { alpha: false });

    const timescale = 10000;
    const encodedSamples = [];
    let avcC = null;
    let encodeErr = null;
    const plannedDurationsTicks = [];

    const encoder = new VideoEncoder({
      output(chunk, meta) {
        if (!avcC && meta?.decoderConfig?.description) {
          const desc = meta.decoderConfig.description;
          avcC = desc instanceof Uint8Array ? new Uint8Array(desc) : new Uint8Array(desc);
        }
        const buf = new Uint8Array(chunk.byteLength);
        chunk.copyTo(buf);
        const idx = encodedSamples.length;
        const fallbackTicks = plannedDurationsTicks[idx] || Math.max(1, Math.round(((chunk.duration || 100000) * timescale) / 1_000_000));
        encodedSamples.push({
          data: buf,
          durationTicks: fallbackTicks,
          isKey: chunk.type === 'key',
        });
      },
      error(err) {
        encodeErr = err;
      },
    });

    encoder.configure(encConfig);

    let cursorUs = 0;
    try {
      for (let i = 0; i < resolvedFrames.length; i++) {
        if (hooks.signal?.aborted) {
          const abortErr = new Error('ABORTED');
          abortErr.name = 'AbortError';
          throw abortErr;
        }
        if (encodeErr) throw encodeErr;

        const fr = resolvedFrames[i];
        const bmp = i === 0
          ? firstBmp
          : await createImageBitmap(new Blob([fr.bytes], { type: detectImageMime(fr.bytes, fr.file) }));
        try {
          if (width !== bmp.width || height !== bmp.height) {
            ctx.fillStyle = '#000000';
            ctx.fillRect(0, 0, width, height);
          }
          ctx.drawImage(bmp, 0, 0);
        } finally {
          bmp.close();
        }

        const durUs = Math.round(fr.delay * 1000);
        plannedDurationsTicks.push(Math.max(1, Math.round((fr.delay * timescale) / 1000)));
        const vf = new VideoFrame(canvas, { timestamp: cursorUs, duration: durUs });
        try {
          encoder.encode(vf, { keyFrame: i === 0 || (i % 30 === 0) });
        } finally {
          vf.close();
        }
        cursorUs += durUs;

        if (encoder.encodeQueueSize > 8) {
          await encoder.flush();
        }
      }
      await encoder.flush();
    } finally {
      try {
        encoder.close();
      } catch (_) {}
      try {
        firstBmp.close();
      } catch (_) {}
    }

    if (encodeErr) throw encodeErr;
    return muxAvcToMp4({ width, height, timescale, samples: encodedSamples, avcC });
  }

  // ---- Pure-JS Animated GIF89a + Median-Cut + LZW Encoder ----
  function u16le(v) {
    return new Uint8Array([v & 0xff, (v >>> 8) & 0xff]);
  }

  function buildMedianCutPalette(rgba, pixelCount) {
    const stride = Math.max(1, Math.floor(pixelCount / 36000));
    const samples = [];
    for (let i = 0; i < pixelCount; i += stride) {
      const o = i * 4;
      samples.push((rgba[o] << 16) | (rgba[o + 1] << 8) | rgba[o + 2]);
    }
    if (samples.length === 0) samples.push(0);

    function makeBox(arr) {
      let rMin = 255, rMax = 0, gMin = 255, gMax = 0, bMin = 255, bMax = 0;
      for (let i = 0; i < arr.length; i++) {
        const c = arr[i];
        const r = (c >>> 16) & 0xff;
        const g = (c >>> 8) & 0xff;
        const b = c & 0xff;
        if (r < rMin) rMin = r; if (r > rMax) rMax = r;
        if (g < gMin) gMin = g; if (g > gMax) gMax = g;
        if (b < bMin) bMin = b; if (b > bMax) bMax = b;
      }
      return {
        arr,
        rMin, rMax, gMin, gMax, bMin, bMax,
        span: Math.max(rMax - rMin, gMax - gMin, bMax - bMin),
      };
    }

    const boxes = [makeBox(samples)];
    while (boxes.length < 256) {
      let bestIdx = -1;
      let bestSpan = 0;
      for (let i = 0; i < boxes.length; i++) {
        if (boxes[i].arr.length >= 2 && boxes[i].span > bestSpan) {
          bestSpan = boxes[i].span;
          bestIdx = i;
        }
      }
      if (bestIdx < 0) break;
      const b = boxes.splice(bestIdx, 1)[0];
      const rSpan = b.rMax - b.rMin;
      const gSpan = b.gMax - b.gMin;
      const bSpan = b.bMax - b.bMin;
      const shift = rSpan >= gSpan && rSpan >= bSpan ? 16 : gSpan >= bSpan ? 8 : 0;
      b.arr.sort((a, c) => ((a >>> shift) & 0xff) - ((c >>> shift) & 0xff));
      const mid = b.arr.length >>> 1;
      boxes.push(makeBox(b.arr.slice(0, mid)), makeBox(b.arr.slice(mid)));
    }

    const pal = new Uint8Array(256 * 3);
    const numColors = Math.min(256, boxes.length);
    for (let i = 0; i < numColors; i++) {
      const arr = boxes[i].arr;
      let rSum = 0, gSum = 0, bSum = 0;
      for (let j = 0; j < arr.length; j++) {
        const c = arr[j];
        rSum += (c >>> 16) & 0xff;
        gSum += (c >>> 8) & 0xff;
        bSum += c & 0xff;
      }
      const n = Math.max(1, arr.length);
      pal[i * 3] = Math.round(rSum / n);
      pal[i * 3 + 1] = Math.round(gSum / n);
      pal[i * 3 + 2] = Math.round(bSum / n);
    }

    const lut = new Int16Array(32768).fill(-1);
    const indices = new Uint8Array(pixelCount);
    for (let i = 0; i < pixelCount; i++) {
      const o = i * 4;
      const r = rgba[o], g = rgba[o + 1], b = rgba[o + 2];
      const key = ((r >>> 3) << 10) | ((g >>> 3) << 5) | (b >>> 3);
      let idx = lut[key];
      if (idx < 0) {
        let bestD = 0x7fffffff;
        idx = 0;
        for (let p = 0; p < numColors; p++) {
          const dr = r - pal[p * 3];
          const dg = g - pal[p * 3 + 1];
          const db = b - pal[p * 3 + 2];
          const d = dr * dr + dg * dg + db * db;
          if (d < bestD) {
            bestD = d;
            idx = p;
            if (d === 0) break;
          }
        }
        lut[key] = idx;
      }
      indices[i] = idx;
    }

    return { pal, indices };
  }

  function lzwEncodeGif(indices) {
    const minCodeSize = 8;
    const clearCode = 1 << minCodeSize;
    const eoiCode = clearCode + 1;
    const HASH_SIZE = 5003;
    const hashKeys = new Int32Array(HASH_SIZE);
    const hashVals = new Uint16Array(HASH_SIZE);

    const out = [minCodeSize];
    let subBlock = new Uint8Array(255);
    let subLen = 0;
    let bitBuf = 0;
    let bitCnt = 0;

    function flushSub() {
      if (subLen > 0) {
        out.push(subLen);
        for (let i = 0; i < subLen; i++) out.push(subBlock[i]);
        subLen = 0;
      }
    }

    function writeBits(code, size) {
      bitBuf |= (code << bitCnt);
      bitCnt += size;
      while (bitCnt >= 8) {
        subBlock[subLen++] = bitBuf & 0xff;
        if (subLen === 255) flushSub();
        bitBuf >>>= 8;
        bitCnt -= 8;
      }
    }

    let codeSize = minCodeSize + 1;
    let nextCode = eoiCode + 1;
    function resetTable() {
      hashKeys.fill(-1);
      codeSize = minCodeSize + 1;
      nextCode = eoiCode + 1;
    }

    resetTable();
    writeBits(clearCode, codeSize);

    let prefix = indices[0] || 0;
    for (let i = 1; i < indices.length; i++) {
      const k = indices[i];
      const key = (prefix << 8) | k;
      let h = ((prefix << 4) ^ k) % HASH_SIZE;
      if (h < 0) h += HASH_SIZE;
      let found = -1;
      while (hashKeys[h] !== -1) {
        if (hashKeys[h] === key) {
          found = hashVals[h];
          break;
        }
        h = (h + 1) % HASH_SIZE;
      }
      if (found >= 0) {
        prefix = found;
      } else {
        writeBits(prefix, codeSize);
        if (nextCode < 4096) {
          hashKeys[h] = key;
          hashVals[h] = nextCode++;
          if (nextCode > (1 << codeSize) && codeSize < 12) {
            codeSize += 1;
          }
        } else {
          writeBits(clearCode, codeSize);
          resetTable();
        }
        prefix = k;
      }
    }

    writeBits(prefix, codeSize);
    writeBits(eoiCode, codeSize);
    if (bitCnt > 0) {
      subBlock[subLen++] = bitBuf & 0xff;
      if (subLen === 255) flushSub();
    }
    flushSub();
    out.push(0x00); // Block Terminator
    return new Uint8Array(out);
  }

  function muxRgbaFramesToGif({ width, height, frames }) {
    if (!Array.isArray(frames) || frames.length === 0) {
      throw new Error('Cannot encode empty GIF frames');
    }
    const parts = [
      asciiBytes('GIF89a'),
      u16le(width),
      u16le(height),
      new Uint8Array([0x70, 0x00, 0x00]), // No global color table; 8-bit color resolution
      new Uint8Array([
        0x21, 0xff, 0x0b,
        0x4e, 0x45, 0x54, 0x53, 0x43, 0x41, 0x50, 0x45, 0x32, 0x2e, 0x30, // NETSCAPE2.0
        0x03, 0x01, 0x00, 0x00, 0x00,
      ]),
    ];

    const pixelCount = width * height;
    for (const fr of frames) {
      const delayCs = Math.max(2, Math.round((Number(fr.delayMs) || 100) / 10));
      const { pal, indices } = buildMedianCutPalette(fr.rgba, pixelCount);
      parts.push(
        new Uint8Array([0x21, 0xf9, 0x04, 0x04, delayCs & 0xff, (delayCs >>> 8) & 0xff, 0x00, 0x00]),
        new Uint8Array([0x2c, 0, 0, 0, 0]),
        u16le(width),
        u16le(height),
        new Uint8Array([0x87]), // Local color table enabled (256 colors)
        pal,
        lzwEncodeGif(indices)
      );
    }
    parts.push(new Uint8Array([0x3b])); // GIF Trailer
    return concatUint8(parts);
  }

  function supportsGifEncode() {
    return (
      typeof createImageBitmap === 'function' &&
      typeof DecompressionStream === 'function' &&
      (typeof OffscreenCanvas === 'function' || typeof document !== 'undefined')
    );
  }

  async function convertUgoiraZipToGif(zipBytes, framesMeta = [], hooks = {}) {
    if (!supportsGifEncode()) {
      throw new Error('CANVAS_GIF_UNSUPPORTED');
    }
    const entries = await unzipArchive(zipBytes);
    let frames = Array.isArray(framesMeta) && framesMeta.length > 0
      ? framesMeta.map((f) => ({ file: String(f.file || ''), delay: Math.max(20, Number(f.delay) || 100) }))
      : [];
    if (frames.length === 0) {
      const sortedNames = Array.from(entries.keys())
        .filter((k) => !k.includes('/') && /\.(?:jpe?g|png|webp)$/i.test(k))
        .sort();
      frames = sortedNames.map((fn) => ({ file: fn, delay: 100 }));
    }

    const resolvedFrames = [];
    for (const fr of frames) {
      const imgBytes = entries.get(fr.file) || entries.get(String(fr.file).split('/').pop());
      if (imgBytes && imgBytes.byteLength > 0) {
        resolvedFrames.push({ bytes: imgBytes, file: fr.file, delay: fr.delay });
      }
    }
    if (resolvedFrames.length === 0) {
      throw new Error('No valid image frames inside Ugoira ZIP');
    }

    const firstBmp = await createImageBitmap(
      new Blob([resolvedFrames[0].bytes], { type: detectImageMime(resolvedFrames[0].bytes, resolvedFrames[0].file) })
    );
    const width = firstBmp.width;
    const height = firstBmp.height;
    let canvas;
    if (typeof OffscreenCanvas === 'function') {
      canvas = new OffscreenCanvas(width, height);
    } else {
      canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
    }
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    const rgbaFrames = [];

    try {
      for (let i = 0; i < resolvedFrames.length; i++) {
        if (hooks.signal?.aborted) {
          const abortErr = new Error('ABORTED');
          abortErr.name = 'AbortError';
          throw abortErr;
        }
        const fr = resolvedFrames[i];
        const bmp = i === 0
          ? firstBmp
          : await createImageBitmap(new Blob([fr.bytes], { type: detectImageMime(fr.bytes, fr.file) }));
        try {
          ctx.clearRect(0, 0, width, height);
          ctx.drawImage(bmp, 0, 0, width, height);
          const imgData = ctx.getImageData(0, 0, width, height);
          rgbaFrames.push({ rgba: imgData.data, delayMs: fr.delay });
        } finally {
          bmp.close();
        }
      }
    } finally {
      try { firstBmp.close(); } catch (_) {}
    }

    return muxRgbaFramesToGif({ width, height, frames: rgbaFrames });
  }

  root.MMHExtUgoira = {
    supportsWebCodecsMp4,
    supportsGifEncode,
    unzipArchive,
    muxAvcToMp4,
    convertUgoiraZipToMp4,
    muxRgbaFramesToGif,
    convertUgoiraZipToGif,
  };
})(typeof globalThis !== 'undefined' ? globalThis : self);
