# Scaling Plan

This document outlines the scaling architecture and considerations for the Urumi platform.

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

---

## Scaling Dimensions

### 1. Platform Layer (Horizontal)

| Component | Current | Scaling Method | Notes |
|-----------|---------|----------------|-------|
| Backend | 2 replicas | HPA or manual | Stateless, JWT-based auth |
| Dashboard | 2 replicas | HPA or manual | Static assets, stateless |

```yaml
# Example HPA
apiVersion: autoscaling/v2
kind: HorizontalPodAutoscaler
metadata:
  name: platform-backend-hpa
spec:
  scaleTargetRef:
    apiVersion: apps/v1
    kind: Deployment
    name: platform-backend
  minReplicas: 2
  maxReplicas: 10
  metrics:
    - type: Resource
      resource:
        name: cpu
        target:
          type: Utilization
          averageUtilization: 70
```

### 2. Store Layer (Per-Store Isolation)

Each store runs in its own namespace with dedicated resources:

| Component | Replicas | Scaling Notes |
|-----------|----------|---------------|
| WordPress | 1 | Stateless (shared DB), can scale horizontally with session storage |
| MariaDB | 1 | Stateful, requires PVC; for HA, use Galera cluster |

---

## Resource Quotas (Per Store)

Current limits per store namespace:

| Resource | Request | Limit |
|----------|---------|-------|
| CPU | 500m | 1 core |
| Memory | 512Mi | 1Gi |
| Storage | 5Gi | 5Gi |
| PVCs | 2 | 2 |

---

## Bottlenecks & Mitigations

| Bottleneck | Impact | Mitigation |
|------------|--------|------------|
| Single MariaDB pod | Single point of failure | Galera cluster or managed DB |
| Provisioner throughput | Slow store creation under load | Queue-based async provisioning |
| Helm install time | ~2 min per store | Parallel provisioning, pre-pulled images |
| Ingress controller | Single entry point | Multiple ingress replicas |

---

## Production Scaling Checklist

- [ ] **Enable HPA** for platform backend/dashboard
- [ ] **Pre-pull images** on all nodes to reduce startup time
- [ ] **Use managed database** (RDS, CloudSQL) instead of per-store MariaDB
- [ ] **Increase ingress replicas** for high traffic
- [ ] **Add node pools** dedicated to store workloads
- [ ] **Implement pod disruption budgets** for rolling updates
- [ ] **Configure cluster autoscaler** for dynamic node scaling

---

## Multi-Tenancy Considerations

Current model: **Namespace-per-Tenant**

| Aspect | Current | Production Alternative |
|--------|---------|----------------------|
| Isolation | Namespace + NetworkPolicy | Dedicated node pools |
| Resource limits | ResourceQuota per namespace | Cluster-level quotas |
| Database | MariaDB per store | Shared managed DB with schema isolation |
| Storage | Local PVC | Network-attached storage (EBS, GCE PD) |
