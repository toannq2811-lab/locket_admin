const fs = require('fs');
const path = require('path');

const DOH_URL = process.env.DOH_URL || process.argv[2] || 'https://dns.nextdns.io/REPLACE_WITH_NEXTDNS_ID';
const CA_CERT_PATH = process.env.CA_CERT_PATH || path.resolve(__dirname, 'ca/root-ca.crt');
const OUT_PATH = path.resolve(__dirname, 'Autotron_Locket_DNS.mobileconfig');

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

if (!fs.existsSync(CA_CERT_PATH)) {
  console.error(`Missing Root CA certificate at: ${CA_CERT_PATH}`);
  console.error('Generate one first (see deploy/autotron/README.md).');
  process.exit(1);
}

const rawCert = fs.readFileSync(CA_CERT_PATH, 'utf8');
const caB64 = rawCert
  .replace(/-----BEGIN CERTIFICATE-----/, '')
  .replace(/-----END CERTIFICATE-----/, '')
  .replace(/\s+/g, '');

const domainsXml = SUPPLEMENTAL_MATCH_DOMAINS
  .map((d) => `\t\t\t\t\t<string>${d}</string>`)
  .join('\n');

const plist = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
	<key>PayloadContent</key>
	<array>
		<dict>
			<key>PayloadCertificateFileName</key>
			<string>autotron-locket-ca.crt</string>
			<key>PayloadContent</key>
			<data>${caB64}</data>
			<key>PayloadDescription</key>
			<string>Sau khi cai ho so, vao Cai dat > Cai dat chung > Gioi thieu > Cai dat tin cay chung nhan va bat tin cay.</string>
			<key>PayloadDisplayName</key>
			<string>Autotron Locket Root CA</string>
			<key>PayloadIdentifier</key>
			<string>vn.autotron.locket.ca</string>
			<key>PayloadType</key>
			<string>com.apple.security.root</string>
			<key>PayloadUUID</key>
			<string>8A1F867A-0C0E-4813-A3B0-802F3A154101</string>
			<key>PayloadVersion</key>
			<integer>1</integer>
		</dict>
		<dict>
			<key>DNSSettings</key>
			<dict>
				<key>DNSProtocol</key>
				<string>HTTPS</string>
				<key>ServerURL</key>
				<string>${DOH_URL}</string>
				<key>SupplementalMatchDomains</key>
				<array>
${domainsXml}
				</array>
			</dict>
			<key>PayloadDescription</key>
			<string>Autotron DoH Resolver for Locket Gold</string>
			<key>PayloadDisplayName</key>
			<string>Autotron Locket DNS</string>
			<key>PayloadIdentifier</key>
			<string>vn.autotron.locket.dns</string>
			<key>PayloadType</key>
			<string>com.apple.dnsSettings.managed</string>
			<key>PayloadUUID</key>
			<string>5E89F023-7A3E-4B0E-A1CD-802F3A154102</string>
			<key>PayloadVersion</key>
			<integer>1</integer>
		</dict>
	</array>
	<key>PayloadDescription</key>
	<string>Autotron Locket Gold DNS + Root CA Profile</string>
	<key>PayloadDisplayName</key>
	<string>Autotron_Locket_DNS</string>
	<key>PayloadIdentifier</key>
	<string>vn.autotron.locket.profile</string>
	<key>PayloadRemovalDisallowed</key>
	<false/>
	<key>PayloadType</key>
	<string>Configuration</string>
	<key>PayloadUUID</key>
	<string>A4D91710-8C45-4A2B-9E12-802F3A154100</string>
	<key>PayloadVersion</key>
	<integer>1</integer>
</dict>
</plist>
`;

fs.writeFileSync(OUT_PATH, plist, 'utf8');
console.log(`Generated: ${OUT_PATH}`);
console.log(`DoH URL:   ${DOH_URL}`);
