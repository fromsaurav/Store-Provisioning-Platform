# Security Hardening Guide

This document describes the security measures implemented at the Kubernetes level for the Urumi platform and store deployments.

---

## Overview

Security is implemented at multiple layers:

| Layer | Measure | Status |
|-------|---------|--------|
| **Container** | SecurityContext (non-root, drop capabilities) | ✅ Implemented |
| **Network** | NetworkPolicies (deny-by-default) | ✅ Implemented |
| **RBAC** | Least-privilege ServiceAccount | ✅ Implemented |
| **Secrets** | Kubernetes Secrets (base64 encoded) | ✅ Implemented |
| **Isolation** | Per-store namespace with ResourceQuota | ✅ Implemented |

---

## 1. SecurityContext

### Platform Deployments

Both `backend` and `dashboard` run with strict security contexts:

```yaml
securityContext:
  runAsNonRoot: true
  runAsUser: 1000
  allowPrivilegeEscalation: false
  readOnlyRootFilesystem: true
  capabilities:
    drop: [ALL]
```

### Store Deployments

Store containers (WordPress, MariaDB) use a minimal security context compatible with official images:

```yaml
securityContext:
  allowPrivilegeEscalation: false
```

> **Note**: WordPress and MariaDB official images require certain capabilities and filesystem writes. Full lockdown (`drop: ALL`, `readOnlyRootFilesystem`) is not compatible with these images.

---

## 2. NetworkPolicies

Each store namespace has deny-by-default NetworkPolicies:

### WordPress Pod

| Direction | Target | Port | Purpose |
|-----------|--------|------|---------|
| **Ingress** | From ingress-nginx | 80/TCP | Web traffic |
| **Egress** | To MariaDB | 3306/TCP | Database |
| **Egress** | To any namespace | 53/UDP,TCP | DNS |
| **Egress** | To external IPs | 443,80/TCP | Plugin updates |

### MariaDB Pod

| Direction | Target | Port | Purpose |
|-----------|--------|------|---------|
| **Ingress** | From WordPress | 3306/TCP | Database queries |
| **Egress** | To any namespace | 53/UDP,TCP | DNS |

All other traffic is denied by default.

---

## 3. RBAC (Role-Based Access Control)

The platform provisioner uses a ClusterRole with minimal permissions:

### Allowed Resources

| API Group | Resources | Verbs |
|-----------|-----------|-------|
| `""` (core) | namespaces | create, delete, get, list, watch |
| `""` | pods | get, list, watch (read-only) |
| `""` | secrets, services, configmaps | create, delete, get, list, update, patch, watch |
| `""` | persistentvolumeclaims | create, delete, get, list, watch |
| `""` | resourcequotas, limitranges | create, delete, get, list, update, patch, watch |
| `""` | events | get, list, watch |
| `apps` | deployments, replicasets, statefulsets | create, delete, get, list, update, patch, watch |
| `networking.k8s.io` | ingresses, networkpolicies | create, delete, get, list, update, patch, watch |

### Design Principles

- **No wildcards**: All resources are explicitly listed
- **Minimal verbs**: Read-only where possible (e.g., pods)
- **Scoped to provisioner needs**: Only resources required for Helm deployments

---

## 4. Namespace Isolation

Each store runs in its own namespace with:

- **ResourceQuota**: Limits CPU, memory, storage
- **LimitRange**: Enforces container defaults
- **NetworkPolicy**: Isolates network traffic

---

## 5. Secrets Management

Credentials are stored in Kubernetes Secrets:

```bash
# View store credentials (not exposed via API)
./scripts/store-access.sh creds <store-id>
```

### Secret Contents

| Key | Description |
|-----|-------------|
| `mariadb-root-password` | MariaDB root password |
| `mariadb-password` | MariaDB WordPress user password |
| `wordpress-admin-password` | WordPress admin password |

> **Important**: Secrets are only accessible via kubectl from authorized contexts. They are not exposed through the dashboard or API.

---

## Production Recommendations

For production deployments, consider:

1. **Pod Security Standards**: Enable `restricted` policy at namespace level
2. **Network Policies**: Add explicit egress IP whitelisting for external services
3. **Secret Encryption**: Enable etcd encryption at rest
4. **Audit Logging**: Configure Kubernetes audit logs
5. **Image Scanning**: Integrate container vulnerability scanning
6. **Service Mesh**: Consider Istio/Linkerd for mTLS between pods
