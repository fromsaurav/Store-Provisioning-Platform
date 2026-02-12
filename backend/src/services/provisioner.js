import { exec } from 'child_process';
import { promisify } from 'util';
import { logger } from '../utils/logger.js';
import * as kubernetes from './kubernetes.js';
import * as storeState from './storeState.js';

const execAsync = promisify(exec);

// Configuration
const CONFIG = {
    maxConcurrentProvisions: 3,
    provisioningTimeoutMs: 5 * 60 * 1000, // 5 minutes
    maxStoresPerUser: 5,
    storeResourceQuota: {
        'requests.cpu': '500m',
        'requests.memory': '512Mi',
        'limits.cpu': '1',
        'limits.memory': '1Gi',
        'persistentvolumeclaims': '2',
        'requests.storage': '5Gi'
    },
    storeLimitRange: {
        type: 'Container',
        default: {
            cpu: '200m',
            memory: '256Mi'
        },
        defaultRequest: {
            cpu: '100m',
            memory: '128Mi'
        }
    }
};

/**
 * Single-Active Provisioner Pattern
 * 
 * When running multiple backend replicas (horizontal scaling), only ONE replica
 * should handle store provisioning to ensure global concurrency safety without
 * requiring distributed locks.
 * 
 * How it works:
 * - ACTIVE_PROVISIONER_ENABLED: If "true", single-active mode is enabled
 * - ACTIVE_PROVISIONER_ORDINAL: The pod ordinal that is allowed to provision (e.g., "0")
 * - POD_NAME: The current pod's name (injected by K8s downward API)
 * 
 * Pods with names NOT ending in the active ordinal will reject provisioning requests.
 */
const SCALING = {
    activeProvisionerEnabled: process.env.ACTIVE_PROVISIONER_ENABLED === 'true',
    activeOrdinal: process.env.ACTIVE_PROVISIONER_ORDINAL || '0',
    podName: process.env.POD_NAME || 'local'
};

/**
 * Check if this replica is the active provisioner
 * @returns {boolean} true if this replica can provision stores
 */
export function isActiveProvisioner() {
    if (!SCALING.activeProvisionerEnabled) {
        // Single-active mode not enabled (local dev or single replica)
        return true;
    }
    // Check if pod name ends with the active ordinal
    // For Deployments, pod names are like: urumi-backend-xxxxx-xxxxx
    // We use a simple heuristic: only the first pod to start provisions
    // In production, you'd use StatefulSet ordinals or leader election
    return SCALING.podName.endsWith(`-${SCALING.activeOrdinal}`) ||
        SCALING.podName === 'local';
}

/**
 * Get the current provisioner status for diagnostics
 */
export function getProvisionerStatus() {
    return {
        isActive: isActiveProvisioner(),
        podName: SCALING.podName,
        activeProvisionerEnabled: SCALING.activeProvisionerEnabled,
        activeOrdinal: SCALING.activeOrdinal
    };
}

/**
 * Sanitize a string to be a valid Kubernetes label value
 * Labels must: be 63 chars or less, start/end with alphanumeric, contain only alphanumeric, '-', '_', or '.'
 */
function sanitizeLabelValue(value) {
    if (!value) return '';
    return value
        .toLowerCase()
        .replace(/[^a-z0-9._-]/g, '-')  // Replace invalid chars with dash
        .replace(/^[^a-z0-9]+/, '')      // Remove leading non-alphanumeric
        .replace(/[^a-z0-9]+$/, '')      // Remove trailing non-alphanumeric
        .substring(0, 63);               // Truncate to 63 chars
}

// Simple semaphore for concurrency control
let activeProvisions = 0;
const provisionQueue = [];

/**
 * Acquire a provisioning slot (semaphore)
 */
function acquireSlot() {
    return new Promise(resolve => {
        if (activeProvisions < CONFIG.maxConcurrentProvisions) {
            activeProvisions++;
            resolve();
        } else {
            provisionQueue.push(resolve);
        }
    });
}

/**
 * Release a provisioning slot
 */
function releaseSlot() {
    if (provisionQueue.length > 0) {
        const next = provisionQueue.shift();
        next();
    } else {
        activeProvisions--;
    }
}

