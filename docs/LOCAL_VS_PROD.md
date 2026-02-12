# Local vs Production Environment

This document outlines the differences between local development and production deployments.

---

## Quick Reference

| Aspect | Local (Dev) | Local (K8s) | Production |
|--------|-------------|-------------|------------|
| **Access URL** | localhost:5173 | platform.local | platform.example.com |
| **Backend** | Node.js direct | K8s pod | K8s pod + LB |
| **Stores** | K8s namespace | K8s namespace | K8s namespace |
| **Database** | MariaDB per store | MariaDB per store | Managed DB (RDS) |
| **Ingress** | Port-forward | nginx-ingress | Cloud LB + nginx |
| **DNS** | dnsmasq wildcard (`*.local`) | dnsmasq wildcard (`*.local`) | Real DNS |
| **TLS** | None (HTTP) | None (HTTP) | Let's Encrypt |

---

## 1. Local Development Mode

Run services locally with hot-reload:

```bash
# Terminal 1: Backend
cd backend && npm run dev    # http://localhost:3000

# Terminal 2: Dashboard
cd dashboard && npm run dev  # http://localhost:5173
```

### Store Access

```bash
# Port-forward for store access (dev mode only)
./scripts/store-access.sh forward <uuid> 8080

# Access (DNS resolves automatically via dnsmasq)
http://store-<uuid>.local:8080
```

---

## 2. Local K8s Mode (platform.local)

Full K8s deployment in kind cluster:

```bash
# DNS resolves automatically via dnsmasq wildcard
# Access dashboard
http://platform.local
```

### Key Differences from Dev Mode

| Feature | Dev Mode | K8s Mode |
|---------|----------|----------|
| Backend changes | Instant (nodemon) | Rebuild image required |
| Port-forward | Required for stores | Not needed (ingress) |
| Auth state | localStorage | Copy JWT between modes |
| Store access | store-<uuid>.local:8080 | store-<uuid>.local |

---

## 3. Production Environment

### Prerequisites

- Kubernetes cluster (EKS, GKE, AKS)
- Domain with DNS control
- TLS certificates (cert-manager recommended)
- Managed database (optional but recommended)

### Deployment

```bash
# Use production values
helm upgrade platform ./helm/platform \
  -n platform \
  -f helm/platform/values-prod.yaml \
  --set ingress.hosts[0]=platform.example.com \
  --set ingress.tls[0].secretName=platform-tls
```

### Production Checklist

- [ ] Configure real DNS records
- [ ] Enable TLS with cert-manager
- [ ] Use managed database instead of per-store MariaDB
- [ ] Set resource limits appropriate for workload
- [ ] Enable HPA for platform services
- [ ] Configure cluster autoscaler
- [ ] Set up monitoring (Prometheus, Grafana)
- [ ] Configure log aggregation (ELK, Loki)
- [ ] Enable Kubernetes audit logging
- [ ] Set up alerting for critical metrics

---

## 4. Environment-Specific Configuration

### Backend Environment Variables

| Variable | Local | Production |
|----------|-------|------------|
| `BASE_DOMAIN` | `local` | `example.com` |
| `GOOGLE_CLIENT_ID` | Dev OAuth app | Prod OAuth app |
| `GOOGLE_CLIENT_SECRET` | Dev secret | Prod secret |
| `JWT_SECRET` | Dev secret | Strong random secret |

### Helm Values

```yaml
# values-prod.yaml
replicaCount: 3
ingress:
  enabled: true
  className: nginx
  tls:
    - secretName: platform-tls
      hosts: [platform.example.com]
resources:
  requests:
    cpu: 250m
    memory: 256Mi
  limits:
    cpu: 1000m
    memory: 512Mi
```

---

## 5. Debugging Across Environments

### Check running mode

```bash
# Dev mode
curl http://localhost:3000/health

# K8s mode
curl http://platform.local/health
kubectl get pods -n platform
```

### Common Issues

| Issue | Dev Mode Fix | K8s Mode Fix |
|-------|--------------|--------------|
| Backend not responding | Check `npm run dev` output | Check pod logs |
| Store not loading | Check port-forward | Check ingress |
| Auth not working | Check OAuth redirect URI | Check JWT in localStorage |
| Store creation fails | Check backend logs | Check provisioner permissions |
