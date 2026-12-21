const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const SUPPLEMENTAL_MATCH_DOMAINS = [
  'api.revenuecat.com',
  'revenuecat.com',
  'analytics.revenuecat.com',
  'rc-cdn.revenuecat.com',
  'sdk.revenuecat.com',
  'gateway.revenuecat.com',
  'errors.revenuecat.com',
  'identity.revenuecat.com',
  'customer.revenuecat.com',
  'subscriptions.revenuecat.com',
  'firebaseremoteconfig.googleapis.com',
  'firebaseremoteconfigrealtime.googleapis.com',
  'us-central1-locket-4252a.cloudfunctions.net',
  'api.locketcamera.com'
];

function resolveDataDir() {
  if (process.env.DATA_DIR) {
    fs.mkdirSync(process.env.DATA_DIR, { recursive: true });
    return process.env.DATA_DIR;
  }
  const preferred = '/data';
  try {
    fs.mkdirSync(preferred, { recursive: true });
    fs.accessSync(preferred, fs.constants.W_OK);
    return preferred;
  } catch {
    const fallback = path.resolve(__dirname, '..', 'data');
    fs.mkdirSync(fallback, { recursive: true });
    return fallback;
  }
}

function readJsonSafe(filePath, defaultValue) {
  try {
    if (!fs.existsSync(filePath)) return defaultValue;
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch {
    return defaultValue;
  }
}

function writeJsonSafe(filePath, value) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, JSON.stringify(value, null, 2), 'utf8');
}

function parseDeviceLabel(ua = '') {
  const s = String(ua);
  const iosMatch = s.match(/iPhone.*?OS (\d+[._]\d+(?:[._]\d+)?)/i);
  if (iosMatch) return `iPhone (iOS ${iosMatch[1].replace(/_/g, '.')})`;
  if (/iPhone/i.test(s)) return 'iPhone';

  const ipadMatch = s.match(/iPad.*?OS (\d+[._]\d+(?:[._]\d+)?)/i);
  if (ipadMatch) return `iPad (iPadOS ${ipadMatch[1].replace(/_/g, '.')})`;
  if (/iPad/i.test(s)) return 'iPad';

  if (/CFNetwork|Darwin/i.test(s)) return 'Apple Device (iOS/macOS)';
  if (/Android/i.test(s)) return 'Android';
  if (/Macintosh|Mac OS X/i.test(s)) return 'macOS';
  if (/Windows/i.test(s)) return 'Windows';
  if (/Linux/i.test(s)) return 'Linux';
  return 'Unknown Device';
}

