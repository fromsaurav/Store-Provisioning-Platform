import { Router } from 'express';
import { v4 as uuidv4 } from 'uuid';
import { logger } from '../utils/logger.js';
import * as provisioner from '../services/provisioner.js';
import * as kubernetes from '../services/kubernetes.js';
import * as quota from '../services/quota.js';
import * as audit from '../services/audit.js';
import * as storeState from '../services/storeState.js';
import { requireAuth } from '../middleware/auth.js';

const router = Router();

/**
 * GET /api/v1/stores/quota
 * Get current user's store quota status
 * Response: { current, max, remaining, allowed }
 */
router.get('/quota', requireAuth, async (req, res, next) => {
    try {
        const quotaStatus = await quota.checkUserQuota(req.user.userId);
        res.json(quotaStatus);
    } catch (err) {
        next(err);
    }
});

/**
 * GET /api/v1/stores/audit
 * Get audit logs for current user
 * Query: ?limit=50 (optional, default 50)
 * Response: [{ id, timestamp, action, userId, email, storeId, storeName, status }]
 */
router.get('/audit', requireAuth, async (req, res, next) => {
    try {
        const limit = parseInt(req.query.limit) || 50;
        const logs = audit.getUserAuditLogs(req.user.userId, limit);
        res.json(logs);
    } catch (err) {
        next(err);
    }
});

/**
 * POST /api/v1/stores
 * Create a new store (async operation)
 * Request: { name: string, type: 'woocommerce' }
 * Response: 202 { id: string, name: string, status: 'Provisioning' }
 */
router.post('/', requireAuth, async (req, res, next) => {
    try {
        const { name, type = 'woocommerce' } = req.body;
        const userId = req.user.userId;

        // Validation
        if (!name || typeof name !== 'string') {
            return res.status(400).json({ error: 'Store name is required' });
        }

        if (type !== 'woocommerce') {
            return res.status(400).json({ error: 'Only woocommerce type is supported' });
        }

        // Check for duplicate store name (per-user uniqueness)
        const existingStores = await provisioner.listStores(userId);
        const duplicateStore = existingStores.find(
            s => s.name.toLowerCase() === name.toLowerCase() && s.status !== 'Deleting'
        );
        if (duplicateStore) {
            logger.info('Duplicate store name detected', { userId, name, existingId: duplicateStore.id });
            return res.status(409).json({
                error: 'Store name already exists',
                message: `You already have a store named "${name}". Use a different name or delete the existing store.`,
                existingStoreId: duplicateStore.id
            });
        }

        // Check quota before provisioning
        const quotaStatus = await quota.checkUserQuota(userId);
        if (!quotaStatus.allowed) {
            logger.warn('Store quota exceeded', { userId, current: quotaStatus.current, max: quotaStatus.max });
            audit.logStoreCreate(userId, req.user.email, null, name, audit.AuditStatus.QUOTA_EXCEEDED);
            return res.status(403).json({
                error: 'Store quota exceeded',
                message: `You have reached the maximum of ${quotaStatus.max} stores. Delete an existing store to create a new one.`,
                quota: quotaStatus
            });
        }

        // Generate UUID for store
        const storeId = uuidv4();

        logger.info('Creating store', { storeId, name, type, userId });

        // Log audit event
        audit.logStoreCreate(userId, req.user.email, storeId, name, audit.AuditStatus.STARTED);

        // Start provisioning with userId for ownership tracking
        provisioner.provisionStore(storeId, name, type, userId).catch(err => {
            logger.error('Provisioning failed', { storeId, error: err.message });
            audit.logStoreCreate(userId, req.user.email, storeId, name, audit.AuditStatus.FAILED);
        });

        // Return immediately with 202 Accepted
        res.status(202).json({
            id: storeId,
            name,
            type,
            status: 'Provisioning',
            message: 'Store provisioning started',
            quota: {
                current: quotaStatus.current + 1,
                max: quotaStatus.max,
                remaining: quotaStatus.remaining - 1
            }
        });
    } catch (err) {
        next(err);
    }
});

/**
 * GET /api/v1/stores
 * List stores for current authenticated user only
 * - If JWT exists: returns ONLY stores owned by req.user.userId
 * - If no JWT: returns empty list with readOnly: true flag
 * Response: { stores: [...], readOnly?: boolean }
 */