/**
 * Execute a Helm command
 * @param {string} command - Helm command to execute
 * @returns {Promise<{stdout: string, stderr: string}>}
 */
async function helmExec(command) {
    try {
        const { stdout, stderr } = await execAsync(`helm ${command}`);
        return { stdout, stderr };
    } catch (err) {
        // Extract meaningful error from stderr
        const stderr = err.stderr || '';
        const errorMessage = extractHelmError(stderr) || err.message || 'Helm command failed';
        logger.error('Helm command failed', { command, error: errorMessage, stderr });

        // Create error with clear message for failure reporting
        const helmError = new Error(errorMessage);
        helmError.stderr = stderr;
        throw helmError;
    }
}

/**
 * Extract meaningful error message from helm stderr
 * @param {string} stderr - Helm stderr output
 * @returns {string|null} - Extracted error message or null
 */
function extractHelmError(stderr) {
    if (!stderr) return null;

    // Common helm error patterns
    const patterns = [
        /Error: (.+)/i,
        /error: (.+)/i,
        /INSTALLATION FAILED: (.+)/i,
        /UPGRADE FAILED: (.+)/i,
        /timed out waiting for (.+)/i
    ];

    for (const pattern of patterns) {
        const match = stderr.match(pattern);
        if (match) {
            // Truncate long messages
            const msg = match[1].trim();
            return msg.length > 200 ? msg.substring(0, 200) + '...' : msg;
        }
    }

    // Return first line of stderr if no pattern matched
    const firstLine = stderr.split('\n')[0]?.trim();
    return firstLine && firstLine.length > 0 ? firstLine : null;
}

/**
 * Provision a new store
 * @param {string} storeId - UUID of the store
 * @param {string} name - User-provided store name
 * @param {string} type - Store type (woocommerce)
 * @param {string} userId - Owner's user ID (Google sub)
 */
export async function provisionStore(storeId, name, type, userId = null) {
    // Single-Active Provisioner check: reject if not the active replica
    if (!isActiveProvisioner()) {
        const status = getProvisionerStatus();
        logger.warn('Provisioning rejected: not the active provisioner', {
            storeId, podName: status.podName, activeOrdinal: status.activeOrdinal
        });
        throw new Error('Provisioning handled by active orchestrator replica. Please retry.');
    }

    const namespace = `store-${storeId}`;
    const releaseName = `store-${storeId}`;

    logger.info('Starting store provisioning', { storeId, name, type, namespace, userId });

    // Record provisioning start (for timeout tracking)
    storeState.recordProvisioningStart(storeId, name, userId);

    // Wait for a slot
    await acquireSlot();

    try {
        // 1. Create namespace with labels (sanitize name for K8s label compliance)
        const labels = {
            'urumi.ai/store-id': storeId,
            'urumi.ai/store-name': sanitizeLabelValue(name),
            'urumi.ai/store-type': type
        };
        // Add owner label if userId provided
        if (userId) {
            labels['urumi.ai/owner-id'] = userId;
        }
        await kubernetes.createNamespace(namespace, labels);

        // 2. Apply ResourceQuota
        await kubernetes.applyResourceQuota(namespace, CONFIG.storeResourceQuota);

        // 3. Apply LimitRange
        await kubernetes.applyLimitRange(namespace, CONFIG.storeLimitRange);

        // 4. Install Helm chart
        const helmValues = [
            `storeName=${name}`,
            `storeId=${storeId}`,
            `storeType=${type}`
        ].join(',');

        // Chart path: /app/helm/store when running in container
        const chartPath = process.env.HELM_STORE_CHART_PATH || './helm/store';

        // Record Helm install started event
        storeState.recordHelmStarted(storeId);

        await helmExec(
            `upgrade --install ${releaseName} ${chartPath} ` +
            `--namespace ${namespace} ` +
            `--set ${helmValues} ` +
            `--wait --timeout 5m`
        );

        // Record successful provisioning
        storeState.recordStoreReady(storeId);

        logger.info('Store provisioned successfully', { storeId, namespace });
    } catch (err) {
        // Record failure
        storeState.recordStoreFailed(storeId, err.message || 'Provisioning failed');
        logger.error('Store provisioning failed', { storeId, error: err.message });
        throw err;
    } finally {
        releaseSlot();
    }
}

