'use strict';

// Linux shim for bufferutil: WebSocket frame masking in plain JavaScript
// (RFC 6455 section 5.3: byte i is XORed with mask[i % 4]).
//
// `ws` calls mask(source, mask, output, offset, length) when sending client
// frames and unmask(buffer, mask) when reading masked frames. No native addon
// is loaded, so nothing can fail at require() time.

function mask(source, maskBytes, output, offset, length) {
  for (let i = 0; i < length; i++) {
    output[offset + i] = source[i] ^ maskBytes[i & 3];
  }
}

function unmask(buffer, maskBytes) {
  const n = buffer.length;
  for (let i = 0; i < n; i++) {
    buffer[i] ^= maskBytes[i & 3];
  }
}

module.exports = { mask, unmask };
