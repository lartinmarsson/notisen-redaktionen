// Build the native icon containers from the same artwork as the web app.
const fs = require("node:fs");
const path = require("node:path");
const { PNG } = require("pngjs");
const input = path.resolve(__dirname, "../../../web/public/icons");
const output = path.resolve(__dirname, "../assets");
fs.mkdirSync(output, { recursive: true });

const source = fs.readFileSync(path.join(input, "icon-512.png"));
const small = fs.readFileSync(path.join(input, "favicon-32.png"));
const badge = fs.readFileSync(path.join(input, "badge-96.png"));
const { width, data } = PNG.sync.read(source);
if (width !== 512) throw new Error("Expected Stringer's 512px app icon");

// The artwork has transparency, so average in premultiplied alpha.
function resize(size) {
  if (size === 512) return source;
  if (size === 32) return small;
  const png = new PNG({ width: size, height: size });
  const n = width / size;
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const channels = [0, 0, 0];
    let alpha = 0;
    for (let by = 0; by < n; by++) for (let bx = 0; bx < n; bx++) {
      const i = ((y * n + by) * width + x * n + bx) * 4;
      for (let c = 0; c < 3; c++) channels[c] += data[i+c] * data[i+3];
      alpha += data[i+3];
    }
    const dest = 4 * (y * size + x);
    if (alpha) channels.forEach((value, i) => { png.data[dest+i] = Math.round(value/alpha); });
    png.data[dest+3] = Math.round(alpha / (n*n));
  }
  return PNG.sync.write(png);
}

const sizes = [16, 32, 64, 128, 256];
const images = sizes.map(resize);
const header = Buffer.alloc(6 + sizes.length * 16);
header.writeUInt16LE(1, 2);
header.writeUInt16LE(sizes.length, 4);
let offset = header.length;
sizes.forEach((size, i) => {
  const pos = 6 + i * 16;
  header[pos] = header[pos + 1] = size % 256;
  header.writeUInt16LE(1, pos + 4);
  header.writeUInt16LE(32, pos + 6);
  header.writeUInt32LE(images[i].length, pos + 8);
  header.writeUInt32LE(offset, pos + 12);
  offset += images[i].length;
});
function chunk(magic, bytes) {
  const head = Buffer.alloc(8);
  head.write(magic);
  head.writeUInt32BE(bytes.length + 8, 4);
  return Buffer.concat([head, bytes]);
}
const icns = { icp4:16, icp5:32, icp6:64, ic07:128, ic08:256, ic09:512, ic11:32, ic12:64, ic13:256, ic14:512 };
const save = (file, bytes) => fs.writeFileSync(path.join(output, file), bytes);
save("icon.ico", Buffer.concat([header, ...images]));
save("icon.icns", chunk("icns", Buffer.concat(Object.entries(icns).map(([id, size]) => chunk(id, resize(size))))));
save("icon.png", source);
save("tray.png", small);
save("trayTemplate.png", badge);