/**
 * Delete a store
 * @param {string} storeId - UUID of the store
 */
export async function deleteStore(storeId) {
    const namespace = `store-${storeId}`;
    const releaseName = `store-${storeId}`;

    logger.info('Starting store deletion', { storeId, namespace });

    try {
        // 1. Uninstall Helm release
        try {
            await helmExec(`uninstall ${releaseName} --namespace ${namespace}`);
        } catch (err) {
            // Release might not exist, continue with namespace deletion
            logger.warn('Helm uninstall failed (may not exist)', { storeId, error: err.message });
        }

        // 2. Delete namespace (garbage collection handles the rest)
        await kubernetes.deleteNamespace(namespace);

        logger.info('Store deletion initiated', { storeId });
    } catch (err) {
        logger.error('Store deletion failed', { storeId, error: err.message });
        throw err;
    }
}

/**
 * Get store details
 * @param {string} storeId - UUID of the store
 * @returns {Promise<object|null>}
 */
export async function getStore(storeId) {
    const namespace = `store-${storeId}`;

    // Get namespace
    const ns = await kubernetes.getNamespace(namespace);
    if (!ns) {
        return null;
    }

    // Get pods to determine status (includes terminal failure detection)
    const pods = await kubernetes.getNamespacePods(namespace);

    // Determine overall status
    let status = 'Provisioning';
    if (ns.status?.phase === 'Terminating') {
        status = 'Deleting';
    } else if (pods.length > 0 && pods.every(p => p.ready)) {
        status = 'Ready';
    } else if (pods.some(p => p.isTerminalFailure)) {
        status = 'Failed';
    }

    // Get Helm release info
    let helmRelease = null;
    try {
        const { stdout } = await helmExec(`status store-${storeId} -n ${namespace} -o json`);
        helmRelease = JSON.parse(stdout);
    } catch (err) {
        // Release might not exist yet
    }

    return {
        id: storeId,
        name: ns.metadata.labels?.['urumi.ai/store-name'] || 'Unknown',
        type: ns.metadata.labels?.['urumi.ai/store-type'] || 'woocommerce',
        ownerId: ns.metadata.labels?.['urumi.ai/owner-id'] || null,
        status,
        url: `http://store-${storeId}.local`,
        namespace,
        createdAt: ns.metadata.labels?.['urumi.ai/created-at'] || ns.metadata.creationTimestamp,
        resources: {
            pods: pods.map(p => ({
                name: p.name,
                ready: p.ready,
                restarts: p.restarts,
                isTerminalFailure: p.isTerminalFailure,
                failureReason: p.failureReason
            }))
        },
        helm: helmRelease ? {
            version: helmRelease.version,
            status: helmRelease.info?.status
        } : null
    };
}

/**
 * List stores, optionally filtered by owner
 * @param {string} userId - Optional owner userId to filter by
 * @returns {Promise<Array>}
 */
export async function listStores(userId = null) {
    const namespaces = await kubernetes.listStoreNamespaces(userId);

    const stores = await Promise.all(
        namespaces.map(async ns => {
            const storeId = ns.metadata.labels?.['urumi.ai/store-id'];
            if (!storeId) return null;

            const pods = await kubernetes.getNamespacePods(ns.metadata.name);

            let status = 'Provisioning';
            if (ns.status?.phase === 'Terminating') {
                status = 'Deleting';
            } else if (pods.length > 0 && pods.every(p => p.ready)) {
                status = 'Ready';
            } else if (pods.some(p => p.isTerminalFailure)) {
                status = 'Failed';
            }

            // Compute provision time from per-pod timestamps (creation → ready)
            // Use the slowest pod (max duration) as the store's provision time
            const MAX_PROVISION_MS = 10 * 60 * 1000; // 10 min cap (anything beyond = pod restarts)
            const podDurations = pods
                .filter(p => p.readyAt && p.createdAt)
                .map(p => new Date(p.readyAt).getTime() - new Date(p.createdAt).getTime())
                .filter(d => d > 0 && d <= MAX_PROVISION_MS);
            const provisionTimeMs = (status === 'Ready' && podDurations.length > 0)
                ? Math.max(...podDurations)
                : null;

            return {
                id: storeId,
                name: ns.metadata.labels?.['urumi.ai/store-name'] || 'Unknown',
                type: ns.metadata.labels?.['urumi.ai/store-type'] || 'woocommerce',
                status,
                url: `http://store-${storeId}.local`,
                createdAt: ns.metadata.labels?.['urumi.ai/created-at'] || ns.metadata.creationTimestamp,
                provisionTime: provisionTimeMs ? `${Math.round(provisionTimeMs / 1000)}s` : null,
                provisionTimeMs,
                resources: {
                    pods: pods.map(p => ({
                        name: p.name,
                        ready: p.ready,
                        restarts: p.restarts,
                        isTerminalFailure: p.isTerminalFailure,
                        failureReason: p.failureReason
                    }))
                }
            };
        })
    );

    return stores.filter(Boolean);
}

