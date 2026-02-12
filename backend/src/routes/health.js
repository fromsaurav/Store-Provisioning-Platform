import { Router } from 'express';

const router = Router();

/**
 * GET /health
 * Health check endpoint for Kubernetes probes
 */
router.get('/', (req, res) => {
    res.json({ status: 'ok', timestamp: new Date().toISOString() });
});

/**
 * GET /health/ready
 * Readiness probe - checks if service is ready to accept traffic
 */
router.get('/ready', (req, res) => {
    // TODO: Add checks for K8s API connectivity if needed
    res.json({ status: 'ready', timestamp: new Date().toISOString() });
});

/**
 * GET /health/live
 * Liveness probe - checks if service is alive
 */
router.get('/live', (req, res) => {
    res.json({ status: 'alive', timestamp: new Date().toISOString() });
});

export default router;
