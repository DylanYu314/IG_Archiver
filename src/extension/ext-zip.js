/**
 * Media Manifest Hub — Zero-Dependency Standard PKZIP (STORE) Builder
 *
 * Packages media files and offline Markdown/HTML documents into a single `.zip`
 * Blob with UTF-8 filename flag (bit 11 = 0x0800) and standard CRC-32 so Chinese,
 * Japanese, and English filenames extract cleanly on Windows, macOS, and Linux.
 *
 * Guarantees at most ONE single browser download (never triggers multi-file Save As storms).
 */
(function (root) {
  'use strict';

  const CRC_TABLE = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    }
    CRC_TABLE[i] = c >>> 0;
  }

  function crc32(bytes) {
    let c = 0xffffffff;
    for (let i = 0; i < bytes.length; i++) {
      c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
    }
    return (c ^ 0xffffffff) >>> 0;
  }

  function encodeUtf8(str) {
    if (typeof TextEncoder !== 'undefined') {
      return new TextEncoder().encode(String(str || ''));
    }
    const raw = unescape(encodeURIComponent(String(str || '')));
    const arr = new Uint8Array(raw.length);
    for (let i = 0; i < raw.length; i++) arr[i] = raw.charCodeAt(i);
    return arr;
  }

  function dosTimeDate(dateObj) {
    const d = dateObj instanceof Date ? dateObj : new Date();
    const dosTime =
      ((d.getHours() & 0x1f) << 11) |
      ((d.getMinutes() & 0x3f) << 5) |
      ((Math.floor(d.getSeconds() / 2)) & 0x1f);
    const year = Math.max(1980, d.getFullYear());
    const dosDate =
      (((year - 1980) & 0x7f) << 9) |
      (((d.getMonth() + 1) & 0x0f) << 5) |
      (d.getDate() & 0x1f);
    return { dosTime, dosDate };
  }

  function createZipBuilder() {
    const parts = [];
    const centralDir = [];
    const seenPaths = new Set();
    let offset = 0;

    function addFile(rawPath, data, mtime) {
      let normPath = String(rawPath || '').replace(/\\/g, '/').replace(/^\/+/, '');
      if (!normPath) return;
      if (seenPaths.has(normPath)) {
        const dot = normPath.lastIndexOf('.');
        let n = 2;
        while (seenPaths.has(dot > 0 ? `${normPath.slice(0, dot)}_${n}${normPath.slice(dot)}` : `${normPath}_${n}`)) {
          n += 1;
        }
        normPath = dot > 0 ? `${normPath.slice(0, dot)}_${n}${normPath.slice(dot)}` : `${normPath}_${n}`;
      }
      seenPaths.add(normPath);

      const bytes = data instanceof Uint8Array
        ? data
        : data instanceof ArrayBuffer
          ? new Uint8Array(data)
          : encodeUtf8(String(data || ''));
      const nameBytes = encodeUtf8(normPath);
      const crc = crc32(bytes);
      const { dosTime, dosDate } = dosTimeDate(mtime);
      const flags = 0x0800; // UTF-8 filename encoding

      // Local File Header (30 bytes + name)
      const localHdr = new ArrayBuffer(30);
      const lv = new DataView(localHdr);
      lv.setUint32(0, 0x04034b50, true);
      lv.setUint16(4, 20, true); // version needed
      lv.setUint16(6, flags, true);
      lv.setUint16(8, 0, true); // STORE (uncompressed)
      lv.setUint16(10, dosTime, true);
      lv.setUint16(12, dosDate, true);
      lv.setUint32(14, crc, true);
      lv.setUint32(18, bytes.length, true);
      lv.setUint32(22, bytes.length, true);
      lv.setUint16(26, nameBytes.length, true);
      lv.setUint16(28, 0, true);

      parts.push(new Uint8Array(localHdr), nameBytes, bytes);

      // Central Directory Entry (46 bytes + name)
      const cdHdr = new ArrayBuffer(46);
      const cv = new DataView(cdHdr);
      cv.setUint32(0, 0x02014b50, true);
      cv.setUint16(4, 20, true); // version made by
      cv.setUint16(6, 20, true); // version needed
      cv.setUint16(8, flags, true);
      cv.setUint16(10, 0, true); // STORE
      cv.setUint16(12, dosTime, true);
      cv.setUint16(14, dosDate, true);
      cv.setUint32(16, crc, true);
      cv.setUint32(20, bytes.length, true);
      cv.setUint32(24, bytes.length, true);
      cv.setUint16(28, nameBytes.length, true);
      cv.setUint16(30, 0, true);
      cv.setUint16(32, 0, true);
      cv.setUint16(34, 0, true);
      cv.setUint16(36, 0, true);
      cv.setUint32(38, 0, true);
      cv.setUint32(42, offset, true);

      centralDir.push(new Uint8Array(cdHdr), nameBytes);
      offset += 30 + nameBytes.length + bytes.length;
    }

    function buildUint8Array() {
      const cdOffset = offset;
      let cdSize = 0;
      for (const p of centralDir) cdSize += p.length;

      const eocd = new ArrayBuffer(22);
      const ev = new DataView(eocd);
      ev.setUint32(0, 0x06054b50, true);
      ev.setUint16(4, 0, true);
      ev.setUint16(6, 0, true);
      ev.setUint16(8, seenPaths.size, true);
      ev.setUint16(10, seenPaths.size, true);
      ev.setUint32(12, cdSize, true);
      ev.setUint32(16, cdOffset, true);
      ev.setUint16(20, 0, true);

      const all = [...parts, ...centralDir, new Uint8Array(eocd)];
      let total = 0;
      for (const p of all) total += p.length;
      const out = new Uint8Array(total);
      let pos = 0;
      for (const p of all) {
        out.set(p, pos);
        pos += p.length;
      }
      return out;
    }

    function buildBlob() {
      const cdOffset = offset;
      let cdSize = 0;
      for (const p of centralDir) cdSize += p.length;

      const eocd = new ArrayBuffer(22);
      const ev = new DataView(eocd);
      ev.setUint32(0, 0x06054b50, true);
      ev.setUint16(4, 0, true);
      ev.setUint16(6, 0, true);
      ev.setUint16(8, seenPaths.size, true);
      ev.setUint16(10, seenPaths.size, true);
      ev.setUint32(12, cdSize, true);
      ev.setUint32(16, cdOffset, true);
      ev.setUint16(20, 0, true);

      return new Blob([...parts, ...centralDir, new Uint8Array(eocd)], { type: 'application/zip' });
    }

    return {
      addFile,
      get count() {
        return seenPaths.size;
      },
      buildUint8Array,
      buildBlob,
    };
  }

  root.MMHExtZip = {
    crc32,
    createZipBuilder,
  };
})(typeof globalThis !== 'undefined' ? globalThis : self);
