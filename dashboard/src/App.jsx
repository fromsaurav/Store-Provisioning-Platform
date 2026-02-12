import { useState, useEffect, useCallback, useRef } from 'react';

const API_BASE = '/api/v1';
const AUTH_BASE = '/auth';

// Auth helper functions
const getToken = () => localStorage.getItem('urumi_jwt');
const setToken = (token) => localStorage.setItem('urumi_jwt', token);
const clearToken = () => localStorage.removeItem('urumi_jwt');

// Check if running in local dev environment (where full dashboard features are available)
const isLocalhost = () => {
    const hostname = window.location.hostname;
    return hostname === 'localhost' || hostname === '127.0.0.1' || hostname === 'platform.local';
};

// Format remaining time as MM:SS
function formatTime(ms) {
    if (!ms || ms <= 0) return '0:00';
    const seconds = Math.floor(ms / 1000);
    const minutes = Math.floor(seconds / 60);
    const secs = seconds % 60;
    return `${minutes}:${secs.toString().padStart(2, '0')}`;
}

// Format duration in ms to human readable
function formatDuration(ms) {
    if (!ms) return 'N/A';
    const seconds = Math.floor(ms / 1000);
    if (seconds < 60) return `${seconds}s`;
    const minutes = Math.floor(seconds / 60);
    const secs = seconds % 60;
    return `${minutes}m ${secs}s`;
}

