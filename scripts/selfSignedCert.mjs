import crypto from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import { join } from 'node:path';

const ATUNE_CERT_CN = 'ATune Studio Local';
const RENEW_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;

function isPrivateRfc1918(ip) {
  const parts = ip.split('.').map(Number);
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
    return false;
  }
  const [a, b] = parts;
  if (a === 10) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  return false;
}

/**
 * Enumerates non-internal IPv4 addresses, sorting real private LAN interfaces first.
 */
export function getLanIpv4Addresses() {
  const interfaces = os.networkInterfaces();
  const results = [];

  for (const [name, addrs] of Object.entries(interfaces)) {
    if (!addrs) continue;
    for (const info of addrs) {
      if (info.family !== 'IPv4' || info.internal) continue;
      const mac = info.mac || '00:00:00:00:00:00';
      const isPrivateLan = isPrivateRfc1918(info.address) && mac !== '00:00:00:00:00:00';
      results.push({
        name,
        address: info.address,
        mac,
        isPrivateLan
      });
    }
  }

  results.sort((a, b) => {
    if (a.isPrivateLan !== b.isPrivateLan) {
      return a.isPrivateLan ? -1 : 1;
    }
    return a.name.localeCompare(b.name) || a.address.localeCompare(b.address);
  });

  return results;
}

// --- Minimal ASN.1 DER encoding helpers for X.509 v3 ---

function encodeDerLength(len) {
  if (len < 0x80) {
    return Buffer.from([len]);
  }
  const bytes = [];
  let n = len;
  while (n > 0) {
    bytes.unshift(n & 0xff);
    n >>= 8;
  }
  return Buffer.from([0x80 | bytes.length, ...bytes]);
}

function derTag(tag, content) {
  const body = Buffer.isBuffer(content) ? content : Buffer.concat(content);
  return Buffer.concat([Buffer.from([tag]), encodeDerLength(body.length), body]);
}

function derSequence(items) {
  return derTag(0x30, items);
}

function derSet(items) {
  return derTag(0x31, items);
}

function derIntegerBytes(rawBytes) {
  let bytes = Buffer.from(rawBytes);
  while (bytes.length > 1 && bytes[0] === 0x00 && (bytes[1] & 0x80) === 0) {
    bytes = bytes.subarray(1);
  }
  if ((bytes[0] & 0x80) !== 0) {
    bytes = Buffer.concat([Buffer.from([0x00]), bytes]);
  }
  return derTag(0x02, bytes);
}

function derSmallInt(val) {
  return derTag(0x02, Buffer.from([val]));
}

function derBitString(bytes, unusedBits = 0) {
  return derTag(0x03, Buffer.concat([Buffer.from([unusedBits]), bytes]));
}

function derOctetString(bytes) {
  return derTag(0x04, bytes);
}

function derNull() {
  return Buffer.from([0x05, 0x00]);
}

function derOid(oidStr) {
  const parts = oidStr.split('.').map(Number);
  const out = [parts[0] * 40 + parts[1]];
  for (let i = 2; i < parts.length; i++) {
    let val = parts[i];
    if (val === 0) {
      out.push(0);
      continue;
    }
    const enc = [];
    while (val > 0) {
      enc.unshift(val & 0x7f);
      val >>>= 7;
    }
    for (let j = 0; j < enc.length - 1; j++) {
      enc[j] |= 0x80;
    }
    out.push(...enc);
  }
  return derTag(0x06, Buffer.from(out));
}

function derUtf8String(str) {
  return derTag(0x0c, Buffer.from(str, 'utf8'));
}

function derBoolean(val) {
  return derTag(0x01, Buffer.from([val ? 0xff : 0x00]));
}

function derTime(date) {
  const year = date.getUTCFullYear();
  const pad2 = (n) => String(n).padStart(2, '0');
  const rest =
    pad2(date.getUTCMonth() + 1) +
    pad2(date.getUTCDate()) +
    pad2(date.getUTCHours()) +
    pad2(date.getUTCMinutes()) +
    pad2(date.getUTCSeconds()) +
    'Z';
  if (year >= 1950 && year <= 2049) {
    return derTag(0x17, Buffer.from(pad2(year % 100) + rest, 'ascii'));
  }
  return derTag(0x18, Buffer.from(String(year).padStart(4, '0') + rest, 'ascii'));
}

