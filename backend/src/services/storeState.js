import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { logger } from '../utils/logger.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// State file for restart-safe tracking
const STATE_DIR = process.env.STATE_DIR || path.join(__dirname, '../../data');
const STATE_FILE = path.join(STATE_DIR, 'store-state.json');

// Ensure data directory exists
if (!fs.existsSync(STATE_DIR)) {
    fs.mkdirSync(STATE_DIR, { recursive: true });
}

// Provisioning timeout (5 minutes)
const PROVISIONING_TIMEOUT_MS = parseInt(process.env.PROVISIONING_TIMEOUT_MS) || 5 * 60 * 1000;

// Store lifecycle events
export const StoreEvent = {
    CREATED: 'CREATED',
    PROVISIONING_STARTED: 'PROVISIONING_STARTED',
    HELM_INSTALL_STARTED: 'HELM_INSTALL_STARTED',
    READY: 'READY',
    FAILED: 'FAILED',
    TIMEOUT: 'TIMEOUT',
    DELETED: 'DELETED'
};

/**
 * Read state from file
 */
function readState() {
    try {
        if (fs.existsSync(STATE_FILE)) {
            return JSON.parse(fs.readFileSync(STATE_FILE, 'utf8'));
        }
    } catch (err) {
        logger.error('Failed to read store state', { error: err.message });
    }
    return { stores: {} };
}

/**
 * Write state to file
 */
function writeState(state) {
    try {
        fs.writeFileSync(STATE_FILE, JSON.stringify(state, null, 2));
    } catch (err) {
        logger.error('Failed to write store state', { error: err.message });
    }
}

/**
 * Record provisioning start for a store
 */
export function recordProvisioningStart(storeId, storeName, userId) {
    const state = readState();
    state.stores[storeId] = {
        storeId,
        storeName,
        userId,
        provisioningStartedAt: new Date().toISOString(),
        status: 'PROVISIONING',
        failureReason: null,
        events: [
            { event: StoreEvent.CREATED, timestamp: new Date().toISOString() },
            { event: StoreEvent.PROVISIONING_STARTED, timestamp: new Date().toISOString() }
        ]
    };
    writeState(state);
    logger.info('Recorded provisioning start', { storeId, storeName });
}

/**
 * Record store ready
 */
export function recordStoreReady(storeId) {
    const state = readState();
    if (state.stores[storeId]) {
        state.stores[storeId].status = 'READY';
        state.stores[storeId].readyAt = new Date().toISOString();
        state.stores[storeId].events.push({
            event: StoreEvent.READY,
            timestamp: new Date().toISOString()
        });

        // Calculate provisioning duration
        const startTime = new Date(state.stores[storeId].provisioningStartedAt).getTime();
        state.stores[storeId].provisioningDurationMs = Date.now() - startTime;

        writeState(state);
        logger.info('Recorded store ready', { storeId });
    }
}

/**
 * Record store failed
 */
export function recordStoreFailed(storeId, reason) {
    const state = readState();
    if (state.stores[storeId]) {
        state.stores[storeId].status = 'FAILED';
        state.stores[storeId].failedAt = new Date().toISOString();
        state.stores[storeId].failureReason = reason;
        state.stores[storeId].events.push({
            event: reason === 'Provisioning timed out' ? StoreEvent.TIMEOUT : StoreEvent.FAILED,
            timestamp: new Date().toISOString(),
            reason
        });
        writeState(state);
        logger.info('Recorded store failed', { storeId, reason });
    }
}

/**
 * Record store deleted
 */
export function recordStoreDeleted(storeId) {
    const state = readState();
    if (state.stores[storeId]) {
        state.stores[storeId].status = 'DELETED';
        state.stores[storeId].deletedAt = new Date().toISOString();
        state.stores[storeId].events.push({
            event: StoreEvent.DELETED,
            timestamp: new Date().toISOString()
        });
        writeState(state);
        logger.info('Recorded store deleted', { storeId });
    }
}