function App() {
    const [user, setUser] = useState(null);
    const [quota, setQuota] = useState(null);
    const [stores, setStores] = useState([]);
    const [readOnly, setReadOnly] = useState(false);  // Track if response is readOnly
    const [metrics, setMetrics] = useState(null);
    const [showCreateModal, setShowCreateModal] = useState(false);
    const [selectedStore, setSelectedStore] = useState(null);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState(null);
    const [toasts, setToasts] = useState([]);

    // Track previous store statuses for detecting transitions
    const prevStoresRef = useRef({});

    // Timer state for smooth countdown
    const [tick, setTick] = useState(0);

    // Add toast notification
    const addToast = useCallback((message, type = 'success') => {
        const id = Date.now();
        setToasts(prev => [...prev, { id, message, type }]);
        setTimeout(() => {
            setToasts(prev => prev.filter(t => t.id !== id));
        }, 5000);
    }, []);

    // Token version to track when token changes (for refetch trigger)
    const [tokenVersion, setTokenVersion] = useState(0);

    // Check for token in URL (OAuth callback redirect)
    useEffect(() => {
        const params = new URLSearchParams(window.location.search);
        const token = params.get('token');
        if (token) {
            // CRITICAL: New sign-in - clear ALL cached state before setting new token
            // This ensures Account B doesn't see Account A's cached stores
            setUser(null);
            setQuota(null);
            setStores([]);  // Clear cached stores immediately
            setMetrics(null);  // Clear cached metrics
            setReadOnly(false);
            prevStoresRef.current = {};  // Clear previous stores ref

            // Set new token and update URL
            setToken(token);
            window.history.replaceState({}, document.title, window.location.pathname);

            // Increment token version to trigger refetch with new token
            setTokenVersion(v => v + 1);
        }
    }, []);

    // Tick every second for smooth countdown
    useEffect(() => {
        const interval = setInterval(() => {
            setTick(t => t + 1);
        }, 1000);
        return () => clearInterval(interval);
    }, []);

    // Fetch user info
    const fetchUser = useCallback(async () => {
        const token = getToken();
        if (!token) {
            setUser(null);
            setLoading(false);
            return;
        }

        try {
            const res = await fetch(`${AUTH_BASE}/me`, {
                headers: { 'Authorization': `Bearer ${token}` }
            });

            if (res.ok) {
                const userData = await res.json();
                setUser(userData);
            } else {
                clearToken();
                setUser(null);
            }
        } catch (err) {
            console.error('Failed to fetch user', err);
            setUser(null);
        }
    }, []);

    // Fetch quota
    const fetchQuota = useCallback(async () => {
        const token = getToken();
        if (!token) return;

        try {
            const res = await fetch(`${API_BASE}/stores/quota`, {
                headers: { 'Authorization': `Bearer ${token}` }
            });
            if (res.ok) {
                setQuota(await res.json());
            }
        } catch (err) {
            console.error('Failed to fetch quota', err);
        }
    }, []);

    // Fetch stores and metrics
    const fetchData = useCallback(async () => {
        try {
            // CRITICAL: Always send JWT token if available for user isolation
            const token = getToken();
            const headers = token ? { 'Authorization': `Bearer ${token}` } : {};

            const [storesRes, metricsRes] = await Promise.all([
                fetch(`${API_BASE}/stores`, { headers }),
                fetch(`${API_BASE}/metrics`, { headers })
            ]);

            if (!storesRes.ok || !metricsRes.ok) {
                throw new Error('Failed to fetch data');
            }

            // Handle new response format: { stores: [...], readOnly: boolean }
            const storesData = await storesRes.json();
            const newStores = storesData.stores || [];
            setReadOnly(storesData.readOnly === true);

            // Detect stores that just became Ready
            const prev = prevStoresRef.current;
            newStores.forEach(store => {
                const prevStore = prev[store.id];
                if (prevStore &&
                    prevStore.status.toLowerCase() === 'provisioning' &&
                    store.status.toLowerCase() === 'ready') {
                    // Calculate provision time
                    const provisionTime = store.provisioningStartedAt
                        ? Date.now() - new Date(store.provisioningStartedAt).getTime()
                        : null;
                    addToast(`✅ Store "${store.name}" is ready! Provisioned in ${formatDuration(provisionTime)}`);
                }
            });

            // Update prev stores ref
            const newPrev = {};
            newStores.forEach(s => { newPrev[s.id] = s; });
            prevStoresRef.current = newPrev;

            setStores(newStores);
            setMetrics(await metricsRes.json());
            setError(null);
        } catch (err) {
            setError(err.message);
        } finally {
            setLoading(false);
        }
    }, [addToast]);

    // Initial load and on new sign-in (tokenVersion changes)
    useEffect(() => {
        fetchUser();
    }, [fetchUser, tokenVersion]);

    // Fetch data after user is loaded
    useEffect(() => {
        fetchData();
        fetchQuota();
        // Poll every 5 seconds
        const interval = setInterval(() => {
            fetchData();
            fetchQuota();
        }, 5000);
        return () => clearInterval(interval);
    }, [fetchData, fetchQuota]);

    // Create store
    const createStore = async (name, type) => {
        const token = getToken();
        if (!token) {
            alert('Please sign in to create a store');
            return;
        }

        try {
            const res = await fetch(`${API_BASE}/stores`, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'Authorization': `Bearer ${token}`
                },
                body: JSON.stringify({ name, type })
            });

            const data = await res.json();

            if (!res.ok) {
                throw new Error(data.message || data.error || 'Failed to create store');
            }

            setShowCreateModal(false);
            addToast(`🚀 Store "${name}" creation started!`, 'info');
            fetchData();
            fetchQuota();
        } catch (err) {
            alert(err.message);
        }
    };

    // Delete store
    const deleteStore = async (id) => {
        const token = getToken();
        if (!token) {
            alert('Please sign in to delete a store');
            return;
        }

        if (!confirm('Are you sure you want to delete this store?')) return;

        try {
            const res = await fetch(`${API_BASE}/stores/${id}`, {
                method: 'DELETE',
                headers: { 'Authorization': `Bearer ${token}` }
            });
            if (!res.ok) {
                const data = await res.json();
                throw new Error(data.error || 'Failed to delete store');
            }
            fetchData();
            fetchQuota();
            setSelectedStore(null);
        } catch (err) {
            alert(err.message);
        }
    };

    // Sign in with Google
    const handleSignIn = () => {
        window.location.href = `${AUTH_BASE}/google`;
    };

    // Sign out - clear ALL cached state for strict isolation
    const handleSignOut = () => {
        clearToken();
        setUser(null);
        setQuota(null);
        setStores([]);  // Clear cached stores immediately
        setReadOnly(true);  // Mark as read-only mode
        prevStoresRef.current = {};  // Clear previous stores ref
        // Force refetch to get empty/readOnly response from backend
        fetchData();
    };

    return (
        <div className="app">
            {/* Toast notifications */}
            <div className="toast-container">
                {toasts.map(toast => (
                    <div key={toast.id} className={`toast toast-${toast.type}`}>
                        {toast.message}
                    </div>
                ))}
            </div>

            <header>
                <div className="logo">
                    <div className="logo-icon">U</div>
                    <h1>Urumi Store Platform</h1>
                </div>
                <div className="header-right">
                    {user ? (
                        <>
                            <div className="user-info">
                                <span className="user-name">{user.name}</span>
                                {quota && (
                                    <span className="user-quota">
                                        {quota.remaining}/{quota.max} stores left
                                    </span>
                                )}
                            </div>
                            <button className="btn btn-primary" onClick={() => setShowCreateModal(true)} disabled={quota && !quota.allowed}>
                                + Create Store
                            </button>
                            <button className="btn btn-secondary" onClick={handleSignOut}>
                                Sign Out
                            </button>
                        </>
                    ) : getToken() && !readOnly ? (
                        <>
                            <div className="user-info">
                                {quota && (
                                    <span className="user-quota">
                                        {quota.remaining}/{quota.max} stores left
                                    </span>
                                )}
                            </div>
                            <button className="btn btn-primary" onClick={() => setShowCreateModal(true)} disabled={quota && !quota.allowed}>
                                + Create Store
                            </button>
                            <button className="btn btn-secondary" onClick={handleSignOut}>
                                Sign Out
                            </button>
                        </>
                    ) : isLocalhost() ? (
                        <button className="btn btn-google" onClick={handleSignIn}>
                            <svg className="google-icon" viewBox="0 0 24 24" width="18" height="18">
                                <path fill="#4285F4" d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z" />
                                <path fill="#34A853" d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z" />
                                <path fill="#FBBC05" d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.07H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.93l2.85-2.22.81-.62z" />
                                <path fill="#EA4335" d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.07l3.66 2.84c.87-2.6 3.3-4.53 6.16-4.53z" />
                            </svg>
                            Sign in with Google
                        </button>
                    ) : (
                        <div className="read-only-badge">
                            👁️ Read-only mode
                        </div>
                    )}
                </div>
            </header>

            {/* Metrics */}
            {metrics && (
                <div className={`metrics-bar ${!user && isLocalhost() ? 'metrics-blurred' : ''}`}>
                    <div className="metric-card">
                        <div className="metric-label">Total Stores</div>
                        <div className="metric-value">{metrics.storesTotal}</div>
                    </div>
                    <div className="metric-card">
                        <div className="metric-label">Ready</div>
                        <div className="metric-value ready">{metrics.storesReady}</div>
                    </div>
                    <div className="metric-card">
                        <div className="metric-label">Provisioning</div>
                        <div className="metric-value provisioning">{metrics.storesProvisioning}</div>
                    </div>
                    <div className="metric-card">
                        <div className="metric-label">Failed</div>
                        <div className="metric-value failed">{metrics.storesFailed}</div>
                    </div>
                    {metrics.avgProvisioningDuration && metrics.avgProvisioningDuration !== 'N/A' && (
                        <div className="metric-card">
                            <div className="metric-label">Avg Provision Time</div>
                            <div className="metric-value">{metrics.avgProvisioningDuration}</div>
                        </div>
                    )}
                    {quota && (
                        <div className="metric-card">
                            <div className="metric-label">Your Quota</div>
                            <div className="metric-value">{quota.remaining}/{quota.max}</div>
                        </div>
                    )}
                </div>
            )}

            {/* Not signed in notice - only show on localhost where OAuth works */}
            {!user && !loading && isLocalhost() && (
                <div className="auth-notice-prominent">
                    <div className="auth-notice-icon">🔐</div>
                    <div className="auth-notice-content">
                        <h3>Sign in to Access Full Features</h3>
                        <p>View store details, create new stores, and manage your deployments</p>
                        <button className="btn btn-google btn-lg" onClick={handleSignIn}>
                            <svg className="google-icon" viewBox="0 0 24 24" width="20" height="20">
                                <path fill="#4285F4" d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z" />
                                <path fill="#34A853" d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z" />
                                <path fill="#FBBC05" d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.07H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.93l2.85-2.22.81-.62z" />
                                <path fill="#EA4335" d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.07l3.66 2.84c.87-2.6 3.3-4.53 6.16-4.53z" />
                            </svg>
                            Sign in with Google
                        </button>
                    </div>
                </div>
            )}

            {/* Stores */}
            <div className="stores-header">
                <h2>Stores</h2>
            </div>

            {loading ? (
                <div className="empty-state">
                    <div className="spinner" style={{ margin: '0 auto' }}></div>
                </div>
            ) : error ? (
                <div className="empty-state">
                    <h3>Error loading stores</h3>
                    <p>{error}</p>
                </div>
            ) : stores.length === 0 ? (
                <div className="empty-state">
                    <h3>{readOnly ? '🔐 Login Required' : 'No stores yet'}</h3>
                    <p>{readOnly ? 'Sign in to view and manage your stores' : (user ? 'Create your first store to get started' : 'Sign in to create stores')}</p>
                </div>
            ) : (
                <div className={`stores-grid-wrapper ${!user && isLocalhost() ? 'logged-out' : ''}`}>
                    <div className={`stores-grid ${!user && isLocalhost() ? 'blurred' : ''}`}>
                        {stores.map(store => (
                            <StoreCard
                                key={store.id}
                                store={store}
                                isLoggedIn={!!user || !isLocalhost()}
                                tick={tick}
                                onSelect={() => setSelectedStore(store)}
                                onDelete={() => deleteStore(store.id)}
                                canDelete={!!user}
                            />
                        ))}
                    </div>
                    {/* Blur overlay - only show on localhost where OAuth works */}
                    {!user && isLocalhost() && (
                        <div className="blur-overlay">
                            <div className="blur-overlay-content">
                                <span className="blur-lock-icon">🔒</span>
                                <p>Sign in to view and manage stores</p>
                            </div>
                        </div>
                    )}
                </div>
            )}

            {/* Create Modal */}
            {showCreateModal && (
                <CreateStoreModal
                    onClose={() => setShowCreateModal(false)}
                    onCreate={createStore}
                    quota={quota}
                />
            )}

            {/* Store Detail Modal */}
            {selectedStore && (
                <StoreDetailModal
                    storeId={selectedStore.id}
                    onClose={() => setSelectedStore(null)}
                    onDelete={() => deleteStore(selectedStore.id)}
                    canDelete={!!user}
                />
            )}
        </div>
    );
}