function derExplicit(index, inner) {
  return derTag(0xa0 | index, inner);
}

function derRdn(oid, value) {
  return derSet([derSequence([derOid(oid), derUtf8String(value)])]);
}

function ipv4ToBuffer(ip) {
  return Buffer.from(ip.split('.').map(Number));
}

function ipv6ToBuffer(ip) {
  // Expand compressed IPv6 (e.g. '::1') into 16 bytes
  const [head, tail] = ip.split('::');
  const headParts = head ? head.split(':').filter(Boolean) : [];
  const tailParts = tail !== undefined && tail !== '' ? tail.split(':').filter(Boolean) : [];
  const missing = 8 - (headParts.length + tailParts.length);
  const full = [
    ...headParts,
    ...Array(Math.max(0, missing)).fill('0'),
    ...tailParts
  ];
  const buf = Buffer.alloc(16);
  for (let i = 0; i < 8; i++) {
    const val = parseInt(full[i] || '0', 16);
    buf.writeUInt16BE(val, i * 2);
  }
  return buf;
}

function ipToBuffer(ip) {
  return ip.includes(':') ? ipv6ToBuffer(ip) : ipv4ToBuffer(ip);
}

function derExtension(oid, critical, valueDer) {
  const parts = [derOid(oid)];
  if (critical) {
    parts.push(derBoolean(true));
  }
  parts.push(derOctetString(valueDer));
  return derSequence(parts);
}

function wrapPem(label, derBuffer) {
  const b64 = derBuffer.toString('base64');
  const lines = b64.match(/.{1,64}/g) || [];
  return `-----BEGIN ${label}-----\n${lines.join('\n')}\n-----END ${label}-----\n`;
}

function generateSelfSignedCert({ dnsNames, ipAddresses }) {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', {
    modulusLength: 2048
  });

  // sha256WithRSAEncryption: 1.2.840.113549.1.1.11
  const sigAlg = derSequence([derOid('1.2.840.113549.1.1.11'), derNull()]);

  const serialBytes = crypto.randomBytes(16);
  serialBytes[0] &= 0x7f;
  if (serialBytes[0] === 0) serialBytes[0] = 0x01;

  const name = derSequence([
    derRdn('2.5.4.10', 'ATune Studio'),
    derRdn('2.5.4.3', ATUNE_CERT_CN)
  ]);

  const nowMs = Date.now();
  const notBefore = new Date(nowMs - 5 * 60 * 1000);
  const notAfter = new Date(nowMs + 365 * 24 * 60 * 60 * 1000);
  const validity = derSequence([derTime(notBefore), derTime(notAfter)]);

  const spkiDer = publicKey.export({ type: 'spki', format: 'der' });

  const sanEntries = [
    ...dnsNames.map((dns) => derTag(0x82, Buffer.from(dns, 'ascii'))),
    ...ipAddresses.map((ip) => derTag(0x87, ipToBuffer(ip)))
  ];

  const extensions = derSequence([
    // basicConstraints (2.5.29.19): CA:FALSE
    derExtension('2.5.29.19', true, derSequence([])),
    // keyUsage (2.5.29.15): digitalSignature (bit 0) + keyEncipherment (bit 2) => 0xa0, 5 unused bits
    derExtension('2.5.29.15', true, derBitString(Buffer.from([0xa0]), 5)),
    // extKeyUsage (2.5.29.37): id-kp-serverAuth (1.3.6.1.5.5.7.3.1)
    derExtension('2.5.29.37', false, derSequence([derOid('1.3.6.1.5.5.7.3.1')])),
    // subjectAltName (2.5.29.17)
    derExtension('2.5.29.17', false, derSequence(sanEntries))
  ]);

  const tbsCertificate = derSequence([
    derExplicit(0, derSmallInt(2)), // v3
    derIntegerBytes(serialBytes),
    sigAlg,
    name, // issuer
    validity,
    name, // subject
    spkiDer,
    derExplicit(3, extensions)
  ]);

  const signature = crypto.sign('sha256', tbsCertificate, privateKey);
  const certDer = derSequence([tbsCertificate, sigAlg, derBitString(signature, 0)]);

  const certPem = wrapPem('CERTIFICATE', certDer);
  const keyPem = privateKey.export({ type: 'pkcs8', format: 'pem' });

  const x509 = new crypto.X509Certificate(certPem);
  if (!x509.verify(x509.publicKey)) {
    throw new Error('Generated self-signed certificate failed self-verification');
  }

  return { certPem, keyPem };
}