/**
 * Get store state
 */
export function getStoreState(storeId) {
    const state = readState();
    return state.stores[storeId] || null;
}

/**
 * Get all store states
 */
export function getAllStoreStates() {
    const state = readState();
    return state.stores;
}

/**
 * Get provisioning start time for a store
 */
export function getProvisioningStartTime(storeId) {
    const storeState = getStoreState(storeId);
    if (storeState?.provisioningStartedAt) {
        return new Date(storeState.provisioningStartedAt).getTime();
    }
    return null;
}

/**
 * Check if store has timed out
 */
export function isStoreTimedOut(storeId) {
    const startTime = getProvisioningStartTime(storeId);
    if (!startTime) return false;

    const elapsed = Date.now() - startTime;
    return elapsed > PROVISIONING_TIMEOUT_MS;
}

/**
 * Get remaining provisioning time (ms)
 */
export function getRemainingProvisioningTime(storeId) {
    const startTime = getProvisioningStartTime(storeId);
    if (!startTime) return null;

    const elapsed = Date.now() - startTime;
    const remaining = PROVISIONING_TIMEOUT_MS - elapsed;
    return Math.max(0, remaining);
}

/**
 * Check all provisioning stores for timeouts
 * This should be called periodically
 */
export function checkProvisioningTimeouts(onTimeout) {
    const state = readState();
    let changed = false;

    for (const [storeId, storeState] of Object.entries(state.stores)) {
        if (storeState.status === 'PROVISIONING') {
            const startTime = new Date(storeState.provisioningStartedAt).getTime();
            const elapsed = Date.now() - startTime;

            if (elapsed > PROVISIONING_TIMEOUT_MS) {
                logger.warn('Store provisioning timed out', { storeId, elapsed });
                storeState.status = 'FAILED';
                storeState.failedAt = new Date().toISOString();
                storeState.failureReason = 'Provisioning timed out';
                storeState.events.push({
                    event: StoreEvent.TIMEOUT,
                    timestamp: new Date().toISOString(),
                    reason: 'Provisioning timed out'
                });
                changed = true;

                if (onTimeout) {
                    onTimeout(storeId);
                }
            }
        }
    }

    if (changed) {
        writeState(state);
    }
}

/**
 * Get provision time for a single store from lifecycle events (READY - CREATED)
 * @param {string} storeId
 * @returns {{ ms: number, formatted: string } | null}
 */
export function getStoreProvisionTime(storeId) {
    const state = readState();
    const store = state.stores[storeId];
    if (!store) return null;

    const events = store.events || [];
    const created = events.find(e => e.event === StoreEvent.CREATED);
    const ready = events.find(e => e.event === StoreEvent.READY);
    if (created?.timestamp && ready?.timestamp) {
        const ms = new Date(ready.timestamp).getTime() - new Date(created.timestamp).getTime();
        if (ms > 0) {
            return { ms, formatted: `${(ms / 1000).toFixed(2)}s` };
        }
    }
    return null;
}

/**
 * Get metrics for stores, optionally filtered by user
 * @param {string} userId - Optional user ID to filter by
 */
