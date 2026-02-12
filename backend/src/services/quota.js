import { logger } from '../utils/logger.js';
import * as kubernetes from './kubernetes.js';

// Configuration
const MAX_STORES_PER_USER = parseInt(process.env.MAX_STORES_PER_USER) || 3;

/**
 * Get count of stores owned by a user
 * @param {string} userId - User's Google ID
 * @returns {Promise<number>} - Number of stores owned by user
 */
export async function getUserStoreCount(userId) {
    try {
        const namespaces = await kubernetes.listNamespaces();

        // Filter namespaces owned by this user
        const userStores = namespaces.filter(ns =>
            ns.metadata?.labels?.['urumi.ai/owner-id'] === userId
        );

        return userStores.length;
    } catch (err) {
        logger.error('Failed to get user store count', { userId, error: err.message });
        throw err;
    }
}

/**
 * Check if user can create a new store (quota check)
 * @param {string} userId - User's Google ID
 * @returns {Promise<{allowed: boolean, current: number, max: number, remaining: number}>}
 */
export async function checkUserQuota(userId) {
    const currentCount = await getUserStoreCount(userId);
    const allowed = currentCount < MAX_STORES_PER_USER;

    return {
        allowed,
        current: currentCount,
        max: MAX_STORES_PER_USER,
        remaining: Math.max(0, MAX_STORES_PER_USER - currentCount)
    };
}

/**
 * Get quota configuration
 */
export function getQuotaConfig() {
    return {
        maxStoresPerUser: MAX_STORES_PER_USER
    };
}

export { MAX_STORES_PER_USER };