router.get('/', async (req, res, next) => {
    try {
        // Extract and verify JWT manually (no optionalAuth - explicit control)
        const authHeader = req.headers.authorization;
        let user = null;

        if (authHeader && authHeader.startsWith('Bearer ')) {
            const token = authHeader.substring(7);
            const { verifyToken } = await import('../middleware/auth.js');
            user = verifyToken(token);
        }

        // If no valid JWT, return empty list with readOnly flag
        if (!user) {
            logger.info('Anonymous request to list stores - returning empty list');
            return res.json({ stores: [], readOnly: true });
        }

        // Authenticated user: return ONLY their stores (strict isolation)
        logger.info('Fetching stores for authenticated user', { userId: user.userId });
        const stores = await provisioner.listStores(user.userId);

        // Merge storeState data into each store
        const enhancedStores = stores.map(store => {
            const state = storeState.getStoreState(store.id);

            // Derive status: K8s is source of truth, but check pods for terminal failures
            let effectiveStatus = store.status;
            let failureReason = null;

            // Check pods for terminal failures (CrashLoopBackOff, ImagePullBackOff, etc.)
            const pods = store.resources?.pods || [];
            const terminalFailure = pods.find(p => p.isTerminalFailure);
            if (terminalFailure) {
                effectiveStatus = 'Failed';
                failureReason = terminalFailure.failureReason;
            } else if (state?.status === 'FAILED') {
                // Fall back to storeState failure reason
                effectiveStatus = 'Failed';
                failureReason = state.failureReason;
            }

            // Compute remaining provisioning time
            let remainingTime = null;
            if (effectiveStatus === 'Provisioning') {
                if (state?.status === 'PROVISIONING') {
                    // Use storeState if this backend tracked provisioning
                    remainingTime = storeState.getRemainingProvisioningTime(store.id);
                } else if (store.createdAt) {
                    // Fallback: compute from K8s namespace creation time
                    // (store was provisioned by a different backend)
                    const PROVISIONING_TIMEOUT_MS = parseInt(process.env.PROVISIONING_TIMEOUT_MS || '300000');
                    const elapsed = Date.now() - new Date(store.createdAt).getTime();
                    remainingTime = Math.max(0, PROVISIONING_TIMEOUT_MS - elapsed);
                }
            }

            // Get per-store provision time from lifecycle events
            const provisionTime = storeState.getStoreProvisionTime(store.id);

            return {
                ...store,
                status: effectiveStatus,
                failureReason,
                provisioningStartedAt: state?.provisioningStartedAt || store.createdAt || null,
                remainingTime,
                provisionTime: provisionTime?.formatted || null,
                provisionTimeMs: provisionTime?.ms || null,
                lifecycleEvents: state?.events || []
            };
        });

        res.json({ stores: enhancedStores, readOnly: false });
    } catch (err) {
        next(err);
    }
});

/**
 * GET /api/v1/stores/:id
 * Get detailed store information
 * Response: { id, name, type, status, url, resources, events, createdAt, failureReason, lifecycleEvents }
 */
router.get('/:id', async (req, res, next) => {
    try {
        const { id } = req.params;
        const store = await provisioner.getStore(id);

        if (!store) {
            return res.status(404).json({ error: 'Store not found' });
        }

        // Merge storeState data
        const state = storeState.getStoreState(id);

        // Derive status: K8s pods are source of truth for terminal failures
        let effectiveStatus = store.status;
        let failureReason = null;

        // Check pods for terminal failures (CrashLoopBackOff, ImagePullBackOff, etc.)
        const pods = store.resources?.pods || [];
        const terminalFailure = pods.find(p => p.isTerminalFailure);
        if (terminalFailure) {
            effectiveStatus = 'Failed';
            failureReason = terminalFailure.failureReason;
        } else if (state?.status === 'FAILED') {
            // Fall back to storeState failure reason
            effectiveStatus = 'Failed';
            failureReason = state.failureReason;
        }

        // Compute remaining provisioning time
        let remainingTime = null;
        if (effectiveStatus === 'Provisioning') {
            if (state?.status === 'PROVISIONING') {
                remainingTime = storeState.getRemainingProvisioningTime(id);
            } else if (store.createdAt) {
                const PROVISIONING_TIMEOUT_MS = parseInt(process.env.PROVISIONING_TIMEOUT_MS || '300000');
                const elapsed = Date.now() - new Date(store.createdAt).getTime();
                remainingTime = Math.max(0, PROVISIONING_TIMEOUT_MS - elapsed);
            }
        }

        res.json({
            ...store,
            status: effectiveStatus,
            failureReason,
            provisioningStartedAt: state?.provisioningStartedAt || store.createdAt || null,
            remainingTime,
            lifecycleEvents: state?.events || []
        });
    } catch (err) {
        next(err);
    }
});

/**
 * DELETE /api/v1/stores/:id
 * Delete a store (async operation)
 * Response: 202 { message: 'Store deletion started' }
 */
router.delete('/:id', requireAuth, async (req, res, next) => {
    try {
        const { id } = req.params;

        // Check if store exists
        const store = await provisioner.getStore(id);
        if (!store) {
            return res.status(404).json({ error: 'Store not found' });
        }

        // Verify ownership - user can only delete their own stores
        if (store.ownerId && store.ownerId !== req.user.userId) {
            logger.warn('Unauthorized delete attempt', {
                storeId: id,
                ownerId: store.ownerId,
                requesterId: req.user.userId
            });
            return res.status(403).json({
                error: 'Forbidden',
                message: 'You can only delete stores you own'
            });
        }

        logger.info('Deleting store', { storeId: id, userId: req.user.userId });

        // Log audit event
        audit.logStoreDelete(req.user.userId, req.user.email, id, audit.AuditStatus.STARTED);

        // Start deletion (async - don't await)
        provisioner.deleteStore(id).catch(err => {
            logger.error('Deletion failed', { storeId: id, error: err.message });
            audit.logStoreDelete(req.user.userId, req.user.email, id, audit.AuditStatus.FAILED);
        });

        res.status(202).json({
            message: 'Store deletion started'
        });
    } catch (err) {
        next(err);
    }
});

/**
 * GET /api/v1/stores/:id/events
 * Get store events/activity log
 * Response: [{ type, reason, message, timestamp }]
 */
router.get('/:id/events', async (req, res, next) => {
    try {
        const { id } = req.params;
        const events = await kubernetes.getNamespaceEvents(`store-${id}`);
        res.json(events);
    } catch (err) {
        next(err);
    }
});

export default router;
