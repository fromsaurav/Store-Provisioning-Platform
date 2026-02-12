# Architecture Overview

## Data Flow Diagrams

### Overall Architecture

```
┌─────────────────────────────────────────────────────────────────────────────┐
│                              User Browser                                   │
└───────────────────────┬─────────────────────┬───────────────────────────────┘
                        │                     │
                        ▼                     ▼
              ┌─────────────────┐   ┌─────────────────┐
              │ platform.local  │   │ store-xxx.local │
              │  (Dashboard)    │   │  (WooCommerce)  │
              └────────┬────────┘   └────────┬────────┘
                       │                     │
                       ▼                     ▼
┌──────────────────────────────────────────────────────────────────────────────┐
│                        NGINX Ingress Controller                              │
│                        (ingress-nginx namespace)                             │
└──────────────────────┬──────────────────────┬────────────────────────────────┘
                       │                      │
     ┌─────────────────┴──────────┐           │
     ▼                            ▼           ▼
┌─────────────────────────────────────┐  ┌─────────────────────────────────────┐
│         PLATFORM NAMESPACE          │  │         STORE NAMESPACE             │
│                                     │  │         (store-<uuid>)              │
│  ┌─────────────┐  ┌──────────────┐  │  │  ┌──────────────┐  ┌─────────────┐  │
│  │  Dashboard  │  │   Backend    │  │  │  │  WordPress   │  │   MariaDB   │  │
│  │   (React)   │  │  (Node.js)   │  │  │  │ +WooCommerce │  │  (Database) │  │
│  │             │  │              │  │  │  │              │  │             │  │
│  │ dashboard/  │  │  backend/    │──┼──┼──▶              │  │   [PVC]     │  │
│  │ src/App.jsx │  │  src/        │  │  │  └──────────────┘  └─────────────┘  │
│  └─────────────┘  └──────────────┘  │  │         │ NetworkPolicy │           │
│                          │          │  │         └───────────────┘           │
│                          │ kubectl  │  └─────────────────────────────────────┘
│                          │ + helm   │
│                          ▼          │
│                   ┌──────────────┐  │
│                   │ K8s API +    │  │
│                   │ Helm CLI     │  │
│                   └──────────────┘  │
└─────────────────────────────────────┘
```

---

### Create Store Flow

```
┌──────────┐    ┌────────────────┐    ┌─────────────────┐    ┌──────────────────┐
│ Dashboard│    │    Backend     │    │  Provisioner    │    │   Kubernetes     │
│ App.jsx  │    │  routes/       │    │  services/      │    │   Cluster        │
│          │    │  stores.js     │    │  provisioner.js │    │                  │
└────┬─────┘    └───────┬────────┘    └────────┬────────┘    └────────┬─────────┘
     │                  │                      │                      │
     │ POST /stores     │                      │                      │
     │ + JWT header     │                      │                      │
     ├─────────────────►│ Verify JWT           │                      │
     │                  │ Check quota          │                      │
     │                  │                      │                      │
     │                  │ provisionStore()     │                      │
     │                  ├─────────────────────►│ createNamespace()    │
     │                  │                      ├─────────────────────►│
     │                  │                      │                      │
     │                  │                      │ helm install         │
     │                  │                      │ ./helm/store         │
     │                  │                      ├─────────────────────►│
     │                  │                      │         Creates:     │
     │                  │                      │         - WordPress  │
     │                  │                      │         - MariaDB    │
     │                  │                      │         - NetworkPolicy
     │                  │                      │         - Secrets    │
     │                  │                      │         - Ingress    │
     │ 201 Created      │                      │                      │
     │◄─────────────────┤                      │                      │
```

---

### Delete Store Flow

```
┌──────────┐    ┌────────────────┐    ┌─────────────────┐    ┌──────────────────┐
│ Dashboard│    │    Backend     │    │  Provisioner    │    │   Kubernetes     │
└────┬─────┘    └───────┬────────┘    └────────┬────────┘    └────────┬─────────┘
     │                  │                      │                      │
     │ DELETE /stores/  │                      │                      │
     │ <store-id>       │ Verify ownership     │                      │
     ├─────────────────►│                      │                      │
     │                  │ deleteStore()        │                      │
     │                  ├─────────────────────►│ helm uninstall       │
     │                  │                      ├─────────────────────►│
     │                  │                      │                      │
     │                  │                      │ deleteNamespace()    │
     │                  │                      ├─────────────────────►│
     │                  │                      │     Garbage collects │
     │                  │                      │     all resources    │
     │ 200 OK           │                      │                      │
     │◄─────────────────┤                      │                      │
```

---

## Directory Structure

### `backend/`

**What**: Node.js REST API server  
**Why**: Handles authentication, store CRUD, orchestrates K8s provisioning

```
backend/
├── Dockerfile.k8s      # Container with kubectl + helm
├── package.json        # Dependencies
└── src/
    ├── index.js        # Express entry, route registration
    ├── middleware/     # Request processing
    ├── routes/         # API endpoints
    ├── services/       # Business logic
    └── utils/          # Helpers
```

#### `src/middleware/`
Request interceptors for cross-cutting concerns.

| File | Purpose |
|------|---------|
| `auth.js` | JWT validation, `requireAuth` middleware |

#### `src/routes/`
API endpoint handlers.

| File | Purpose |
|------|---------|
| `auth.js` | Google OAuth flow, JWT issuance |
| `stores.js` | CRUD endpoints with quota enforcement |
| `metrics.js` | Platform stats (user-filtered) |
| `health.js` | Liveness/readiness probes |

