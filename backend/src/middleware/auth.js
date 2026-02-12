import jwt from 'jsonwebtoken';
import { logger } from '../utils/logger.js';

// JWT secret - in production, use a proper secret management
const JWT_SECRET = process.env.JWT_SECRET || 'urumi-platform-jwt-secret-change-in-production';
const JWT_EXPIRY = process.env.JWT_EXPIRY || '24h';

/**
 * Generate a signed JWT for authenticated user
 */
export function generateToken(user) {
    const payload = {
        userId: user.id,       // Google sub (unique identifier)
        email: user.email,
        name: user.displayName || user.name
    };

    return jwt.sign(payload, JWT_SECRET, { expiresIn: JWT_EXPIRY });
}

/**
 * Verify JWT token and extract user info
 */
export function verifyToken(token) {
    try {
        return jwt.verify(token, JWT_SECRET);
    } catch (err) {
        return null;
    }
}

/**
 * Express middleware to require authentication
 * Extracts JWT from Authorization header (Bearer token)
 */
export function requireAuth(req, res, next) {
    const authHeader = req.headers.authorization;

    if (!authHeader || !authHeader.startsWith('Bearer ')) {
        return res.status(401).json({ error: 'Authentication required' });
    }

    const token = authHeader.substring(7); // Remove 'Bearer ' prefix
    const decoded = verifyToken(token);

    if (!decoded) {
        return res.status(401).json({ error: 'Invalid or expired token' });
    }

    // Attach user info to request
    req.user = decoded;
    logger.info('Authenticated request', { userId: decoded.userId, email: decoded.email });
    next();
}

/**
 * Optional auth middleware - attaches user if token present, but doesn't require it
 */
export function optionalAuth(req, res, next) {
    const authHeader = req.headers.authorization;

    if (authHeader && authHeader.startsWith('Bearer ')) {
        const token = authHeader.substring(7);
        const decoded = verifyToken(token);
        if (decoded) {
            req.user = decoded;
        }
    }

    next();
}

export { JWT_SECRET };
