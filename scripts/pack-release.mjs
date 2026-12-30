import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const root = path.resolve(import.meta.dirname, '..');
const distDir = path.join(root, 'dist');
const firefoxDistDir = path.join(root, 'dist-firefox');
const releaseDir = path.join(root, 'release');
const keyPath = process.env.CRX_KEY_PATH || path.join(root, '.crx-key.pem');

fs.mkdirSync(releaseDir, { recursive: true });

// 1. Create kiwi-proxy.zip from dist/ (Chrome, Ungoogled Chromium, Brave, Edge, Opera, Vivaldi, Arc)
const zipPath = path.join(releaseDir, 'kiwi-proxy.zip');
if (fs.existsSync(zipPath)) fs.unlinkSync(zipPath);
execFileSync('zip', ['-r', '-q', zipPath, '.'], { cwd: distDir });

// 1b. Create Firefox / Gecko MV3 package (Firefox, LibreWolf, Zen, Floorp, Waterfox, Firefox Android)
fs.rmSync(firefoxDistDir, { recursive: true, force: true });
fs.cpSync(distDir, firefoxDistDir, { recursive: true });
const ffManifestPath = path.join(firefoxDistDir, 'manifest.json');
const ffManifest = JSON.parse(fs.readFileSync(ffManifestPath, 'utf8'));
delete ffManifest.minimum_chrome_version;
ffManifest.background = {
  scripts: [ffManifest.background?.service_worker || 'background.js'],
  type: 'module',
};
if (Array.isArray(ffManifest.permissions)) {
  ffManifest.permissions = Array.from(
    new Set(
      ffManifest.permissions.map((p) =>
        p === 'webRequestAuthProvider' ? 'webRequestBlocking' : p
      )
    )
  );
}
ffManifest.browser_specific_settings = {
  gecko: {
    id: 'kiwi-proxy@hongkongkiwi.org',
    strict_min_version: '115.0',
    data_collection_permissions: {
      required: ['none'],
    },
  },
  gecko_android: {
    strict_min_version: '120.0',
  },
};
fs.writeFileSync(ffManifestPath, JSON.stringify(ffManifest, null, 2) + '\n');

const xpiPath = path.join(releaseDir, 'kiwi-proxy-firefox.xpi');
if (fs.existsSync(xpiPath)) fs.unlinkSync(xpiPath);
execFileSync('zip', ['-r', '-q', xpiPath, '.'], { cwd: firefoxDistDir });
fs.rmSync(firefoxDistDir, { recursive: true, force: true });

// 2. Load or generate RSA-2048 private key for CRX3 signing
let privateKeyPem;
if (fs.existsSync(keyPath)) {
  privateKeyPem = fs.readFileSync(keyPath, 'utf8');
} else {
  if (process.env.REQUIRE_CRX_KEY === '1') {
    console.error(
      `ERROR: CRX signing key not found at ${keyPath}. Refusing to generate a random key when REQUIRE_CRX_KEY=1.`
    );
    process.exit(1);
  }
  const { privateKey } = crypto.generateKeyPairSync('rsa', {
    modulusLength: 2048,
    publicKeyEncoding: { type: 'spki', format: 'der' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  });
  privateKeyPem = privateKey;
  fs.writeFileSync(keyPath, privateKeyPem, { mode: 0o600 });
}

const privKeyObj = crypto.createPrivateKey(privateKeyPem);
const pubKeyDer = crypto.createPublicKey(privKeyObj).export({ type: 'spki', format: 'der' });

// Protobuf varint + length-delimited field helpers (minimal CRX3 encoder)
function encodeVarint(value) {
  const bytes = [];
  let v = value >>> 0;
  while (v >= 0x80) {
    bytes.push((v & 0x7f) | 0x80);
    v >>>= 7;
  }
  bytes.push(v);
  return Buffer.from(bytes);
}

function encodeBytesField(fieldNumber, buf) {
  const tag = encodeVarint((fieldNumber << 3) | 2);
  const len = encodeVarint(buf.length);
  return Buffer.concat([tag, len, buf]);
}

// CRX ID = first 16 bytes of SHA-256(pubKeyDer)
const crxId = crypto.createHash('sha256').update(pubKeyDer).digest().subarray(0, 16);
const extId = Array.from(crxId)
  .map((b) => String.fromCharCode(97 + (b >> 4)) + String.fromCharCode(97 + (b & 0x0f)))
  .join('');

const expectedExtId = process.env.EXPECTED_EXT_ID?.trim();
if (expectedExtId && extId !== expectedExtId) {
  console.error(
    `ERROR: Packed CRX extension ID (${extId}) does not match EXPECTED_EXT_ID (${expectedExtId}).`
  );
  process.exit(1);
}

const signedHeaderData = encodeBytesField(1, crxId);
const zipBytes = fs.readFileSync(zipPath);

// Signature over: "CRX3 SignedData\x00" + uint32le(signedHeaderData.length) + signedHeaderData + zipBytes
const signedDataPrefix = Buffer.from('CRX3 SignedData\0', 'ascii');
const signedHeaderLenBuf = Buffer.alloc(4);
signedHeaderLenBuf.writeUInt32LE(signedHeaderData.length, 0);

const signer = crypto.createSign('RSA-SHA256');
signer.update(signedDataPrefix);
signer.update(signedHeaderLenBuf);
signer.update(signedHeaderData);
signer.update(zipBytes);
const signature = signer.sign(privKeyObj);

// AsymmetricKeyProof { public_key = 1, signature = 2 }
const proof = Buffer.concat([
  encodeBytesField(1, pubKeyDer),
  encodeBytesField(2, signature),
]);

// CrxFileHeader { sha256_with_rsa = 2, signed_header_data = 10000 }
const header = Buffer.concat([
  encodeBytesField(2, proof),
  encodeBytesField(10000, signedHeaderData),
]);

const magic = Buffer.from('Cr24', 'ascii');
const versionBuf = Buffer.alloc(4);
versionBuf.writeUInt32LE(3, 0);
const headerLenBuf = Buffer.alloc(4);
headerLenBuf.writeUInt32LE(header.length, 0);

const crxPath = path.join(releaseDir, 'kiwi-proxy.crx');
fs.writeFileSync(crxPath, Buffer.concat([magic, versionBuf, headerLenBuf, header, zipBytes]));

console.log(
  `Packaged:\n  Chromium ZIP:  ${zipPath} (${zipBytes.length} bytes)\n  Chromium CRX3: ${crxPath} (ID: ${extId})\n  Firefox XPI:   ${xpiPath} (${fs.statSync(xpiPath).size} bytes)`
);
