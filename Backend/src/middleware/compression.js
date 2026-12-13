import zlib from "node:zlib";

const DEFAULT_THRESHOLD_BYTES = 1024;
const COMPRESSIBLE_TYPE_RE = /^(?:text\/|application\/(?:json|javascript|xml|x-javascript)|[^;]+\+(?:json|xml))/i;

/**
 * Parse the Accept-Encoding header and pick the best supported encoding ("br" or "gzip").
 */
function selectEncoding(acceptEncodingHeader) {
  if (!acceptEncodingHeader || typeof acceptEncodingHeader !== "string") {
    return null;
  }

  const prefs = { br: -1, gzip: -1 };
  const parts = acceptEncodingHeader.toLowerCase().split(",");

  for (const part of parts) {
    const [rawName, ...params] = part.trim().split(";");
    const name = rawName.trim();
    if (name !== "br" && name !== "gzip" && name !== "*") continue;

    let q = 1;
    for (const p of params) {
      const [k, v] = p.trim().split("=");
      if (k === "q" && v !== undefined) {
        const parsed = parseFloat(v);
        if (!Number.isNaN(parsed)) q = parsed;
      }
    }

    if (name === "*") {
      if (prefs.br === -1) prefs.br = q;
      if (prefs.gzip === -1) prefs.gzip = q;
    } else {
      prefs[name] = q;
    }
  }

  if (prefs.br > 0 && prefs.br >= prefs.gzip) return "br";
  if (prefs.gzip > 0) return "gzip";
  if (prefs.br > 0) return "br";
  return null;
}

function isCompressibleResponse(res) {
  if (res.headersSent) return false;
  if (res.statusCode === 204 || res.statusCode === 304) return false;
  if (res.getHeader("Content-Encoding")) return false;

  const contentType = res.getHeader("Content-Type");
  if (!contentType) return true;
  return COMPRESSIBLE_TYPE_RE.test(String(contentType));
}

function applyCompressionHeaders(res, encoding) {
  res.removeHeader("Content-Length");
  res.setHeader("Content-Encoding", encoding);

  const etag = res.getHeader("ETag");
  if (typeof etag === "string" && !etag.startsWith("W/")) {
    res.setHeader("ETag", `W/${etag}`);
  }
}

function toBuffer(chunk, encoding) {
  if (chunk === undefined || chunk === null) return null;
  if (Buffer.isBuffer(chunk)) return chunk;
  return Buffer.from(String(chunk), typeof encoding === "string" ? encoding : "utf8");
}

function createCompressorStream(encoding) {
  if (encoding === "br") {
    return zlib.createBrotliCompress({
      params: {
        [zlib.constants.BROTLI_PARAM_QUALITY]: 4,
      },
    });
  }
  return zlib.createGzip();
}

function compressBuffer(encoding, buffer, callback) {
  if (encoding === "br") {
    zlib.brotliCompress(
      buffer,
      {
        params: {
          [zlib.constants.BROTLI_PARAM_QUALITY]: 4,
        },
      },
      callback
    );
  } else {
    zlib.gzip(buffer, callback);
  }
}

/**
 * Lightweight gzip/brotli HTTP compression middleware using node:zlib.
 * Compresses eligible responses >= threshold (default 1KB) and strips Content-Length.
 */
export default function compression({ threshold = DEFAULT_THRESHOLD_BYTES } = {}) {
  return function compressionMiddleware(req, res, next) {
    res.vary("Accept-Encoding");

    if (req.method === "HEAD") {
      return next();
    }

    const chosenEncoding = selectEncoding(req.headers["accept-encoding"]);
    if (!chosenEncoding) {
      return next();
    }

    const origWrite = res.write.bind(res);
    const origEnd = res.end.bind(res);

    let chunks = [];
    let bufferedBytes = 0;
    let compressor = null;
    let bypassed = false;
    let ended = false;

    const flushUncompressed = (finalBuf, cb) => {
      for (const buf of chunks) {
        origWrite(buf);
      }
      chunks = [];
      if (finalBuf && finalBuf.length > 0) {
        origEnd(finalBuf, cb);
      } else {
        origEnd(cb);
      }
    };

    const startStreamCompression = () => {
      applyCompressionHeaders(res, chosenEncoding);
      compressor = createCompressorStream(chosenEncoding);
      compressor.on("data", (compressedChunk) => {
        origWrite(compressedChunk);
      });
      compressor.on("end", () => {
        origEnd();
      });
      compressor.on("error", () => {
        if (!res.writableEnded) {
          origEnd();
        }
      });

      for (const buf of chunks) {
        compressor.write(buf);
      }
      chunks = [];
    };

    res.write = function wrappedWrite(chunk, encoding, cb) {
      if (typeof encoding === "function") {
        cb = encoding;
        encoding = undefined;
      }

      if (ended) return false;
      if (bypassed) {
        return origWrite(chunk, encoding, cb);
      }

      const buf = toBuffer(chunk, encoding);
      if (compressor) {
        return buf ? compressor.write(buf, cb) : true;
      }

      if (buf && buf.length > 0) {
        chunks.push(buf);
        bufferedBytes += buf.length;
      }

      if (bufferedBytes >= threshold) {
        if (isCompressibleResponse(res)) {
          startStreamCompression();
        } else {
          bypassed = true;
          for (const buffered of chunks) {
            origWrite(buffered);
          }
          chunks = [];
        }
      }

      if (typeof cb === "function") {
        queueMicrotask(cb);
      }
      return true;
    };

    res.end = function wrappedEnd(chunk, encoding, cb) {
      if (typeof chunk === "function") {
        cb = chunk;
        chunk = undefined;
        encoding = undefined;
      } else if (typeof encoding === "function") {
        cb = encoding;
        encoding = undefined;
      }

      if (ended) return res;
      ended = true;

      const finalBuf = toBuffer(chunk, encoding);

      if (bypassed) {
        return finalBuf ? origEnd(finalBuf, cb) : origEnd(cb);
      }

      if (compressor) {
        if (typeof cb === "function") {
          compressor.once("end", cb);
        }
        if (finalBuf && finalBuf.length > 0) {
          compressor.end(finalBuf);
        } else {
          compressor.end();
        }
        return res;
      }

      if (finalBuf && finalBuf.length > 0) {
        chunks.push(finalBuf);
        bufferedBytes += finalBuf.length;
      }

      if (bufferedBytes < threshold || !isCompressibleResponse(res)) {
        return flushUncompressed(null, cb);
      }

      const fullBuffer = chunks.length === 1 ? chunks[0] : Buffer.concat(chunks, bufferedBytes);
      chunks = [];

      applyCompressionHeaders(res, chosenEncoding);
      compressBuffer(chosenEncoding, fullBuffer, (err, compressed) => {
        if (err || !compressed) {
          if (!res.headersSent) {
            res.removeHeader("Content-Encoding");
          }
          return origEnd(fullBuffer, cb);
        }
        return origEnd(compressed, cb);
      });

      return res;
    };

    next();
  };
}
