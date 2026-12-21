const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const { createStore } = require('./lib/deviceStore');
const { verifyAdminToken } = require('./admin/lib/auth');
const adminAuthHandler = require('./api/admin/auth');
const adminAccountsHandler = require('./api/admin/accounts');
const adminCheckUsageHandler = require('./api/admin/check-usage');

const PORT = Number(process.env.PORT || 8080);
const PUBLIC_DIR = path.resolve(__dirname, 'public');

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.ttf': 'font/ttf',
  '.ico': 'image/x-icon',
  '.mobileconfig': 'application/x-apple-aspen-config; charset=utf-8'
};

function parseCookies(cookieHeader = '') {
  const out = {};
  for (const part of String(cookieHeader).split(';')) {
    const idx = part.indexOf('=');
    if (idx > 0) {
      out[part.slice(0, idx).trim()] = decodeURIComponent(part.slice(idx + 1).trim());
    }
  }
  return out;
}

function getClientIp(req) {
  const xff = req.headers['x-forwarded-for'];
  if (xff) return String(xff).split(',')[0].trim();
  const realIp = req.headers['x-real-ip'];
  if (realIp) return String(realIp).trim();
  return req.socket?.remoteAddress || 'unknown';
}

function extractToken(req) {
  const header = req.headers['authorization'] || req.headers['x-admin-token'] || req.query?.token || '';
  return String(header).replace(/^Bearer\s+/i, '').trim();
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > 1024 * 1024) {
        reject(new Error('Payload too large'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      if (!raw) return resolve({});
      try {
        resolve(JSON.parse(raw));
      } catch {
        resolve(raw);
      }
    });
    req.on('error', reject);
  });
}

function wrapResponse(res) {
  res.status = (code) => {
    res.statusCode = code;
    return res;
  };
  res.json = (obj) => {
    if (!res.getHeader('Content-Type')) {
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
    }
    res.end(JSON.stringify(obj));
    return res;
  };
  return res;
}

function serveStatic(res, filePath) {
  const resolved = path.resolve(filePath);
  if (!resolved.startsWith(PUBLIC_DIR)) {
    res.statusCode = 403;
    return res.end('Forbidden');
  }
  if (!fs.existsSync(resolved) || fs.statSync(resolved).isDirectory()) {
    res.statusCode = 404;
    return res.end('Not Found');
  }
  const ext = path.extname(resolved).toLowerCase();
  res.setHeader('Content-Type', MIME_TYPES[ext] || 'application/octet-stream');
  if (ext === '.html') {
    res.setHeader('Cache-Control', 'no-cache');
  }
  fs.createReadStream(resolved).pipe(res);
}

