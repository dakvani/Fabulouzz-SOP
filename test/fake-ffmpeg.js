'use strict';
/* Stands in for FFmpeg in the tests: answers -version, records its arguments, and writes a
   fragmented MP4 (H.264, 1280x720) like `ffmpeg -c:v copy -f mp4 -movflags frag_keyframe+empty_moov`. */
const fs = require('fs');
const args = process.argv.slice(2);
if (args.includes('-version')) {
  process.stdout.write('ffmpeg version 9.9-test Copyright (c) the FFmpeg developers\nconfiguration: --enable-gpl --enable-libx264\n');
  process.exit(0);
}
if (process.env.FAKE_FF_LOG) fs.appendFileSync(process.env.FAKE_FF_LOG, JSON.stringify(args) + '\n');

const u32 = (n) => { const b = Buffer.alloc(4); b.writeUInt32BE(n >>> 0); return b; };
const u16 = (n) => { const b = Buffer.alloc(2); b.writeUInt16BE(n); return b; };
const box = (type, ...parts) => { const body = Buffer.concat(parts); return Buffer.concat([u32(body.length + 8), Buffer.from(type, 'latin1'), body]); };

const avcC = box('avcC', Buffer.from([1, 0x64, 0x00, 0x1f, 0xff, 0xe1, 0, 0]));
const avc1 = box('avc1', Buffer.alloc(6), u16(1), Buffer.alloc(16), u16(1280), u16(720), Buffer.alloc(50), avcC);
const init = Buffer.concat([
  box('ftyp', Buffer.from('isom', 'latin1'), u32(512), Buffer.from('isomiso5', 'latin1')),
  box('moov', box('mvhd', Buffer.alloc(100)), box('trak', box('mdia', box('minf', box('stbl', box('stsd', u32(0), u32(1), avc1)))))),
]);
let seq = 0;
function fragment() {
  seq++;
  const key = seq % 5 === 1;
  const trun = box('trun', u32(0x000005), u32(1), u32(0), u32(key ? 0x02000000 : 0x01010000));
  const moof = box('moof', box('mfhd', u32(0), u32(seq)), box('traf', box('tfhd', u32(0x020000), u32(1)), trun));
  return Buffer.concat([moof, box('mdat', Buffer.alloc(2000, seq & 0xff))]);
}
process.stdout.on('error', () => process.exit(0));
process.stdout.write(init);
setInterval(() => process.stdout.write(fragment()), 60);