/**
 * Get platform metrics, optionally filtered by user
 * @param {string} userId - Optional user ID to filter metrics by
 * @returns {Promise<object>}
 */
export async function getMetrics(userId = null) {
    const stores = await listStores(userId);
    const provisionerStatus = getProvisionerStatus();

    return {
        storesTotal: stores.length,
        storesReady: stores.filter(s => s.status === 'Ready').length,
        storesProvisioning: stores.filter(s => s.status === 'Provisioning').length,
        storesFailed: stores.filter(s => s.status === 'Failed').length,
        storesDeleting: stores.filter(s => s.status === 'Deleting').length,
        activeProvisions,
        maxConcurrentProvisions: CONFIG.maxConcurrentProvisions,
        // Single-active provisioner status
        provisioner: {
            isActive: provisionerStatus.isActive,
            podName: provisionerStatus.podName,
            singleActiveEnabled: provisionerStatus.activeProvisionerEnabled
        }
    };
}

/**
 * Get stores for reconciliation with K8s
 * Returns simplified store data for storeState reconciliation
 * @returns {Promise<Array>} - Array of {id, name, status, ownerId, createdAt, failureReason}
 */
export async function getStoresForReconciliation() {
    const namespaces = await kubernetes.listStoreNamespaces();

    const stores = await Promise.all(
        namespaces.map(async ns => {
            const storeId = ns.metadata.labels?.['urumi.ai/store-id'];
            if (!storeId) return null;

            const pods = await kubernetes.getNamespacePods(ns.metadata.name);

            // Derive status from K8s state
            let status = 'Provisioning';
            let failureReason = null;

            if (ns.status?.phase === 'Terminating') {
                status = 'Deleting';
            } else if (pods.length > 0 && pods.every(p => p.ready)) {
                status = 'Ready';
            } else {
                // Check for terminal failures (CrashLoopBackOff, ImagePullBackOff, etc.)
                const terminalFailure = pods.find(p => p.isTerminalFailure);
                if (terminalFailure) {
                    status = 'Failed';
                    failureReason = terminalFailure.failureReason;
                }
                // Otherwise stays 'Provisioning' - pods still starting up
            }

            // Compute provision time per-pod (creation → ready), capped at 10 min
            const MAX_PROVISION_MS = 10 * 60 * 1000;
            const podDurations = pods
                .filter(p => p.readyAt && p.createdAt)
                .map(p => new Date(p.readyAt).getTime() - new Date(p.createdAt).getTime())
                .filter(d => d > 0 && d <= MAX_PROVISION_MS);
            const provisionTimeMs = (status === 'Ready' && podDurations.length > 0)
                ? Math.max(...podDurations)
                : null;

            // Use pod readyAt for the READY event timestamp (earliest pod creation + provisionTime)
            const readyAt = provisionTimeMs && pods.length > 0
                ? new Date(Math.min(...pods.map(p => new Date(p.createdAt).getTime())) + provisionTimeMs).toISOString()
                : (pods.find(p => p.readyAt)?.readyAt || null);

            return {
                id: storeId,
                name: ns.metadata.labels?.['urumi.ai/store-name'] || 'Unknown',
                status,
                failureReason,
                ownerId: ns.metadata.labels?.['urumi.ai/owner-id'] || null,
                createdAt: ns.metadata.creationTimestamp,
                readyAt,
                provisionTimeMs
            };
        })
    );

    return stores.filter(Boolean);
}