function escapeXml(str = '') {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function extractCertBase64(pem = '') {
  return String(pem)
    .replace(/-----BEGIN CERTIFICATE-----/g, '')
    .replace(/-----END CERTIFICATE-----/g, '')
    .replace(/\s+/g, '');
}

function getDefaultRootCaPem() {
  if (process.env.ROOT_CA_CRT) return process.env.ROOT_CA_CRT;
  const autotronCa = path.resolve(__dirname, '..', 'deploy', 'autotron', 'ca', 'root-ca.crt');
  if (fs.existsSync(autotronCa)) return fs.readFileSync(autotronCa, 'utf8');
  return '';
}

function createStore(customDir) {
  const useMysql = !customDir && Boolean(process.env.DB_HOST);
  let poolPromise = null;

  async function getPool() {
    if (!poolPromise) {
      poolPromise = (async () => {
        const mysql = require('mysql2/promise');
        const pool = mysql.createPool({
          host: process.env.DB_HOST,
          port: Number(process.env.DB_PORT || 3306),
          user: process.env.DB_USER,
          password: process.env.DB_PASSWORD,
          database: process.env.DB_NAME,
          waitForConnections: true,
          connectionLimit: 5,
          charset: 'utf8mb4'
        });

        await pool.query(`
          CREATE TABLE IF NOT EXISTS dns_devices (
            id VARCHAR(64) PRIMARY KEY,
            device_name VARCHAR(128) NOT NULL,
            ip VARCHAR(64) NOT NULL,
            user_agent TEXT,
            profile_type VARCHAR(32) NOT NULL DEFAULT 'autotron',
            download_count INT NOT NULL DEFAULT 1,
            first_seen_at DATETIME(3) NOT NULL,
            last_seen_at DATETIME(3) NOT NULL,
            INDEX idx_last_seen (last_seen_at)
          ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
        `);

        await pool.query(`
          CREATE TABLE IF NOT EXISTS dns_config (
            cfg_key VARCHAR(64) PRIMARY KEY,
            cfg_value MEDIUMTEXT,
            updated_at DATETIME(3) NOT NULL
          ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
        `);

        return pool;
      })();
    }
    return poolPromise;
  }

  const dataDir = useMysql ? null : (customDir || resolveDataDir());
  const devicesFile = dataDir ? path.join(dataDir, 'devices.json') : null;
  const configFile = dataDir ? path.join(dataDir, 'config.json') : null;

  async function getConfig() {
    let saved = {};
    if (useMysql) {
      const pool = await getPool();
      const [rows] = await pool.query('SELECT cfg_key, cfg_value FROM dns_config');
      for (const row of rows) saved[row.cfg_key] = row.cfg_value;
    } else {
      saved = readJsonSafe(configFile, {});
    }

    const dohUrl = (saved.doh_url !== undefined ? saved.doh_url : (process.env.DOH_URL || '')).trim();
    const profileName = (saved.profile_name || process.env.PROFILE_NAME || 'Autotron_Locket_DNS').trim();
    const rootCaCrt = saved.root_ca_crt !== undefined ? saved.root_ca_crt : getDefaultRootCaPem();
    return {
      doh_url: dohUrl,
      profile_name: profileName,
      root_ca_crt: rootCaCrt,
      has_root_ca: Boolean(extractCertBase64(rootCaCrt))
    };
  }

  async function saveConfig(patch = {}) {
    if (useMysql) {
      const pool = await getPool();
      const now = new Date();
      const pairs = [];
      if (patch.doh_url !== undefined) pairs.push(['doh_url', String(patch.doh_url).trim()]);
      if (patch.profile_name !== undefined) pairs.push(['profile_name', String(patch.profile_name).trim() || 'Autotron_Locket_DNS']);
      if (patch.root_ca_crt !== undefined) pairs.push(['root_ca_crt', String(patch.root_ca_crt).trim()]);
      for (const [k, v] of pairs) {
        await pool.query(
          'INSERT INTO dns_config (cfg_key, cfg_value, updated_at) VALUES (?, ?, ?) ON DUPLICATE KEY UPDATE cfg_value = VALUES(cfg_value), updated_at = VALUES(updated_at)',
          [k, v, now]
        );
      }
      return getConfig();
    }

    const current = readJsonSafe(configFile, {});
    const next = { ...current };
    if (patch.doh_url !== undefined) next.doh_url = String(patch.doh_url).trim();
    if (patch.profile_name !== undefined) next.profile_name = String(patch.profile_name).trim() || 'Autotron_Locket_DNS';
    if (patch.root_ca_crt !== undefined) next.root_ca_crt = String(patch.root_ca_crt).trim();
    next.updated_at = new Date().toISOString();
    writeJsonSafe(configFile, next);
    return getConfig();
  }

  async function recordDownload({ deviceId, ip, userAgent, profileType }) {
    const key = deviceId || crypto.createHash('sha256').update(`${ip}|${userAgent}`).digest('hex').slice(0, 16);
    const label = parseDeviceLabel(userAgent);
    const pType = profileType || 'autotron';
    const clientIp = ip || 'unknown';
    const ua = userAgent || '';

    if (useMysql) {
      const pool = await getPool();
      const now = new Date();
      await pool.query(
        `INSERT INTO dns_devices (id, device_name, ip, user_agent, profile_type, download_count, first_seen_at, last_seen_at)
         VALUES (?, ?, ?, ?, ?, 1, ?, ?)
         ON DUPLICATE KEY UPDATE
           download_count = download_count + 1,
           last_seen_at = VALUES(last_seen_at),
           ip = VALUES(ip),
           user_agent = VALUES(user_agent),
           device_name = VALUES(device_name),
           profile_type = VALUES(profile_type)`,
        [key, label, clientIp, ua, pType, now, now]
      );
      return { deviceKey: key };
    }

    const db = readJsonSafe(devicesFile, { devices: {}, total_downloads: 0 });
    const now = new Date().toISOString();
    const existing = db.devices[key];
    if (existing) {
      existing.download_count += 1;
      existing.last_seen_at = now;
      existing.ip = clientIp;
      existing.user_agent = ua;
      existing.device_name = label;
      existing.profile_type = pType;
    } else {
      db.devices[key] = {
        id: key,
        device_name: label,
        ip: clientIp,
        user_agent: ua,
        profile_type: pType,
        download_count: 1,
        first_seen_at: now,
        last_seen_at: now
      };
    }

    db.total_downloads = (db.total_downloads || 0) + 1;
    writeJsonSafe(devicesFile, db);
    return { device: db.devices[key], deviceKey: key };
  }

  async function listDevices() {
    if (useMysql) {
      const pool = await getPool();
      const [rows] = await pool.query(
        'SELECT id, device_name, ip, user_agent, profile_type, download_count, first_seen_at, last_seen_at FROM dns_devices ORDER BY last_seen_at DESC'
      );
      const totalDownloads = rows.reduce((sum, r) => sum + Number(r.download_count || 1), 0);
      const todayPrefix = new Date().toISOString().slice(0, 10);
      const todayDevices = rows.filter((r) => {
        const dt = r.last_seen_at instanceof Date ? r.last_seen_at.toISOString() : String(r.last_seen_at || '');
        return dt.startsWith(todayPrefix);
      }).length;
      return {
        total_devices: rows.length,
        total_downloads: totalDownloads,
        today_devices: todayDevices,
        devices: rows
      };
    }

    const db = readJsonSafe(devicesFile, { devices: {}, total_downloads: 0 });
    const list = Object.values(db.devices || {}).sort((a, b) =>
      String(b.last_seen_at || '').localeCompare(String(a.last_seen_at || ''))
    );
    const todayPrefix = new Date().toISOString().slice(0, 10);
    const todayDownloads = list.filter((d) => String(d.last_seen_at || '').startsWith(todayPrefix)).length;
    return {
      total_devices: list.length,
      total_downloads: db.total_downloads || list.reduce((sum, d) => sum + (d.download_count || 1), 0),
      today_devices: todayDownloads,
      devices: list
    };
  }

  async function deleteDevice(id, clearAll = false) {
    if (useMysql) {
      const pool = await getPool();
      if (clearAll) {
        await pool.query('TRUNCATE TABLE dns_devices');
        return true;
      }
      if (!id) return false;
      const [result] = await pool.query('DELETE FROM dns_devices WHERE id = ?', [id]);
      return result.affectedRows > 0;
    }

    const db = readJsonSafe(devicesFile, { devices: {}, total_downloads: 0 });
    if (clearAll) {
      writeJsonSafe(devicesFile, { devices: {}, total_downloads: 0 });
      return true;
    }
    if (!id || !db.devices[id]) return false;
    delete db.devices[id];
    writeJsonSafe(devicesFile, db);
    return true;
  }

  async function buildMobileconfig() {
    const cfg = await getConfig();
    if (!cfg.doh_url) return null;

    const caB64 = extractCertBase64(cfg.root_ca_crt);
    const domainsXml = SUPPLEMENTAL_MATCH_DOMAINS
      .map((d) => `\t\t\t\t\t<string>${escapeXml(d)}</string>`)
      .join('\n');

    const caPayload = caB64 ? `\t\t<dict>
\t\t\t<key>PayloadCertificateFileName</key>
\t\t\t<string>autotron-locket-ca.crt</string>
\t\t\t<key>PayloadContent</key>
\t\t\t<data>${caB64}</data>
\t\t\t<key>PayloadDescription</key>
\t\t\t<string>Sau khi cai ho so, vao Cai dat &gt; Cai dat chung &gt; Gioi thieu &gt; Cai dat tin cay chung nhan va bat tin cay.</string>
\t\t\t<key>PayloadDisplayName</key>
\t\t\t<string>Autotron Locket Root CA</string>
\t\t\t<key>PayloadIdentifier</key>
\t\t\t<string>vn.autotron.locket.ca</string>
\t\t\t<key>PayloadType</key>
\t\t\t<string>com.apple.security.root</string>
\t\t\t<key>PayloadUUID</key>
\t\t\t<string>8A1F867A-0C0E-4813-A3B0-802F3A154101</string>
\t\t\t<key>PayloadVersion</key>
\t\t\t<integer>1</integer>
\t\t</dict>\n` : '';

    return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
\t<key>PayloadContent</key>
\t<array>
${caPayload}\t\t<dict>
\t\t\t<key>DNSSettings</key>
\t\t\t<dict>
\t\t\t\t<key>DNSProtocol</key>
\t\t\t\t<string>HTTPS</string>
\t\t\t\t<key>ServerURL</key>
\t\t\t\t<string>${escapeXml(cfg.doh_url)}</string>
\t\t\t\t<key>SupplementalMatchDomains</key>
\t\t\t\t<array>
${domainsXml}
\t\t\t\t</array>
\t\t\t</dict>
\t\t\t<key>PayloadDescription</key>
\t\t\t<string>Autotron DoH Resolver for Locket Gold</string>
\t\t\t<key>PayloadDisplayName</key>
\t\t\t<string>${escapeXml(cfg.profile_name)}</string>
\t\t\t<key>PayloadIdentifier</key>
\t\t\t<string>vn.autotron.locket.dns</string>
\t\t\t<key>PayloadType</key>
\t\t\t<string>com.apple.dnsSettings.managed</string>
\t\t\t<key>PayloadUUID</key>
\t\t\t<string>5E89F023-7A3E-4B0E-A1CD-802F3A154102</string>
\t\t\t<key>PayloadVersion</key>
\t\t\t<integer>1</integer>
\t\t</dict>
\t</array>
\t<key>PayloadDescription</key>
\t<string>Autotron Locket Gold DNS Profile</string>
\t<key>PayloadDisplayName</key>
\t<string>${escapeXml(cfg.profile_name)}</string>
\t<key>PayloadIdentifier</key>
\t<string>vn.autotron.locket.profile</string>
\t<key>PayloadRemovalDisallowed</key>
\t<false/>
\t<key>PayloadType</key>
\t<string>Configuration</string>
\t<key>PayloadUUID</key>
\t<string>A4D91710-8C45-4A2B-9E12-802F3A154100</string>
\t<key>PayloadVersion</key>
\t<integer>1</integer>
</dict>
</plist>
`;
  }

  return {
    dataDir,
    useMysql,
    getConfig,
    saveConfig,
    recordDownload,
    listDevices,
    deleteDevice,
    buildMobileconfig
  };
}

module.exports = {
  createStore,
  parseDeviceLabel,
  SUPPLEMENTAL_MATCH_DOMAINS
};
