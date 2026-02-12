import { Router } from 'express';
import * as provisioner from '../services/provisioner.js';
import * as storeState from '../services/storeState.js';
import { verifyToken } from '../middleware/auth.js';

const router = Router();

/**
 * GET /api/v1/metrics
 * Get platform metrics for the authenticated user only
 * - If JWT exists: returns metrics for user's stores only
 * - If no JWT: returns empty/zero metrics
 * Response: { storesTotal, storesReady, storesFailed, storesProvisioning, storesTimedOut, avgProvisioningDuration }
 */
router.get('/', async (req, res, next) => {
    try {
        // Extract and verify JWT manually (strict user isolation)
        const authHeader = req.headers.authorization;
        let user = null;

        if (authHeader && authHeader.startsWith('Bearer ')) {
            const token = authHeader.substring(7);
            user = verifyToken(token);
        }

        // If no valid JWT, return empty metrics
        if (!user) {
            return res.json({
                storesTotal: 0,
                storesReady: 0,
                storesProvisioning: 0,
                storesFailed: 0,
                storesDeleting: 0,
                storesTimedOut: 0,
                avgProvisioningDuration: null,
                avgProvisioningDurationMs: null
            });
        }

        // Get user-specific metrics from Kubernetes state
        const k8sMetrics = await provisioner.getMetrics(user.userId);

        // Get user-specific metrics from storeState (lifecycle-event-based provision times)
        const stateMetrics = storeState.getStoreMetrics(user.userId);

        res.json({
            ...k8sMetrics,
            storesTimedOut: stateMetrics.totalTimedOut,
            avgProvisioningDuration: stateMetrics.avgProvisioningDurationFormatted,
            avgProvisioningDurationMs: stateMetrics.avgProvisioningDurationMs
        });
    } catch (err) {
        next(err);
    }
});

export default router;