function StoreCard({ store, isLoggedIn, tick, onSelect, onDelete, canDelete }) {
    const isFailed = store.status.toLowerCase() === 'failed';
    const isProvisioning = store.status.toLowerCase() === 'provisioning';
    const isTimeout = store.failureReason?.includes('timed out');

    // Calculate live remaining time (ticks down every second)
    const [localRemaining, setLocalRemaining] = useState(store.remainingTime);

    useEffect(() => {
        if (store.remainingTime !== null) {
            setLocalRemaining(store.remainingTime);
        }
    }, [store.remainingTime]);

    useEffect(() => {
        // Decrement every second when provisioning
        if (isProvisioning && localRemaining !== null && localRemaining > 0) {
            setLocalRemaining(prev => Math.max(0, (prev || 0) - 1000));
        }
    }, [tick, isProvisioning]);

    return (
        <div className={`store-card ${!isLoggedIn ? 'store-card-blurred' : ''}`} onClick={onSelect}>
            <div className="store-header">
                <div>
                    <div className="store-name">{isLoggedIn ? store.name : '••••••••'}</div>
                    <div className="store-type">{store.type}</div>
                </div>
                <span className={`status-badge ${store.status.toLowerCase()}`}>
                    {store.status}
                </span>
            </div>

            {/* Provisioning countdown - smooth 1-second updates */}
            {isProvisioning && localRemaining !== null && (
                <div className="provisioning-timer">
                    <span className="timer-pulse"></span>
                    ⏱️ Time remaining: <strong>{formatTime(localRemaining)}</strong>
                </div>
            )}

            {/* Failure alert with clear reason */}
            {isFailed && (
                <div className={`failure-alert ${isTimeout ? 'timeout' : ''}`}>
                    <div className="failure-alert-title">
                        {isTimeout ? '⏰ Timeout' : '❌ Failed'}
                    </div>
                    {store.failureReason && (
                        <div className="failure-alert-reason">
                            {store.failureReason.length > 80
                                ? store.failureReason.substring(0, 80) + '...'
                                : store.failureReason}
                        </div>
                    )}
                </div>
            )}

            <div className={`store-url ${!isLoggedIn ? 'blurred-text' : ''}`}>
                {isLoggedIn ? store.url : '••••••••••••••••••'}
            </div>
            <div className="store-meta">
                Created: {isLoggedIn ? new Date(store.createdAt).toLocaleString() : '••••••••••'}
            </div>
            {isLoggedIn && store.provisionTime && store.status === 'Ready' && (
                <div className="store-meta" style={{ color: '#888', fontSize: '0.82rem' }}>
                    ⏱ Provisioned in {store.provisionTime}
                </div>
            )}

            {isLoggedIn && (
                <div className="store-actions" onClick={e => e.stopPropagation()}>
                    {store.status === 'Ready' && (
                        <a
                            href={store.url}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="btn btn-secondary btn-sm"
                        >
                            Open Store
                        </a>
                    )}
                    {canDelete && (
                        <button className="btn btn-danger btn-sm" onClick={onDelete}>
                            Delete
                        </button>
                    )}
                </div>
            )}
        </div>
    );
}

