# System Design

Concise technical overview of the Urumi platform architecture.

---

## Current Architecture

```
┌──────────────────────────────────────────────────────────────────┐
│                        Kubernetes Cluster                        │
├──────────────────────────────────────────────────────────────────┤
│                                                                  │
│  ┌─────────────────────────────────────────────────────────┐     │
│  │                   platform namespace                    │     │
│  │  ┌──────────────┐  ┌──────────────┐                     │     │
│  │  │   Backend    │  │   Backend    │  (2 replicas)       │     │
│  │  │   Pod #1     │  │   Pod #2     │                     │     │
│  │  └──────────────┘  └──────────────┘                     │     │
│  │  ┌──────────────┐  ┌──────────────┐                     │     │
│  │  │  Dashboard   │  │  Dashboard   │  (2 replicas)       │     │
│  │  │   Pod #1     │  │   Pod #2     │                     │     │
│  │  └──────────────┘  └──────────────┘                     │     │
│  └─────────────────────────────────────────────────────────┘     │
│                                                                  │
│  ┌─────────────────┐  ┌─────────────────┐  ┌─────────────────┐   │
│  │ store-<uuid-1>  │  │ store-<uuid-2>  │  │ store-<uuid-n>  │   │
│  │  ┌───────────┐  │  │  ┌───────────┐  │  │  ┌───────────┐  │   │
│  │  │ WordPress │  │  │  │ WordPress │  │  │  │ WordPress │  │   │
│  │  └───────────┘  │  │  └───────────┘  │  │  └───────────┘  │   │
│  │  ┌───────────┐  │  │  ┌───────────┐  │  │  ┌───────────┐  │   │
│  │  │  MariaDB  │  │  │  │  MariaDB  │  │  │  │  MariaDB  │  │   │
│  │  └───────────┘  │  │  └───────────┘  │  │  └───────────┘  │   │
│  └─────────────────┘  └─────────────────┘  └─────────────────┘   │
│                                                                  │
└──────────────────────────────────────────────────────────────────┘
```


## 1. Components & Responsibilities

| Component | Responsibility |
|-----------|----------------|
| **Backend** (Node.js) | REST API, OAuth, JWT auth, store provisioning via Helm |
| **Dashboard** (React) | UI for store management, status monitoring |
| **Provisioner** | Helm install/uninstall, namespace lifecycle, single-active pattern |
| **Store** (WordPress+MariaDB) | Isolated WooCommerce instance per tenant |
| **Ingress** (nginx) | Routes traffic to platform and stores by domain |

---

## 2. Isolation, Resources & Reliability

### Store Isolation
- **Namespace per store**: Each store gets its own K8s namespace
- **Secrets**: Per-store credentials, not shared across namespaces
- **PVCs**: Per-store persistent storage for MariaDB
- **NetworkPolicy**: Deny-by-default, explicit allow rules only

### Resource Guardrails
- **ResourceQuota**: CPU (1 core), memory (1Gi), storage (5Gi) per store
- **LimitRange**: Default requests/limits for containers
- **Store quota**: Max 3 stores per user

### Idempotency & Failure Handling
- `helm upgrade --install`: Safe to retry
- Namespace creation skips if exists
- Semaphore limits 3 concurrent provisions
- Timeout (5min) marks stuck stores as failed
- Startup reconciliation syncs state with K8s

### Cleanup Guarantees
- Helm uninstall removes chart resources
- Namespace deletion triggers garbage collection (PVCs, Secrets, etc.)
- Delete operations are idempotent

---

## 3. Security Posture

### Secret Handling
- Credentials stored in K8s Secrets (not exposed via API)
- Access via: `./scripts/store-access.sh creds <id>`
- Passwords generated once, preserved on upgrades (idempotent)

### RBAC / Least Privilege
- Provisioner ClusterRole: explicit resources only (no wildcards)
- Pods: read-only (get/list/watch) - Helm manages via Deployments
- User isolation: namespace labels + API filtering by JWT userId

### Public vs Internal
| Endpoint | Access |
|----------|--------|
| Dashboard (80) | Public via ingress |
| Backend API | Public via ingress |
| Store WordPress | Public via ingress |
| MariaDB (3306) | Internal only (NetworkPolicy) |
| K8s API | Internal only |

### Container Hardening
- `allowPrivilegeEscalation: false` on all store containers
- Platform pods: `runAsNonRoot`, `drop: ALL` capabilities
- NetworkPolicy: deny egress except DNS, DB, HTTPS

---

## 4. Abuse Prevention

### Rate Limiting / Quotas
- 3 stores max per user (enforced via namespace labels)
- 3 concurrent provisions max (semaphore)
- 5-minute timeout for stuck provisions

### Blast Radius Controls
- Namespace isolation limits damage to single store
- ResourceQuota caps per-store resource usage
- NetworkPolicy blocks lateral movement

### Audit Trail
- All create/delete logged with userId, email, timestamp
- Access: `GET /api/v1/stores/audit`
- Lifecycle events per store: created → provisioning → ready/failed

---

## 5. Horizontal Scaling

| Component | Scaling | Notes |
|-----------|---------|-------|
| Backend | HPA (2-4 replicas) | Stateless, reads safe |
| Dashboard | Manual (2 replicas) | Static frontend |
| Provisioner | Single-active | POD_NAME suffix `-0` pattern |
| Stores | 1 replica each | Per-store horizontal scaling possible |

**Single-Active Pattern**: Only one backend replica provisions stores (suffix `-0`). Others handle reads. No distributed locks needed.

---

## 6. Local to Production Story

### What Changes (via Helm values)

| Aspect | Local | Production |
|--------|-------|------------|
| **Domain** | `platform.local` | `platform.example.com` |
| **DNS** | dnsmasq wildcard (`*.local`) | Real DNS records |
| **Ingress** | nginx on localhost:80 | LoadBalancer + TLS |
| **Storage** | local-path | Longhorn/EBS (persistent) |
| **Secrets** | Auto-generated | Sealed-secrets or external vault |
| **TLS** | Disabled | cert-manager + Let's Encrypt |
| **Replicas** | 1 | 2+ for HA |

### Upgrade/Rollback with Helm
```bash
# Upgrade
helm upgrade platform ./helm/platform -n platform -f values-prod.yaml

# Rollback
helm rollback platform 1 -n platform

# History
helm history platform -n platform
```

All differences are in `values.yaml` files. No code changes between environments.
