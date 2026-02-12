import * as k8s from '@kubernetes/client-node';
import { logger } from '../utils/logger.js';

// Load kubeconfig - use in-cluster config when running in K8s, otherwise default
const kc = new k8s.KubeConfig();

// Check if we're running in-cluster by looking for the service account token
const inCluster = process.env.KUBERNETES_SERVICE_HOST !== undefined;

if (inCluster) {
    kc.loadFromCluster();
    console.log('[kubernetes] Loaded in-cluster Kubernetes config');
} else {
    kc.loadFromDefault();
    console.log('[kubernetes] Loaded default Kubernetes config');
}

const coreApi = kc.makeApiClient(k8s.CoreV1Api);

/**
 * Create a namespace with labels for store metadata
 * @param {string} namespaceName - Namespace name (store-{uuid})
 * @param {object} labels - Labels to apply
 * @returns {Promise<boolean>} - True if created, false if already exists
 */
export async function createNamespace(namespaceName, labels = {}) {
    try {
        const namespace = {
            apiVersion: 'v1',
            kind: 'Namespace',
            metadata: {
                name: namespaceName,
                labels: {
                    'app.kubernetes.io/managed-by': 'urumi-platform',
                    'urumi.ai/component': 'store',
                    ...labels
                }
            }
        };

        await coreApi.createNamespace(namespace);
        logger.info('Namespace created', { namespace: namespaceName });
        return true;
    } catch (err) {
        if (err.response?.statusCode === 409) {
            logger.info('Namespace already exists', { namespace: namespaceName });
            return false;
        }
        // Log detailed error info
        logger.error('Failed to create namespace', {
            namespace: namespaceName,
            error: err.message,
            statusCode: err.response?.statusCode,
            body: err.response?.body
        });
        throw err;
    }
}

/**
 * Delete a namespace (triggers garbage collection of all resources)
 * @param {string} namespaceName - Namespace to delete
 */
export async function deleteNamespace(namespaceName) {
    try {
        await coreApi.deleteNamespace(namespaceName);
        logger.info('Namespace deletion initiated', { namespace: namespaceName });
    } catch (err) {
        if (err.response?.statusCode === 404) {
            logger.info('Namespace already deleted', { namespace: namespaceName });
            return;
        }
        throw err;
    }
}

/**
 * List all namespaces with store labels
 * @returns {Promise<Array>} - Array of namespace objects
 */
export async function listNamespaces() {
    try {
        const response = await coreApi.listNamespace(
            undefined,                    // pretty
            undefined,                    // allowWatchBookmarks
            undefined,                    // _continue
            undefined,                    // fieldSelector
            'urumi.ai/component=store'    // labelSelector - only store namespaces
        );
        return response.body.items;
    } catch (err) {
        logger.error('Failed to list namespaces', { error: err.message });
        throw err;
    }
}

/**
 * Get namespace details
 * @param {string} namespaceName - Namespace name
 * @returns {Promise<object|null>} - Namespace object or null if not found
 */
export async function getNamespace(namespaceName) {
    try {
        const response = await coreApi.readNamespace(namespaceName);
        return response.body;
    } catch (err) {
        if (err.response?.statusCode === 404) {
            return null;
        }
        throw err;
    }
}

/**
 * List all store namespaces, optionally filtered by owner
 * @param {string} ownerId - Optional owner user ID to filter by
 * @returns {Promise<Array>} - Array of namespace objects
 */
export async function listStoreNamespaces(ownerId = null) {
    try {
        // Build label selector - always filter by component=store
        let labelSelector = 'urumi.ai/component=store';
        // If ownerId provided, also filter by owner
        if (ownerId) {
            labelSelector += `,urumi.ai/owner-id=${ownerId}`;
        }

        const response = await coreApi.listNamespace(
            undefined,
            undefined,
            undefined,
            undefined,
            labelSelector
        );
        return response.body.items;
    } catch (err) {
        logger.error('Failed to list namespaces', { error: err.message, ownerId });
        throw err;
    }
}

/**
 * Get events from a namespace
 * @param {string} namespaceName - Namespace name
 * @returns {Promise<Array>} - Array of event objects
 */
export async function getNamespaceEvents(namespaceName) {
    try {
        const response = await coreApi.listNamespacedEvent(namespaceName);
        return response.body.items.map(event => ({
            type: event.type,
            reason: event.reason,
            message: event.message,
            timestamp: event.lastTimestamp || event.eventTime,
            count: event.count,
            source: event.source?.component
        })).sort((a, b) => new Date(b.timestamp) - new Date(a.timestamp));
    } catch (err) {
        if (err.response?.statusCode === 404) {
            return [];
        }
        throw err;
    }
}

