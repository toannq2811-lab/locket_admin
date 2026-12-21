const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { createApp } = require('../server');
const { generateAdminToken } = require('../admin/lib/auth');

function startTestServer(dataDir) {
  return new Promise((resolve) => {
    const server = http.createServer(createApp({ dataDir }));
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolve({ server, baseUrl: `http://127.0.0.1:${addr.port}` });
    });
  });
}

test('server serves index, tracks mobileconfig downloads, and protects admin devices API', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'locket-dns-test-'));
  const { server, baseUrl } = await startTestServer(tmpDir);

  try {
    // 1. Health & Index
    const homeRes = await fetch(`${baseUrl}/`);
    assert.equal(homeRes.status, 200);
    const homeHtml = await homeRes.text();
    assert.ok(homeHtml.includes('Xwuan_DNS'));

    // 2. Admin devices requires auth
    const unauthRes = await fetch(`${baseUrl}/api/admin/devices`);
    assert.equal(unauthRes.status, 401);

    const token = generateAdminToken(false);

    // 3. Configure DoH URL + Root CA via admin API
    const cfgRes = await fetch(`${baseUrl}/api/admin/config`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${token}`
      },
      body: JSON.stringify({
        doh_url: 'https://mydns.autotron.vn/dns-query',
        profile_name: 'Autotron_Locket_Test',
        root_ca_crt: '-----BEGIN CERTIFICATE-----\nMIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8A\n-----END CERTIFICATE-----'
      })
    });
    assert.equal(cfgRes.status, 200);
    const cfgJson = await cfgRes.json();
    assert.equal(cfgJson.config.doh_url, 'https://mydns.autotron.vn/dns-query');
    assert.equal(cfgJson.config.has_root_ca, true);

    // 4. Download mobileconfig as iPhone
    const dlRes = await fetch(`${baseUrl}/Xwuan_DNS.mobileconfig`, {
      headers: {
        'User-Agent': 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X)',
        'X-Forwarded-For': '14.177.10.20'
      }
    });
    assert.equal(dlRes.status, 200);
    assert.match(dlRes.headers.get('content-type'), /application\/x-apple-aspen-config/);
    const plist = await dlRes.text();
    assert.ok(plist.includes('https://mydns.autotron.vn/dns-query'));
    assert.ok(plist.includes('com.apple.security.root'));
    assert.ok(plist.includes('api.revenuecat.com'));

    // 5. Verify device count in admin API
    const devRes = await fetch(`${baseUrl}/api/admin/devices`, {
      headers: { 'Authorization': `Bearer ${token}` }
    });
    assert.equal(devRes.status, 200);
    const devJson = await devRes.json();
    assert.equal(devJson.total_devices, 1);
    assert.equal(devJson.total_downloads, 1);
    assert.equal(devJson.devices[0].device_name, 'iPhone (iOS 18.1)');
    assert.equal(devJson.devices[0].ip, '14.177.10.20');
  } finally {
    await new Promise((r) => server.close(r));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
