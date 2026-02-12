# Local Development Testing Guide

This guide covers testing the platform in local development mode with hot-reload.

> 📖 For setup instructions, see [README.md](../README.md)

---

## Quick Start (Dev Mode)

### 1. Start Services

Open 3 terminals:

```bash
# Terminal 1: Backend (API)
cd backend && npm run dev
# Runs on http://localhost:3000

# Terminal 2: Dashboard (UI)
cd dashboard && npm run dev
# Runs on http://localhost:5173
```

### 2. Access Dashboard

Open http://localhost:5173

---

## Create Store

### Via Dashboard
1. Click **"+ Create Store"**
2. Enter store name → Click **Create**
3. Wait for status: Provisioning → Ready (~2 min)

### Via API
```bash
curl -X POST http://localhost:3000/api/v1/stores \
  -H "Content-Type: application/json" \
  -d '{"name": "mystore", "type": "woocommerce"}'
```

## Access Store

> 💡 **DNS resolves automatically** via dnsmasq wildcard (`*.local → 127.0.0.1`). No host entries needed.

### In K8s Mode (platform.local)
Stores are accessible immediately via nginx-ingress:
```bash
http://store-<uuid>.local/shop
http://store-<uuid>.local/wp-admin
```

### In Dev Mode (localhost)
```bash
# Port-forward required for direct pod access
./scripts/store-access.sh forward <uuid> 8080
http://store-<uuid>.local:8080
```

### WordPress Admin Credentials
```bash
# Get credentials for a specific store
./scripts/store-access.sh creds <store-id>

# Or manually via kubectl
kubectl get secret store-<store-id>-secrets -n store-<store-id> \
  -o jsonpath='{.data.wordpress-admin-password}' | base64 -d
```
- **Username:** `admin`
- **Admin URL:** `http://store-<store-id>.local/wp-admin`



#### Step 2: Port-forward (Dev mode only - Terminal 3)
```bash
# Using helper script
./scripts/store-access.sh forward <uuid> 8080

# OR manually
kubectl port-forward -n store-<uuid> svc/store-<uuid>-wordpress 8080:80
```

### Step 3: Access URLs
| Page | URL |
|------|-----|
| Shop | http://store-\<uuid\>.local/shop |
| Admin | http://store-\<uuid\>.local/wp-admin |

> **Note**: In K8s mode (platform.local), port-forward is NOT needed - nginx-ingress handles routing.

### Get Admin Credentials
```bash
./scripts/store-access.sh creds <uuid>
```
Displays: Admin URL, Username (`admin`), Password, Shop URL

---

## Platform.local Mode (K8s Ingress)

Access the dashboard via the Kubernetes ingress at `http://platform.local`.

### Prerequisites
- Platform deployed to kind cluster (see README.md)
- Dnsmasq wildcard DNS configured (see README.md)

### Authentication
- **With JWT**: Full access to your stores (copy `urumi_jwt` from localhost localStorage)
- **Without JWT**: Read-only mode, empty dashboard

### Store Access in K8s Mode
Stores are accessible via nginx-ingress (DNS resolves automatically):
```bash
# Access directly — no setup needed
http://store-<uuid>.local/shop
```

---

## Place Test Order (E2E)

WooCommerce stores are auto-configured with:
- ✅ WordPress installed
- ✅ WooCommerce activated
- ✅ Cash on Delivery (COD) enabled
- ✅ Sample product "Test T-Shirt" ($19.99)

### Steps
1. Click **"🛒 Visit Shop"** in store modal
2. Add "Test T-Shirt" to cart
3. Proceed to checkout, fill billing details
4. Select **"Cash on Delivery"** → Click **Place Order**
5. Verify order at `/wp-admin` → WooCommerce → Orders

---

## Delete Store

### Via Dashboard
Click **Delete Store** button in store modal

### Via API
```bash
curl -X DELETE http://localhost:3000/api/v1/stores/<store-id>
```

Delete performs: Helm uninstall → namespace deletion → automatic garbage collection of all child resources (Deployments, Services, PVCs, Secrets, NetworkPolicies, ResourceQuota).

---

## Verify Resources

### Check store exists
```bash
kubectl get namespaces -l urumi.ai/component=store
kubectl get pods -n store-<uuid>
```

### Verify full cleanup after delete
```bash
# Namespace should be gone
kubectl get ns | grep <uuid>
# Expected: no output

# PVC should be gone
kubectl get pvc -A | grep <uuid>
# Expected: no output

# Helm release should be gone
helm list -A | grep <uuid>
# Expected: no output
```

> If any of the above commands return results, the cleanup did not complete fully.

---

## Helper Script Reference

The `scripts/store-access.sh` script provides port-forwarding and credential access for local development.

| Command | Description |
|---------|-------------|
| `./scripts/store-access.sh forward <id> [port]` | Start port-forward (dev mode) |
| `./scripts/store-access.sh creds <id>` | Show WordPress admin credentials |

---

## Troubleshooting

### Store not loading
- Verify dnsmasq is running: `systemctl is-active dnsmasq`
- Test DNS resolution: `getent hosts store-<uuid>.local`
- In dev mode: Verify port-forward is running
- In K8s mode: Check ingress: `kubectl get ingress -n store-<uuid>`

### 404 on shop page
- WordPress redirects to its configured domain
- Verify DNS resolves: `dig store-<uuid>.local`

### Can't reach backend API
- Verify backend is running: `curl http://localhost:3000/health`
- Check logs in Terminal 1

---

## Why Port-Forwarding?

### DNS Resolution

All `*.local` domains resolve to `127.0.0.1` via dnsmasq wildcard DNS. This is a one-time setup — every new store's domain works automatically.

### Why Port-Forwarding (Dev Mode Only)?

Stores run inside Kubernetes as pods with internal ClusterIP services. In dev mode (without nginx-ingress), port-forwarding creates a tunnel to access them.

### In K8s Mode (platform.local)

No port-forwarding needed. Traffic flows: Browser → `store-<uuid>.local:80` → dnsmasq → `127.0.0.1:80` → nginx-ingress → pod

### In Production

Neither is needed because:
- Real DNS records point to the cluster's external IP
- Ingress controller routes traffic directly to pods
- No localhost tunneling required