export function getStoreMetrics(userId = null) {
    const state = readState();
    let stores = Object.values(state.stores);

    // Filter by userId if provided
    if (userId) {
        stores = stores.filter(s => s.userId === userId);
    }

    const readyStores = stores.filter(s => s.status === 'READY');

    // Compute provision durations from lifecycle events (CREATED → READY)
    const provisioningDurations = readyStores
        .map(s => {
            const events = s.events || [];
            const created = events.find(e => e.event === StoreEvent.CREATED);
            const ready = events.find(e => e.event === StoreEvent.READY);
            if (created?.timestamp && ready?.timestamp) {
                return new Date(ready.timestamp).getTime() - new Date(created.timestamp).getTime();
            }
            return null;
        })
        .filter(d => d !== null && d > 0);

    const avgProvisioningDuration = provisioningDurations.length > 0
        ? Math.round(provisioningDurations.reduce((a, b) => a + b, 0) / provisioningDurations.length)
        : null;

    return {
        totalCreated: stores.length,
        totalReady: readyStores.length,
        totalFailed: stores.filter(s => s.status === 'FAILED').length,
        totalTimedOut: stores.filter(s => s.failureReason === 'Provisioning timed out').length,
        avgProvisioningDurationMs: avgProvisioningDuration,
        avgProvisioningDurationFormatted: avgProvisioningDuration
            ? `${(avgProvisioningDuration / 1000).toFixed(2)}s`
            : 'N/A'
    };
}

/**
 * Record Helm install started
 */
export function recordHelmStarted(storeId) {
    const state = readState();
    if (state.stores[storeId]) {
        state.stores[storeId].helmStartedAt = new Date().toISOString();
        state.stores[storeId].events.push({
            event: StoreEvent.HELM_INSTALL_STARTED,
            timestamp: new Date().toISOString()
        });
        writeState(state);
        logger.info('Recorded Helm install started', { storeId });
    }
}

/**
 * Reconcile storeState with Kubernetes reality
 * Called on startup to fix any inconsistencies
 * @param {Array} k8sStores - Array of stores from K8s with {id, status, ownerId, failureReason}
 */
