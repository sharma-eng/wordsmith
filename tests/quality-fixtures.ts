import { deflateSync } from 'node:zlib';
function crc32(bytes) {
  let c = 0xffffffff;
  for (const byte of bytes) {
    c ^= byte;
    for (let i = 0; i < 8; i++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  }
  return (c ^ 0xffffffff) >>> 0;
}
function chunk(type, data) {
  const name = Buffer.from(type),
    size = Buffer.alloc(4),
    crc = Buffer.alloc(4);
  size.writeUInt32BE(data.length);
  crc.writeUInt32BE(crc32(Buffer.concat([name, data])));
  return Buffer.concat([size, name, data, crc]);
}
export function qualityPNG(width = 64, height = 64, channel = 255) {
  const head = Buffer.alloc(13);
  head.writeUInt32BE(width, 0);
  head.writeUInt32BE(height, 4);
  head[8] = 8;
  head[9] = 6;
  const rows = Buffer.alloc(height * (width * 4 + 1), 255);
  for (let y = 0; y < height; y++) {
    rows[y * (width * 4 + 1)] = 0;
    for (let x = 0; x < width; x++) rows[y * (width * 4 + 1) + 1 + x * 4] = channel;
  }
  const bytes = Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', head),
    chunk('IDAT', deflateSync(rows)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
  return { data_url: 'data:image/png;base64,' + bytes.toString('base64'), width, height };
}
export const qualityAccepted = {
  verdict: 'accept',
  needs_more: false,
  summary: 'The candidate preserves the stated facts and improves the connected silhouette.',
  findings: {
    alignment: [],
    recognizability: [],
    quantities: [],
    relationships: [],
    legibility: [],
  },
};