#### `src/services/`
Core business logic, isolated from HTTP layer.

| File | Purpose |
|------|---------|
| `provisioner.js` | Helm install/uninstall, single-active pattern, semaphore |
| `kubernetes.js` | K8s API wrapper (namespaces, pods, events) |                         
| `storeState.js` | Lifecycle tracking, timeout detection |
| `quota.js` | Per-user store limits |
| `audit.js` | Action logging |

#### `src/utils/`
Shared utilities.

| File | Purpose |
|------|---------|
| `logger.js` | Structured logging |

---

### `dashboard/`

**What**: React frontend  
**Why**: User interface for store management

```
dashboard/
├── Dockerfile          # nginx serving React build
├── package.json        # Dependencies
├── vite.config.js      # Dev server with API proxy
├── index.html          # HTML entry
└── src/src
    ├── main.jsx        # React entry
    ├── App.jsx         # Main UI component
    └── index.css       # Styling (dark theme)
```

| File | Purpose |
|------|---------|
| `src/main.jsx` | Mounts React app |
| `src/App.jsx` | Auth, store list, modals, status display |
| `src/index.css` | Theme, cards, buttons, animations |

---

### `helm/platform/`

**What**: Helm chart for platform services  
**Why**: Deploys backend + dashboard to K8s with RBAC

```
helm/platform/
├── Chart.yaml              # Chart metadata
├── values.yaml             # Default config
├── values-local.yaml       # Local overrides
├── values-prod.yaml        # Production overrides
└── templates/
    ├── backend-deployment.yaml
    ├── backend-service.yaml
    ├── backend-hpa.yaml
    ├── dashboard-deployment.yaml
    ├── dashboard-service.yaml
    ├── ingress.yaml
    ├── rbac.yaml
    └── serviceaccount.yaml
```

#### `templates/`
K8s manifests with Helm templating.

| File | Purpose |
|------|---------|
| `backend-deployment.yaml` | Backend pod spec with POD_NAME env |
| `backend-service.yaml` | ClusterIP service for backend |
| `backend-hpa.yaml` | Autoscaler (2-4 replicas, 70% CPU) |
| `dashboard-deployment.yaml` | Dashboard pod spec |
| `dashboard-service.yaml` | ClusterIP service for dashboard |
| `ingress.yaml` | Routes platform.local traffic |
| `rbac.yaml` | ClusterRole for provisioner (least-privilege) |
| `serviceaccount.yaml` | ServiceAccount for backend |

---

### `helm/store/`

**What**: Helm chart for WooCommerce stores  
**Why**: Per-tenant isolated e-commerce stack

```
helm/store/
├── Chart.yaml              # Chart metadata
├── values.yaml             # Default config
├── values-local.yaml       # Local overrides
├── values-prod.yaml        # Production overrides
├── templates/
│   ├── _helpers.tpl
│   ├── wordpress-deployment.yaml
│   ├── wordpress-service.yaml
│   ├── mariadb-deployment.yaml
│   ├── mariadb-service.yaml
│   ├── mariadb-pvc.yaml
│   ├── secrets.yaml
│   ├── ingress.yaml
│   ├── network-policy.yaml
│   ├── resourcequota.yaml
│   └── limitrange.yaml
└── docker/
    ├── Dockerfile
    └── entrypoint.sh
```

#### `templates/`
K8s manifests for store resources.

| File | Purpose |
|------|---------|
| `_helpers.tpl` | Password generation (idempotent on upgrade) |
| `wordpress-deployment.yaml` | WordPress pod with securityContext |
| `wordpress-service.yaml` | ClusterIP for WordPress |
| `mariadb-deployment.yaml` | MariaDB pod with securityContext |
| `mariadb-service.yaml` | ClusterIP for MariaDB |
| `mariadb-pvc.yaml` | Persistent storage for database |
| `secrets.yaml` | Auto-generated credentials |
| `ingress.yaml` | Routes store-<uuid>.local traffic |
| `network-policy.yaml` | Deny-by-default isolation |
| `resourcequota.yaml` | Per-store resource limits |
| `limitrange.yaml` | Default container limits |

#### `docker/`
Custom WordPress image.

| File | Purpose |
|------|---------|
| `Dockerfile` | WordPress + WP-CLI + WooCommerce |
| `entrypoint.sh` | Auto-installs WP, activates WooCommerce, creates sample product |

---

### `scripts/`

**What**: Helper scripts  
**Why**: Simplify local development tasks

| File | Purpose |
|------|---------|
| `store-access.sh` | Port-forwarding (dev mode) and credential access |

**Commands:**
```bash
./scripts/store-access.sh creds <id>    # Show WordPress admin credentials
./scripts/store-access.sh forward <id>  # Port-forward for dev mode
```

---

### `infra/`

**What**: Infrastructure configs  
**Why**: Local K8s cluster setup

```
infra/
└── kind/
    └── cluster-config.yaml   # Kind cluster with ingress ports (80, 443)
```

---

### `docs/`

**What**: Documentation  
**Why**: System design, testing, and operations guides

| File | Purpose |
|------|---------|
| `OVERVIEW.md` | This file - architecture + file reference |
| `SYSTEM_DESIGN.md` | Technical design, security, scaling |
| `TESTING.md` | Local development testing gclass Solution {
public:
    TreeNode* balanceBST(TreeNode* root) {
        
    }
};uide |
| `FLOW.md` | E2E demo validation flow |
| `SECURITY_HARDENING.md` | Security measures implemented |
| `SCALING_PLAN.md` | Horizontal scaling strategy |
| `LOCAL_VS_PROD.md` | Environment differences |
