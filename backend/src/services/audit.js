import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { logger } from '../utils/logger.js';

// Get directory for audit logs
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// Audit log file path - persists across restarts
const AUDIT_LOG_DIR = process.env.AUDIT_LOG_DIR || path.join(__dirname, '../../data');
const AUDIT_LOG_FILE = path.join(AUDIT_LOG_DIR, 'audit.json');

// Ensure data directory exists
if (!fs.existsSync(AUDIT_LOG_DIR)) {
    fs.mkdirSync(AUDIT_LOG_DIR, { recursive: true });
}

// Action types
export const AuditAction = {
    CREATE_STORE: 'CREATE_STORE',
    DELETE_STORE: 'DELETE_STORE',
    LOGIN: 'LOGIN',
    LOGOUT: 'LOGOUT'
};

// Status types
export const AuditStatus = {
    STARTED: 'STARTED',
    SUCCESS: 'SUCCESS',
    FAILED: 'FAILED',
    QUOTA_EXCEEDED: 'QUOTA_EXCEEDED'
};

/**
 * Read audit logs from file
 * @returns {Array} - Array of audit log entries
 */
function readAuditLogs() {
    try {
        if (fs.existsSync(AUDIT_LOG_FILE)) {
            const data = fs.readFileSync(AUDIT_LOG_FILE, 'utf8');
            return JSON.parse(data);
        }
    } catch (err) {
        logger.error('Failed to read audit logs', { error: err.message });
    }
    return [];
}

/**
 * Write audit logs to file
 * @param {Array} logs - Array of audit log entries
 */
function writeAuditLogs(logs) {
    try {
        fs.writeFileSync(AUDIT_LOG_FILE, JSON.stringify(logs, null, 2));
    } catch (err) {
        logger.error('Failed to write audit logs', { error: err.message });
    }
}

/**
 * Log an audit event
 * @param {object} entry - Audit log entry
 */
export function logAuditEvent(entry) {
    const auditEntry = {
        id: `audit-${Date.now()}-${Math.random().toString(36).substr(2, 9)}`,
        timestamp: new Date().toISOString(),
        ...entry
    };

    // Log to console/winston
    logger.info('Audit event', auditEntry);

    // Persist to file
    const logs = readAuditLogs();
    logs.push(auditEntry);

    // Keep only last 1000 entries to prevent unbounded growth
    const MAX_LOGS = parseInt(process.env.MAX_AUDIT_LOGS) || 1000;
    if (logs.length > MAX_LOGS) {
        logs.splice(0, logs.length - MAX_LOGS);
    }

    writeAuditLogs(logs);

    return auditEntry;
}

/**
 * Log store creation
 */
export function logStoreCreate(userId, email, storeId, storeName, status) {
    return logAuditEvent({
        action: AuditAction.CREATE_STORE,
        userId,
        email,
        storeId,
        storeName,
        status
    });
}

/**
 * Log store deletion
 */
export function logStoreDelete(userId, email, storeId, status) {
    return logAuditEvent({
        action: AuditAction.DELETE_STORE,
        userId,
        email,
        storeId,
        status
    });
}

/**
 * Get audit logs with optional filters
 * @param {object} filters - Optional filters (userId, action, storeId)
 * @param {number} limit - Max number of logs to return (default 100)
 * @returns {Array} - Filtered audit logs (newest first)
 */
export function getAuditLogs(filters = {}, limit = 100) {
    let logs = readAuditLogs();

    // Apply filters
    if (filters.userId) {
        logs = logs.filter(log => log.userId === filters.userId);
    }
    if (filters.action) {
        logs = logs.filter(log => log.action === filters.action);
    }
    if (filters.storeId) {
        logs = logs.filter(log => log.storeId === filters.storeId);
    }

    // Return newest first, limited
    return logs.reverse().slice(0, limit);
}

/**
 * Get audit logs for a specific user
 */
export function getUserAuditLogs(userId, limit = 50) {
    return getAuditLogs({ userId }, limit);
}