function certCoversRequirements(x509, dnsNames, ipAddresses) {
  const validToMs = Date.parse(x509.validTo);
  if (!Number.isFinite(validToMs) || validToMs <= Date.now() + RENEW_WINDOW_MS) {
    return false;
  }
  const san = x509.subjectAltName || '';
  const sanTokens = new Set(san.split(',').map((s) => s.trim()));
  for (const dns of dnsNames) {
    if (!sanTokens.has(`DNS:${dns}`)) return false;
  }
  for (const ip of ipAddresses) {
    const matched =
      sanTokens.has(`IP Address:${ip}`) ||
      (ip === '::1' && sanTokens.has('IP Address:0:0:0:0:0:0:0:1'));
    if (!matched) return false;
  }
  return true;
}

/**
 * Ensures an HTTPS cert/key pair is available.
 * Reuses custom certs or valid cached ATune certs; otherwise generates one with SANs for localhost + LAN IPs.
 */
export function ensureHttpsCert({ certDir, certPath, keyPath, extraIps = [] } = {}) {
  if (certPath || keyPath) {
    if (!certPath || !keyPath) {
      throw new Error('Both HTTPS_CERT and HTTPS_KEY must be provided together');
    }
    const cert = readFileSync(certPath, 'utf8');
    const key = readFileSync(keyPath, 'utf8');
    return { cert, key, certPath, keyPath, isCustom: true, generated: false };
  }

  if (!certDir) {
    throw new Error('certDir is required when certPath/keyPath are not provided');
  }

  const defaultCertPath = join(certDir, 'cert.pem');
  const defaultKeyPath = join(certDir, 'key.pem');

  const lanIps = getLanIpv4Addresses().map((entry) => entry.address);
  const dnsNames = ['localhost'];
  const ipAddresses = Array.from(new Set(['127.0.0.1', '::1', ...lanIps, ...extraIps]));

  if (existsSync(defaultCertPath) && existsSync(defaultKeyPath)) {
    try {
      const cert = readFileSync(defaultCertPath, 'utf8');
      const key = readFileSync(defaultKeyPath, 'utf8');
      const x509 = new crypto.X509Certificate(cert);
      if (!x509.subject.includes(`CN=${ATUNE_CERT_CN}`)) {
        return {
          cert,
          key,
          certPath: defaultCertPath,
          keyPath: defaultKeyPath,
          isCustom: true,
          generated: false
        };
      }
      if (certCoversRequirements(x509, dnsNames, ipAddresses)) {
        return {
          cert,
          key,
          certPath: defaultCertPath,
          keyPath: defaultKeyPath,
          isCustom: false,
          generated: false
        };
      }
    } catch {
      // Regenerate if existing cached files are corrupted/unreadable
    }
  }

  mkdirSync(certDir, { recursive: true });
  const { certPem, keyPem } = generateSelfSignedCert({ dnsNames, ipAddresses });
  writeFileSync(defaultCertPath, certPem, 'utf8');
  writeFileSync(defaultKeyPath, keyPem, 'utf8');

  return {
    cert: certPem,
    key: keyPem,
    certPath: defaultCertPath,
    keyPath: defaultKeyPath,
    isCustom: false,
    generated: true
  };
}