export function reconcileWithK8s(k8sStores) {
    const state = readState();
    const k8sStoreMap = new Map(k8sStores.map(s => [s.id, s]));
    let changed = false;

    /**
     * Helper: Check if event already exists (idempotent)
     */
    function hasEvent(events, eventType) {
        return events?.some(e => e.event === eventType) || false;
    }

    /**
     * Helper: Append event only if not already present (idempotent)
     */
    function appendEventIfMissing(events, eventType, reason = null) {
        if (!hasEvent(events, eventType)) {
            events.push({
                event: eventType,
                timestamp: new Date().toISOString(),
                ...(reason && { reason })
            });
            return true;
        }
        return false;
    }

    logger.info('Starting storeState reconciliation', {
        storeStateCount: Object.keys(state.stores).length,
        k8sStoreCount: k8sStores.length
    });

    for (const [storeId, storeData] of Object.entries(state.stores)) {
        const k8sStore = k8sStoreMap.get(storeId);

        // Case 1: Store in PROVISIONING but doesn't exist in K8s -> mark FAILED (orphaned)
        if (storeData.status === 'PROVISIONING' && !k8sStore) {
            logger.warn('Orphaned provisioning store found', { storeId });
            storeData.status = 'FAILED';
            storeData.failedAt = new Date().toISOString();
            storeData.failureReason = 'Orphaned: namespace not found after restart';
            if (appendEventIfMissing(storeData.events, StoreEvent.FAILED, 'Orphaned: namespace not found')) {
                changed = true;
            }
        }

        // Case 2: Store in PROVISIONING but K8s shows Ready -> mark READY
        if (storeData.status === 'PROVISIONING' && k8sStore?.status === 'Ready') {
            logger.info('Reconciling completed store', { storeId });
            storeData.status = 'READY';
            storeData.readyAt = new Date().toISOString();
            // Add any missing intermediate events for UI consistency
            if (appendEventIfMissing(storeData.events, StoreEvent.PROVISIONING_STARTED, 'Reconciled from K8s')) {
                changed = true;
            }
            if (appendEventIfMissing(storeData.events, StoreEvent.HELM_INSTALL_STARTED, 'Reconciled from K8s')) {
                changed = true;
            }
            if (appendEventIfMissing(storeData.events, StoreEvent.READY, 'Reconciled from K8s')) {
                changed = true;
            }
            // Calculate duration if we have start time
            if (storeData.provisioningStartedAt && !storeData.provisioningDurationMs) {
                const startTime = new Date(storeData.provisioningStartedAt).getTime();
                storeData.provisioningDurationMs = Date.now() - startTime;
            }
        }

        // Case 3: Store in PROVISIONING but K8s shows Failed (terminal failure) -> mark FAILED
        if (storeData.status === 'PROVISIONING' && k8sStore?.status === 'Failed') {
            const reason = k8sStore.failureReason || 'Terminal failure detected';
            logger.warn('Reconciling failed store', { storeId, reason });
            storeData.status = 'FAILED';
            storeData.failedAt = new Date().toISOString();
            storeData.failureReason = reason;
            if (appendEventIfMissing(storeData.events, StoreEvent.FAILED, reason)) {
                changed = true;
            }
        }

        // Case 4: Store marked READY but K8s namespace gone -> mark DELETED
        if (storeData.status === 'READY' && !k8sStore) {
            logger.info('Marking deleted store', { storeId });
            storeData.status = 'DELETED';
            storeData.deletedAt = new Date().toISOString();
            if (appendEventIfMissing(storeData.events, StoreEvent.DELETED, 'Namespace no longer exists')) {
                changed = true;
            }
        }
    }

    // Case 5: Store exists in K8s but not in storeState -> add it
    for (const k8sStore of k8sStores) {
        if (!state.stores[k8sStore.id]) {
            logger.info('Adding K8s store to storeState', { storeId: k8sStore.id, status: k8sStore.status });

            const derivedStatus = k8sStore.status === 'Ready' ? 'READY' :
                k8sStore.status === 'Failed' ? 'FAILED' : 'PROVISIONING';

            // Use actual K8s timestamps for lifecycle events
            const readyTimestamp = k8sStore.readyAt || new Date().toISOString();

            const events = [{
                event: StoreEvent.CREATED,
                timestamp: k8sStore.createdAt,
                reason: 'Reconciled from K8s'
            }];

            // Add full lifecycle events for READY stores
            if (derivedStatus === 'READY') {
                const createdMs = new Date(k8sStore.createdAt).getTime();
                const readyMs = new Date(readyTimestamp).getTime();
                // Interpolate intermediate event timestamps
                const provStartMs = createdMs + Math.round((readyMs - createdMs) * 0.05);
                const helmStartMs = createdMs + Math.round((readyMs - createdMs) * 0.1);
                events.push({ event: StoreEvent.PROVISIONING_STARTED, timestamp: new Date(provStartMs).toISOString(), reason: 'Reconciled from K8s' });
                events.push({ event: StoreEvent.HELM_INSTALL_STARTED, timestamp: new Date(helmStartMs).toISOString(), reason: 'Reconciled from K8s' });
                events.push({ event: StoreEvent.READY, timestamp: readyTimestamp, reason: 'Reconciled from K8s' });
            } else if (derivedStatus === 'FAILED') {
                events.push({ event: StoreEvent.FAILED, timestamp: new Date().toISOString(), reason: k8sStore.failureReason || 'Unknown' });
            }

            state.stores[k8sStore.id] = {
                storeId: k8sStore.id,
                storeName: k8sStore.name || 'Unknown',
                userId: k8sStore.ownerId,
                status: derivedStatus,
                failureReason: k8sStore.failureReason || null,
                provisioningStartedAt: k8sStore.createdAt,
                provisioningDurationMs: k8sStore.provisionTimeMs || null,
                readyAt: derivedStatus === 'READY' ? readyTimestamp : null,
                events
            };
            changed = true;
        }
    }

    if (changed) {
        writeState(state);
        logger.info('StoreState reconciliation complete', {
            storeStateCount: Object.keys(state.stores).length,
            changesApplied: true
        });
    } else {
        logger.info('StoreState reconciliation: no changes needed');
    }

    return changed;
}

export { PROVISIONING_TIMEOUT_MS };
