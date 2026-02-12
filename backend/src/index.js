import 'dotenv/config';
import express from 'express';
import helmet from 'helmet';
import cors from 'cors';
import session from 'express-session';
import passport from 'passport';

import storesRouter from './routes/stores.js';
import metricsRouter from './routes/metrics.js';
import healthRouter from './routes/health.js';
import authRouter from './routes/auth.js';
import * as storeState from './services/storeState.js';
import * as provisioner from './services/provisioner.js';

// Import logger from shared module (re-export for backwards compatibility)
import { logger } from './utils/logger.js';
export { logger };

const app = express();
const PORT = process.env.PORT || 3000;

// Middleware
app.use(helmet({
    contentSecurityPolicy: false  // Allow OAuth redirects
}));

// CORS configuration - allow frontend origins
app.use(cors({
    origin: [
        'http://localhost:5173',     // Vite dev server
        'http://localhost:3000',     // Backend (for OAuth)
        'http://platform.local',     // Kubernetes ingress
        process.env.FRONTEND_URL
    ].filter(Boolean),
    credentials: true
}));

app.use(express.json());

// Session for Passport OAuth (minimal, just for OAuth flow)
app.use(session({
    secret: process.env.SESSION_SECRET || 'urumi-session-secret',
    resave: false,
    saveUninitialized: false,
    cookie: {
        secure: false,  // Set to true in production with HTTPS
        maxAge: 60000   // 1 minute - just for OAuth flow
    }
}));

// Initialize Passport
app.use(passport.initialize());
app.use(passport.session());

// Request logging
app.use((req, res, next) => {
    logger.info(`${req.method} ${req.path}`, {
        query: req.query,
        ip: req.ip
    });
    next();
});

// Routes
app.use('/auth', authRouter);
app.use('/api/v1/stores', storesRouter);
app.use('/api/v1/metrics', metricsRouter);
app.use('/health', healthRouter);

// Error handler
app.use((err, req, res, next) => {
    logger.error('Unhandled error', { error: err.message, stack: err.stack });
    res.status(500).json({
        error: 'Internal server error',
        message: process.env.NODE_ENV === 'development' ? err.message : undefined
    });
});

// Graceful shutdown
let server;
const shutdown = (signal) => {
    logger.info(`Received ${signal}, shutting down gracefully`);
    if (server) {
        server.close(() => {
            logger.info('HTTP server closed');
            process.exit(0);
        });
    }
};

process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));

/**
 * Startup reconciliation - sync storeState with Kubernetes reality
 * This ensures no orphaned provisioning states after restart
 */
async function runStartupReconciliation() {
    try {
        logger.info('Running startup reconciliation with Kubernetes...');
        const k8sStores = await provisioner.getStoresForReconciliation();
        storeState.reconcileWithK8s(k8sStores);
    } catch (err) {
        logger.error('Startup reconciliation failed', { error: err.message });
        // Non-fatal: continue startup even if reconciliation fails
    }
}

// Start server
server = app.listen(PORT, async () => {
    logger.info(`Backend server running on port ${PORT}`);
    logger.info(`Google OAuth: ${process.env.GOOGLE_CLIENT_ID ? 'Configured' : 'Not configured'}`);

    // Run startup reconciliation with K8s
    await runStartupReconciliation();

    // Start periodic timeout checker (every 30 seconds)
    setInterval(() => {
        storeState.checkProvisioningTimeouts((storeId) => {
            logger.warn('Store marked as timed out', { storeId });
        });
    }, 30000);

    // Check immediately on startup (for restart-safe timeout detection)
    storeState.checkProvisioningTimeouts((storeId) => {
        logger.warn('Store marked as timed out (on startup)', { storeId });
    });
});

export default app;