function CreateStoreModal({ onClose, onCreate, quota }) {
    const [name, setName] = useState('');
    const [type, setType] = useState('woocommerce');
    const [submitting, setSubmitting] = useState(false);

    const handleSubmit = async (e) => {
        e.preventDefault();
        if (!name.trim()) return;
        setSubmitting(true);
        await onCreate(name.trim(), type);
        setSubmitting(false);
    };

    return (
        <div className="modal-overlay" onClick={onClose}>
            <div className="modal" onClick={e => e.stopPropagation()}>
                <h2>Create New Store</h2>
                {quota && (
                    <div className="quota-notice">
                        You have {quota.remaining} of {quota.max} stores remaining
                    </div>
                )}
                <form onSubmit={handleSubmit}>
                    <div className="form-group">
                        <label htmlFor="name">Store Name</label>
                        <input
                            id="name"
                            type="text"
                            value={name}
                            onChange={e => setName(e.target.value)}
                            placeholder="My Awesome Store"
                            autoFocus
                            required
                        />
                    </div>
                    <div className="form-group">
                        <label htmlFor="type">Store Type</label>
                        <select id="type" value={type} onChange={e => setType(e.target.value)}>
                            <option value="woocommerce">WooCommerce</option>
                        </select>
                    </div>
                    <div className="modal-actions">
                        <button type="button" className="btn btn-secondary" onClick={onClose}>
                            Cancel
                        </button>
                        <button type="submit" className="btn btn-primary" disabled={submitting || (quota && !quota.allowed)}>
                            {submitting ? <span className="spinner"></span> : 'Create Store'}
                        </button>
                    </div>
                </form>
            </div>
        </div>
    );
}

