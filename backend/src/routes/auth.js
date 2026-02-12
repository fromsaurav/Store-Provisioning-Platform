import express from 'express';
import passport from 'passport';
import { Strategy as GoogleStrategy } from 'passport-google-oauth20';
import { generateToken, verifyToken } from '../middleware/auth.js';
import { logger } from '../utils/logger.js';

const router = express.Router();

// Google OAuth configuration
const GOOGLE_CLIENT_ID = process.env.GOOGLE_CLIENT_ID;
const GOOGLE_CLIENT_SECRET = process.env.GOOGLE_CLIENT_SECRET;
const CALLBACK_URL = process.env.GOOGLE_CALLBACK_URL || 'http://localhost:3000/auth/google/callback';
const FRONTEND_URL = process.env.FRONTEND_URL || 'http://localhost:5173';

// Configure Passport Google Strategy
if (GOOGLE_CLIENT_ID && GOOGLE_CLIENT_SECRET) {
    passport.use(new GoogleStrategy({
        clientID: GOOGLE_CLIENT_ID,
        clientSecret: GOOGLE_CLIENT_SECRET,
        callbackURL: CALLBACK_URL
    }, (accessToken, refreshToken, profile, done) => {
        // Extract user info from Google profile
        const user = {
            id: profile.id,              // Google 'sub' - unique identifier
            email: profile.emails?.[0]?.value,
            displayName: profile.displayName,
            picture: profile.photos?.[0]?.value
        };
        logger.info('Google OAuth successful', { userId: user.id, email: user.email });
        return done(null, user);
    }));
} else {
    logger.warn('Google OAuth not configured - GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET required');
}

// Serialize/deserialize for session (minimal, we mainly use JWT)
passport.serializeUser((user, done) => done(null, user));
passport.deserializeUser((user, done) => done(null, user));

/**
 * GET /auth/google
 * Initiates Google OAuth flow
 * IMPORTANT: Destroy any existing session before starting new OAuth flow
 * to prevent old user data from leaking to new login
 */
router.get('/google', (req, res, next) => {
    // Destroy any existing session to ensure clean OAuth flow
    if (req.session) {
        req.session.destroy((err) => {
            if (err) {
                logger.warn('Failed to destroy session before OAuth', { error: err.message });
            }
        });
    }
    // Clear any passport user
    req.logout((err) => {
        if (err) {
            logger.warn('Failed to logout before OAuth', { error: err.message });
        }
    });
    // Proceed with OAuth
    passport.authenticate('google', {
        scope: ['profile', 'email'],
        prompt: 'select_account'  // Always show account picker
    })(req, res, next);
});

/**
 * GET /auth/google/callback
 * Google OAuth callback - issues JWT and redirects to frontend
 */
router.get('/google/callback',
    passport.authenticate('google', {
        failureRedirect: `${FRONTEND_URL}?auth=error`,
        session: false  // We use JWT, not sessions
    }),
    (req, res) => {
        // Generate JWT for the authenticated user
        const token = generateToken(req.user);

        logger.info('Issuing JWT after Google OAuth', { userId: req.user.id });

        // Redirect to frontend with token
        // Frontend will extract token from URL and store it
        res.redirect(`${FRONTEND_URL}?token=${token}`);
    }
);

/**
 * GET /auth/me
 * Returns current user info from JWT
 */
router.get('/me', (req, res) => {
    const authHeader = req.headers.authorization;

    if (!authHeader || !authHeader.startsWith('Bearer ')) {
        return res.status(401).json({ error: 'Not authenticated' });
    }

    const token = authHeader.substring(7);
    const decoded = verifyToken(token);

    if (!decoded) {
        return res.status(401).json({ error: 'Invalid token' });
    }

    res.json({
        userId: decoded.userId,
        email: decoded.email,
        name: decoded.name
    });
});

/**
 * POST /auth/logout
 * Client-side logout - just for logging purposes
 */
router.post('/logout', (req, res) => {
    logger.info('User logout requested');
    res.json({ message: 'Logged out successfully' });
});

export default router;
