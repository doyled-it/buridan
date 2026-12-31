#!/usr/bin/env node
// Serves the smoke APK on the local network so the owner can install it from the phone's browser while at
// home but away from the desk. Plain HTTP, one random path, stops after the first full download or after
// the timeout. Anyone on the same network who gets the link in that window can download the APK, which
// holds no secrets beyond the Firebase client config (not a private key).
// Usage: node scripts/serve-apk.mjs [path/to/app.apk] [minutes]   (default .scratch/android/buridan-smoke.apk, 30)
import { createReadStream, existsSync, statSync } from 'node:fs';
import { createHash, randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const apk = path.resolve(process.argv[2] ?? path.join(here, '..', '.scratch', 'android', 'buridan-smoke.apk'));
const minutes = Number(process.argv[3] ?? 30);
if (!existsSync(apk)) {
  console.error(`No APK at ${apk}. Build it first: scripts/android-build.sh`);
  process.exit(1);
}

const lan = Object.values(os.networkInterfaces())
  .flat()
  .filter((i) => i && i.family === 'IPv4' && !i.internal)
  .map((i) => i.address);
if (lan.length === 0) {
  console.error('No LAN address found. Is the Mac on the home network?');
  process.exit(1);
}

const token = randomBytes(12).toString('hex');
const urlPath = `/${token}/buridan-smoke.apk`;
const size = statSync(apk).size;
const sha = createHash('sha256').update(readFileSync(apk)).digest('hex');

const server = http.createServer((req, res) => {
  if (req.url !== urlPath) {
    res.writeHead(404).end();
    return;
  }
  res.writeHead(200, {
    'Content-Type': 'application/vnd.android.package-archive',
    'Content-Length': size,
    'Content-Disposition': 'attachment; filename="buridan-smoke.apk"',
  });
  const stream = createReadStream(apk);
  stream.pipe(res);
  res.on('finish', () => {
    console.log('Download finished. Stopping.');
    server.close();
    process.exit(0);
  });
});

server.listen(0, '0.0.0.0', () => {
  const { port } = server.address();
  console.log(`APK ${apk} (${size} bytes)`);
  console.log(`SHA-256 ${sha}`);
  for (const ip of lan) console.log(`Open on the phone (same Wi-Fi): http://${ip}:${port}${urlPath}`);
  console.log(`Stops after the first download or in ${minutes} minutes.`);
});
setTimeout(() => {
  console.log('Timed out. Stopping.');
  server.close();
  process.exit(0);
}, minutes * 60_000);
