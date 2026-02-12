# Store Provisioning Platform

## Overview

Kubernetes-native multi-tenant WooCommerce store provisioning platform. Creates isolated store instances with dedicated namespaces, databases, and ingress routes. Manages full lifecycle (create, monitor, delete) via REST API and dashboard. Uses Helm for templated deployments with environment-specific values.

**Currently implemented:** WooCommerce. MedusaJS can be added by introducing a second Helm chart and selecting it at provisioning time.

> 📖 **Docs:** [Architecture Overview](docs/OVERVIEW.md) | [Testing Guide](docs/TESTING.md)



## Local Domain Approach

Stores are exposed via nginx-ingress with stable URLs using the pattern `store-<uuid>.local`.

| Component | Domain | Configuration |
|-----------|--------|---------------|
| Platform Dashboard | `platform.local` | Wildcard DNS via dnsmasq |
| Each Store | `store-<uuid>.local` | Automatic (wildcard `*.local`) |

For production, domains are configured via `global.baseDomain` in Helm values (e.g., `store-<uuid>.example.com`).

## Local Setup

### Prerequisites
- Docker
- kind (Kubernetes in Docker)
- kubectl
- Helm 3.x

### Steps

```bash
# 1. Create cluster [First Time Only]
kind create cluster --name urumi-stores --config infra/kind/cluster-config.yaml

# 2. Install ingress controller [First Time Only]
kubectl apply -f https://raw.githubusercontent.com/kubernetes/ingress-nginx/main/deploy/static/provider/kind/deploy.yaml
kubectl wait --namespace ingress-nginx \
  --for=condition=ready pod \
  --selector=app.kubernetes.io/component=controller \
  --timeout=90s

# 3. Build and load images[After Code Changes]
docker build --no-cache -f backend/Dockerfile.k8s -t urumi/backend:latest .
docker build --no-cache -t urumi/dashboard:latest ./dashboard
docker build --no-cache -t urumi/store:latest ./helm/store/docker
kind load docker-image urumi/backend:latest --name urumi-stores
kind load docker-image urumi/dashboard:latest --name urumi-stores
kind load docker-image urumi/store:latest --name urumi-stores

# 4. Deploy platform [First Time / After Changes]
kubectl create namespace platform  # First time only
helm upgrade --install platform ./helm/platform \
  --namespace platform \
  -f ./helm/platform/values-local.yaml

# 5. Configure DNS [First Time Only]
sudo apt-get install -y dnsmasq
sudo bash -c 'echo "address=/.local/127.0.0.1" > /etc/dnsmasq.d/urumi-local.conf'
sudo bash -c 'mkdir -p /etc/systemd/resolved.conf.d && cat > /etc/systemd/resolved.conf.d/dnsmasq.conf << EOF
[Resolve]
DNS=127.0.0.1
Domains=~local
MulticastDNS=no
EOF'
sudo sed -i 's/^hosts:.*$/hosts:          files dns/' /etc/nsswitch.conf
sudo systemctl restart dnsmasq systemd-resolved
```

### Rebuild & Redeploy (After Code Changes)

```bash
# Rebuild only what changed (use --no-cache to ensure fresh layers)
docker build --no-cache -f backend/Dockerfile.k8s -t urumi/backend:latest .
docker build --no-cache -t urumi/dashboard:latest ./dashboard

# Load into kind
kind load docker-image urumi/backend:latest --name urumi-stores
kind load docker-image urumi/dashboard:latest --name urumi-stores

# Restart pods to pick up new images
kubectl rollout restart deployment platform-backend platform-dashboard -n platform

# Watch pods come up
kubectl get pods -n platform -w
```

### Access Dashboard
Open [http://platform.local](http://platform.local)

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

---

## Production-like Setup (k3s)

### High-level Steps

```bash
# 1. Install k3s on VPS
curl -sfL https://get.k3s.io | sh -

# 2. Deploy platform using SAME Helm charts
helm upgrade --install platform ./helm/platform \
  --namespace platform \
  -f ./helm/platform/values-prod.yaml
```

### What Changes via Helm Values Only

| Aspect | Local | Production |
|--------|-------|------------|
| `ingress.host` | `platform.local` | `stores.example.com` |
| `ingress.tls.enabled` | `false` | `true` |
| `resources.requests` | `128Mi` | `512Mi` |
| `replicas` | `1` | `2` |
| StorageClass | `standard` (local-path) | Longhorn/OpenEBS |

No code changes required. Same charts, different values files.

---

## Upgrades & Rollback

### Upgrade Store Versions

```bash
# Upgrade WordPress version via Helm values
helm upgrade store-<uuid> ./helm/store \
  --namespace store-<uuid> \
  --set wordpress.image.tag=6.4 \
  --reuse-values
```

### Helm Rollback

```bash
# View history
helm history store-<uuid> -n store-<uuid>

# Rollback to previous
helm rollback store-<uuid> -n store-<uuid>
```

**Note:** Database data (PVCs) is NOT rolled back. Take backups before major upgrades.