function StoreDetailModal({ storeId, onClose, onDelete, canDelete }) {
    const [store, setStore] = useState(null);
    const [loading, setLoading] = useState(true);

    useEffect(() => {
        fetch(`${API_BASE}/stores/${storeId}`)
            .then(res => res.json())
            .then(setStore)
            .catch(console.error)
            .finally(() => setLoading(false));
    }, [storeId]);

    if (loading || !store) {
        return (
            <div className="modal-overlay" onClick={onClose}>
                <div className="modal" onClick={e => e.stopPropagation()}>
                    <div className="spinner" style={{ margin: '2rem auto' }}></div>
                </div>
            </div>
        );
    }

    const isFailed = store.status.toLowerCase() === 'failed';
    const isTimeout = store.failureReason?.includes('timed out');
    const lifecycleEvents = store.lifecycleEvents || [];

    return (
        <div className="modal-overlay" onClick={onClose}>
            <div className="modal" onClick={e => e.stopPropagation()} style={{ maxWidth: '600px' }}>
                <div className="store-header" style={{ marginBottom: '1.5rem' }}>
                    <div>
                        <div className="store-name">{store.name}</div>
                        <div className="store-type">{store.type}</div>
                    </div>
                    <span className={`status-badge ${store.status.toLowerCase()}`}>
                        {store.status}
                    </span>
                </div>

                {/* Failure reason - prominent display */}
                {isFailed && store.failureReason && (
                    <div className={`failure-banner ${isTimeout ? 'timeout' : ''}`}>
                        <div className="failure-banner-title">
                            {isTimeout ? '⏰ Provisioning Timeout' : '❌ Provisioning Failed'}
                        </div>
                        <div className="failure-banner-reason">
                            {store.failureReason.length > 200
                                ? store.failureReason.substring(0, 200) + '...'
                                : store.failureReason}
                        </div>
                    </div>
                )}

                <div style={{ marginBottom: '1rem' }}>
                    <strong>Store ID:</strong> <code style={{ fontSize: '0.75rem' }}>{store.id}</code>
                </div>

                <div style={{ marginBottom: '1rem' }}>
                    <strong>URL:</strong> <a href={store.url} target="_blank" rel="noopener noreferrer" style={{ color: 'var(--accent-secondary)' }}>{store.url}</a>
                </div>

                <div style={{ marginBottom: '1rem' }}>
                    <strong>Created:</strong> {new Date(store.createdAt).toLocaleString()}
                </div>

                {/* Lifecycle Events */}
                <h3 style={{ fontSize: '1rem', marginTop: '1.5rem', marginBottom: '0.75rem' }}>
                    Lifecycle Events
                </h3>
                <div className="lifecycle-events" style={{ maxHeight: '200px', overflowY: 'auto' }}>
                    {lifecycleEvents.length === 0 ? (
                        <p style={{ color: 'var(--text-muted)' }}>No lifecycle events recorded</p>
                    ) : (
                        lifecycleEvents.map((event, i) => (
                            <div key={i} className={`lifecycle-event ${event.event.toLowerCase()}`}>
                                <span className="lifecycle-event-icon">
                                    {event.event === 'CREATED' && '🆕'}
                                    {event.event === 'PROVISIONING_STARTED' && '🔄'}
                                    {event.event === 'HELM_INSTALL_STARTED' && '⚙️'}
                                    {event.event === 'READY' && '✅'}
                                    {event.event === 'FAILED' && '❌'}
                                    {event.event === 'TIMEOUT' && '⏰'}
                                    {event.event === 'DELETED' && '🗑️'}
                                </span>
                                <span className="lifecycle-event-name">{event.event}</span>
                                <span className="lifecycle-event-time">
                                    {new Date(event.timestamp).toLocaleString()}
                                </span>
                                {event.reason && (
                                    <div className="lifecycle-event-reason">
                                        {event.reason.substring(0, 100)}
                                    </div>
                                )}
                            </div>
                        ))
                    )}
                </div>

                <div className="modal-actions">
                    {store.status.toLowerCase() === 'ready' && (
                        <>
                            <a
                                href={`${store.url}/shop`}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="btn btn-primary"
                            >
                                🛒 Visit Shop
                            </a>
                            <a
                                href={`${store.url}/wp-admin`}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="btn btn-secondary"
                            >
                                ⚙️ Admin
                            </a>
                        </>
                    )}
                    {canDelete && (
                        <button className="btn btn-danger" onClick={onDelete}>
                            Delete Store
                        </button>
                    )}
                    <button className="btn btn-secondary" onClick={onClose}>
                        Close
                    </button>
                </div>
            </div>
        </div>
    );
}

export default App;
