import http from 'node:http';
import https from 'node:https';
import { readFileSync, existsSync, statSync } from 'node:fs';
import { join, extname, dirname, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildProject } from './build.mjs';
import { ensureHttpsCert, getLanIpv4Addresses } from './selfSignedCert.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const rootDir = join(__dirname, '..');
const distDir = join(rootDir, 'dist');
const distRoot = resolve(distDir);
const port = Number(process.env.PORT || 5173);
const host = process.env.HOST || '0.0.0.0';
const useHttps = process.env.HTTPS !== 'false' && process.env.HTTP_ONLY !== '1';

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.map': 'application/json; charset=utf-8'
};

function handleStaticRequest(req, res) {
  try {
    const rawPath = (req.url || '/').split('?')[0];
    let decodedPath;
    try {
      decodedPath = decodeURIComponent(rawPath);
    } catch {
      res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Bad Request');
      return;
    }

    const relativeTarget = decodedPath === '/' ? 'index.html' : decodedPath.replace(/^\/+/, '');
    let filePath = resolve(distRoot, relativeTarget);

    if (filePath !== distRoot && !filePath.startsWith(distRoot + sep)) {
      res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Forbidden');
      return;
    }

    if (!existsSync(filePath) || statSync(filePath).isDirectory()) {
      filePath = join(distRoot, 'index.html');
    }

    const ext = extname(filePath).toLowerCase();
    const contentType = MIME_TYPES[ext] || 'application/octet-stream';
    const content = readFileSync(filePath);

    res.writeHead(200, {
      'Content-Type': contentType,
      'Cache-Control': 'no-cache'
    });
    res.end(content);
  } catch (err) {
    res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Internal Server Error: ' + (err?.message || String(err)));
  }
}

function printStartupBanner({ protocol, certInfo }) {
  const lanAddrs = getLanIpv4Addresses();
  const isAllInterfaces = host === '0.0.0.0' || host === '::';

  console.log('');
  console.log(`[ATune Studio] ${protocol.toUpperCase()} Server listening on ${host}:${port}`);
  if (isAllInterfaces || host === '127.0.0.1' || host === 'localhost') {
    console.log(`  Local:           ${protocol}://127.0.0.1:${port}`);
    console.log(`  Localhost:       ${protocol}://localhost:${port}`);
  }
  if (isAllInterfaces) {
    for (const entry of lanAddrs) {
      const label = entry.isPrivateLan ? `LAN (${entry.name})` : `Other (${entry.name})`;
      console.log(`  ${label.padEnd(17)}${protocol}://${entry.address}:${port}`);
    }
  } else if (host !== '127.0.0.1' && host !== 'localhost') {
    console.log(`  Address:         ${protocol}://${host}:${port}`);
  }

  if (certInfo) {
    const status = certInfo.isCustom
      ? '自定义证书'
      : certInfo.generated
        ? '已自动生成自签名 HTTPS 证书'
        : '复用已有自签名 HTTPS 证书';
    console.log(`  Certificate:     ${status} (${certInfo.certPath})`);
    console.log('  提示: 手机/平板通过局域网 HTTPS 首次访问时，请在浏览器安全警告中选择“高级 -> 继续前往”以启用麦克风；');
    console.log(`        若局域网其他设备无法连接，请在 Windows 防火墙放行 TCP ${port} 端口。`);
  }
  console.log('');
}

buildProject();

if (!useHttps) {
  const httpServer = http.createServer(handleStaticRequest);
  httpServer.listen(port, host, () => {
    printStartupBanner({ protocol: 'http', certInfo: null });
  });
} else {
  const certInfo = ensureHttpsCert({
    certDir: join(rootDir, 'certs'),
    certPath: process.env.HTTPS_CERT,
    keyPath: process.env.HTTPS_KEY
  });

  const httpsServer = https.createServer(
    {
      key: certInfo.key,
      cert: certInfo.cert
    },
    handleStaticRequest
  );

  httpsServer.listen(port, host, () => {
    printStartupBanner({ protocol: 'https', certInfo });
  });
}