function createApp(options = {}) {
  const store = createStore(options.dataDir);

  return async function handleRequest(req, rawRes) {
    const res = wrapResponse(rawRes);
    const parsedUrl = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
    const pathname = parsedUrl.pathname;
    req.query = Object.fromEntries(parsedUrl.searchParams.entries());

    if (pathname === '/healthz') {
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      return res.status(200).json({ ok: true });
    }

    // Download DNS profile (.mobileconfig) + record device
    if (
      pathname === '/Autotron_Locket_DNS.mobileconfig' ||
      pathname === '/Xwuan_DNS.mobileconfig' ||
      pathname === '/api/generate-profile'
    ) {
      const cookies = parseCookies(req.headers.cookie);
      let deviceId = cookies.locket_did;
      if (!deviceId) {
        deviceId = crypto.randomBytes(8).toString('hex');
      }

      const customPlist = await store.buildMobileconfig();
      const ip = getClientIp(req);
      const userAgent = String(req.headers['user-agent'] || '');
      const cfg = await store.getConfig();
      const profileName = cfg.profile_name || 'Autotron_Locket_DNS';

      if (customPlist) {
        await store.recordDownload({ deviceId, ip, userAgent, profileType: 'autotron' });
        res.setHeader('Set-Cookie', `locket_did=${deviceId}; Path=/; Max-Age=31536000; SameSite=Lax`);
        res.setHeader('Content-Type', 'application/x-apple-aspen-config; charset=utf-8');
        res.setHeader('Content-Disposition', `attachment; filename="${profileName}.mobileconfig"`);
        res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
        return res.status(200).end(customPlist);
      }

      // Fallback to static Xwuan_DNS.mobileconfig if DOH_URL is not configured yet
      const fallbackPath = path.join(PUBLIC_DIR, 'Xwuan_DNS.mobileconfig');
      if (fs.existsSync(fallbackPath)) {
        await store.recordDownload({ deviceId, ip, userAgent, profileType: 'xwuan_fallback' });
        res.setHeader('Set-Cookie', `locket_did=${deviceId}; Path=/; Max-Age=31536000; SameSite=Lax`);
        res.setHeader('Content-Type', 'application/x-apple-aspen-config; charset=utf-8');
        res.setHeader('Content-Disposition', 'attachment; filename="Xwuan_DNS.mobileconfig"');
        res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
        return fs.createReadStream(fallbackPath).pipe(res);
      }

      return res.status(503).json({
        success: false,
        error: 'Chưa cấu hình DOH_URL trên server. Vào /admin để thiết lập URL DoH nhà bạn.'
      });
    }

    // Admin APIs
    if (pathname === '/api/admin/auth') {
      if (req.method === 'POST') req.body = await readBody(req);
      return adminAuthHandler(req, res);
    }

    if (pathname === '/api/admin/devices') {
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
      if (!verifyAdminToken(extractToken(req))) {
        return res.status(401).json({ success: false, error: 'Chưa xác thực quyền quản trị viên' });
      }
      if (req.method === 'GET') {
        const stats = await store.listDevices();
        const cfg = await store.getConfig();
        return res.status(200).json({
          success: true,
          ...stats,
          config: {
            doh_url: cfg.doh_url,
            profile_name: cfg.profile_name,
            has_root_ca: cfg.has_root_ca,
            storage_mode: store.useMysql ? 'mysql' : 'file'
          }
        });
      }
      if (req.method === 'DELETE') {
        const clearAll = req.query.all === '1';
        const ok = await store.deleteDevice(req.query.id, clearAll);
        return res.status(ok ? 200 : 404).json({ success: ok });
      }
      return res.status(405).json({ success: false, error: 'Method not allowed' });
    }

    if (pathname === '/api/admin/config') {
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
      if (!verifyAdminToken(extractToken(req))) {
        return res.status(401).json({ success: false, error: 'Chưa xác thực quyền quản trị viên' });
      }
      if (req.method === 'GET') {
        const cfg = await store.getConfig();
        return res.status(200).json({
          success: true,
          config: {
            doh_url: cfg.doh_url,
            profile_name: cfg.profile_name,
            has_root_ca: cfg.has_root_ca
          }
        });
      }
      if (req.method === 'POST' || req.method === 'PUT') {
        const body = await readBody(req);
        const cfg = await store.saveConfig({
          doh_url: body.doh_url,
          profile_name: body.profile_name,
          root_ca_crt: body.root_ca_crt
        });
        return res.status(200).json({
          success: true,
          config: {
            doh_url: cfg.doh_url,
            profile_name: cfg.profile_name,
            has_root_ca: cfg.has_root_ca
          }
        });
      }
      return res.status(405).json({ success: false, error: 'Method not allowed' });
    }

    if (pathname === '/api/admin/accounts') {
      if (req.method === 'PATCH' || req.method === 'DELETE') req.body = await readBody(req);
      return adminAccountsHandler(req, res);
    }

    if (pathname === '/api/admin/check-usage') {
      if (req.method === 'POST') req.body = await readBody(req);
      return adminCheckUsageHandler(req, res);
    }

    // Static routes
    if (pathname === '/' || pathname === '') {
      return serveStatic(res, path.join(PUBLIC_DIR, 'index.html'));
    }
    if (pathname === '/admin') {
      return serveStatic(res, path.join(PUBLIC_DIR, 'admin.html'));
    }

    const candidate = path.join(PUBLIC_DIR, decodeURIComponent(pathname));
    if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
      return serveStatic(res, candidate);
    }
    if (fs.existsSync(`${candidate}.html`)) {
      return serveStatic(res, `${candidate}.html`);
    }

    res.statusCode = 404;
    return res.end('Not Found');
  };
}

if (require.main === module) {
  const server = http.createServer(createApp());
  server.listen(PORT, '0.0.0.0', () => {
    console.log(`Locket Gold DNS Hub listening on http://0.0.0.0:${PORT}`);
  });

  const shutdown = () => {
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 5000).unref();
  };
  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);
}

module.exports = { createApp };
