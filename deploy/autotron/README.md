# Triển khai Locket Gold Hub lên cụm `autotron` (Workspace `ToanNQ`)

Cấu hình chuẩn bị sẵn cho cụm **autotron** (`cluster_id: 2`, workers `10.96.1.125` / `10.96.1.96`, registry `10.96.1.194:5000`, IP public `113.171.153.26`).

---

## Bước 1: Tạo Root CA riêng cho server nhà

Chạy trong Git Bash / WSL / Linux tại thư mục gốc repo:

```bash
mkdir -p deploy/autotron/ca
openssl genrsa -out deploy/autotron/ca/root-ca.key 4096
openssl req -new -x509 \
  -key deploy/autotron/ca/root-ca.key \
  -out deploy/autotron/ca/root-ca.crt \
  -days 3650 \
  -subj "/C=VN/O=Autotron/CN=Autotron Locket Root CA" \
  -extensions v3_ca \
  -addext "basicConstraints=critical,CA:TRUE" \
  -addext "keyUsage=critical,keyCertSign,cRLSign"
```

---

## Bước 2: Build & Push Docker image lên registry nội bộ

```bash
docker build -f proxy/Dockerfile -t 10.96.1.194:5000/locket-proxy:latest .
docker push 10.96.1.194:5000/locket-proxy:latest
```

---

## Bước 3: Deploy `locket-proxy` lên Kubernetes (`autotron`)

```bash
kubectl create namespace locket-proxy --dry-run=client -o yaml | kubectl apply -f -
kubectl -n locket-proxy create secret generic locket-ca-secret \
  --from-file=root-ca.crt=deploy/autotron/ca/root-ca.crt \
  --from-file=root-ca.key=deploy/autotron/ca/root-ca.key \
  --dry-run=client -o yaml | kubectl apply -f -

kubectl apply -f deploy/autotron/k8s-locket-proxy.yaml
kubectl -n locket-proxy get pods,svc
```

*(Request RAM chỉ `64Mi` / limit `256Mi` để phù hợp với cụm `autotron` đang ở trạng thái `tight`.)*

---

## Bước 4: Mở luồng TCP 443 trên pfSense / NPM

- **Dùng từ Internet (4G/Wi-Fi ngoài):**
  - Trên **pfSense**, NAT TCP port **`443` (WAN)** → **`10.96.1.125:30443`** (hoặc `10.96.1.96:30443`).
  - *(Lưu ý: `locket-proxy` cần nhận raw TLS TCP passthrough, **không** đi qua Cloudflare Tunnel hay NPM HTTP proxy host. Nếu muốn giữ port 443 trên NPM `10.96.1.135` cho web khác, chỉ cần kiểm tra xem port 443 WAN đang NAT về đâu.)*
- **Hoặc chỉ dùng nội bộ / VPN về nhà:**
  - Cấu hình `dns-internal` (`10.96.3.254`) rewrite 4 domain bên dưới về `10.96.1.125` (nếu dùng port 443 trực tiếp) hoặc IP máy chạy proxy.

---

## Bước 5: Tạo DNS Rewrite & xuất `.mobileconfig` cho iPhone

1. Tạo một tài khoản/profile NextDNS (hoặc dùng `FLY_PROXY_IP=113.171.153.26` với `nextdns/index.js`), thêm **DNS Rewrites** trỏ về **`113.171.153.26`** cho 4 domain:
   - `firebaseremoteconfig.googleapis.com`
   - `api.revenuecat.com`
   - `us-central1-locket-4252a.cloudfunctions.net`
   - `api.locketcamera.com`
2. Sinh file `.mobileconfig` chứa đúng Root CA mới và DoH URL của bạn:

```bash
node deploy/autotron/generate-autotron-profile.js "https://dns.nextdns.io/<PROFILE_ID>"
```

3. Cài file `deploy/autotron/Autotron_Locket_DNS.mobileconfig` lên iPhone, vào **Cài đặt → Cài đặt chung → Giới thiệu → Cài đặt tin cậy chứng nhận** và bật tin cậy cho **Autotron Locket Root CA**.