/**
 * Terminal failure reasons that indicate a pod will not recover
 */
const TERMINAL_FAILURE_REASONS = [
    'CrashLoopBackOff',
    'ImagePullBackOff',
    'ErrImagePull',
    'InvalidImageName',
    'CreateContainerConfigError',
    'RunContainerError'
];

/**
 * Check if a pod has a terminal failure (won't recover without intervention)
 * @param {object} pod - K8s pod object
 * @returns {object} - { isTerminalFailure: boolean, reason: string|null }
 */
function checkTerminalFailure(pod) {
    // Check pod phase
    if (pod.status.phase === 'Failed') {
        return { isTerminalFailure: true, reason: 'Pod phase: Failed' };
    }

    // Check container statuses for waiting reasons
    // Note: K8s returns state under containerStatuses[*].state.waiting, not containerStatuses[*].waiting
    const containerStatuses = pod.status.containerStatuses || [];
    for (const cs of containerStatuses) {
        const waiting = cs.state?.waiting;
        if (waiting && TERMINAL_FAILURE_REASONS.includes(waiting.reason)) {
            return { isTerminalFailure: true, reason: waiting.reason };
        }
    }

    // Check init container statuses
    const initContainerStatuses = pod.status.initContainerStatuses || [];
    for (const cs of initContainerStatuses) {
        const waiting = cs.state?.waiting;
        if (waiting && TERMINAL_FAILURE_REASONS.includes(waiting.reason)) {
            return { isTerminalFailure: true, reason: `Init: ${waiting.reason}` };
        }
    }

    return { isTerminalFailure: false, reason: null };
}

/**
 * Get pods in a namespace with terminal failure detection
 * @param {string} namespaceName - Namespace name
 * @returns {Promise<Array>} - Array of pod status objects
 */
export async function getNamespacePods(namespaceName) {
    try {
        const response = await coreApi.listNamespacedPod(namespaceName);
        return response.body.items.map(pod => {
            const failureCheck = checkTerminalFailure(pod);
            const readyCondition = pod.status.conditions?.find(c => c.type === 'Ready');
            return {
                name: pod.metadata.name,
                createdAt: pod.metadata.creationTimestamp,
                phase: pod.status.phase,
                ready: readyCondition?.status === 'True',
                readyAt: readyCondition?.status === 'True' ? readyCondition.lastTransitionTime : null,
                restarts: pod.status.containerStatuses?.reduce((sum, c) => sum + c.restartCount, 0) || 0,
                isTerminalFailure: failureCheck.isTerminalFailure,
                failureReason: failureCheck.reason
            };
        });
    } catch (err) {
        if (err.response?.statusCode === 404) {
            return [];
        }
        throw err;
    }
}

/**
 * Apply ResourceQuota to a namespace
 * @param {string} namespaceName - Namespace name
 * @param {object} quotaSpec - Quota specification
 */
export async function applyResourceQuota(namespaceName, quotaSpec) {
    const quota = {
        apiVersion: 'v1',
        kind: 'ResourceQuota',
        metadata: {
            name: 'store-quota',
            namespace: namespaceName
        },
        spec: {
            hard: quotaSpec
        }
    };

    try {
        await coreApi.createNamespacedResourceQuota(namespaceName, quota);
        logger.info('ResourceQuota created', { namespace: namespaceName });
    } catch (err) {
        if (err.response?.statusCode === 409) {
            // Already exists, update it
            await coreApi.replaceNamespacedResourceQuota('store-quota', namespaceName, quota);
            logger.info('ResourceQuota updated', { namespace: namespaceName });
        } else {
            throw err;
        }
    }
}

/**
 * Apply LimitRange to a namespace
 * @param {string} namespaceName - Namespace name
 * @param {object} limits - Limit specification
 */
export async function applyLimitRange(namespaceName, limits) {
    const limitRange = {
        apiVersion: 'v1',
        kind: 'LimitRange',
        metadata: {
            name: 'store-limits',
            namespace: namespaceName
        },
        spec: {
            limits: [limits]
        }
    };

    try {
        await coreApi.createNamespacedLimitRange(namespaceName, limitRange);
        logger.info('LimitRange created', { namespace: namespaceName });
    } catch (err) {
        if (err.response?.statusCode === 409) {
            await coreApi.replaceNamespacedLimitRange('store-limits', namespaceName, limitRange);
            logger.info('LimitRange updated', { namespace: namespaceName });
        } else {
            throw err;
        }
    }
}
