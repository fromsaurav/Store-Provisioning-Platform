#!/bin/bash
# Store Access Helper Script
# Automatically manages /etc/hosts entries and port-forwarding for Urumi stores
#
# Usage:
#   ./store-access.sh watch    # Watch for new stores and auto-configure (runs continuously)
#   ./store-access.sh setup    # One-time setup for all existing stores
#   ./store-access.sh add <store-id>  # Add hosts entry for a specific store
#   ./store-access.sh forward <store-id>  # Start port-forward for a specific store (dev mode)
#   ./store-access.sh creds <store-id>  # Show WordPress admin credentials for a store

set -e

HOSTS_FILE="/etc/hosts"
STORE_DOMAIN_SUFFIX=".local"

# Colors for output
RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
NC='\033[0m' # No Color

log_info() {
    echo -e "${GREEN}[INFO]${NC} $1"
}

log_warn() {
    echo -e "${YELLOW}[WARN]${NC} $1"
}

log_error() {
    echo -e "${RED}[ERROR]${NC} $1"
}

# Check if a hosts entry exists for a store
hosts_entry_exists() {
    local store_id="$1"
    local hostname="store-${store_id}${STORE_DOMAIN_SUFFIX}"
    grep -q "$hostname" "$HOSTS_FILE" 2>/dev/null
}

# Add hosts entry for a store
add_hosts_entry() {
    local store_id="$1"
    local hostname="store-${store_id}${STORE_DOMAIN_SUFFIX}"
    
    if hosts_entry_exists "$store_id"; then
        log_info "Hosts entry already exists for $hostname"
        return 0
    fi
    
    log_info "Adding hosts entry for $hostname"
    echo "127.0.0.1 $hostname" | sudo tee -a "$HOSTS_FILE" > /dev/null
    log_info "✓ Added: 127.0.0.1 $hostname"
}

# Remove hosts entry for a store
remove_hosts_entry() {
    local store_id="$1"
    local hostname="store-${store_id}${STORE_DOMAIN_SUFFIX}"
    
    if ! hosts_entry_exists "$store_id"; then
        return 0
    fi
    
    log_info "Removing hosts entry for $hostname"
    sudo sed -i "/$hostname/d" "$HOSTS_FILE"
    log_info "✓ Removed: $hostname"
}

# Get all store namespaces
get_store_namespaces() {
    kubectl get namespaces -l urumi.ai/component=store -o jsonpath='{.items[*].metadata.name}' 2>/dev/null
}

# Get store ID from namespace name
get_store_id_from_namespace() {
    local namespace="$1"
    echo "$namespace" | sed 's/^store-//'
}

# Check if store is ready (WordPress pod running)
is_store_ready() {
    local store_id="$1"
    local namespace="store-${store_id}"
    
    kubectl get pods -n "$namespace" -l app.kubernetes.io/name=wordpress \
        -o jsonpath='{.items[0].status.phase}' 2>/dev/null | grep -q "Running"
}

# Start port-forward for a store (dev mode only)
start_port_forward() {
    local store_id="$1"
    local namespace="store-${store_id}"
    local svc_name="store-${store_id}-wordpress"
    local port="${2:-8080}"  # Default to 8080 to avoid sudo
    
    log_info "Starting port-forward for $namespace on port $port"
    
    # Check if already port-forwarding
    if pgrep -f "port-forward.*$namespace" > /dev/null; then
        log_warn "Port-forward already running for $namespace"
        return 0
    fi
    
    # Start port-forward in background
    kubectl port-forward -n "$namespace" "svc/$svc_name" "${port}:80" &
    local pid=$!
    
    log_info "✓ Port-forward started (PID: $pid) - Access at http://store-${store_id}${STORE_DOMAIN_SUFFIX}:${port}"
    echo "$pid" > "/tmp/pf-${store_id}.pid"
}

# Stop port-forward for a store
stop_port_forward() {
    local store_id="$1"
    local pid_file="/tmp/pf-${store_id}.pid"
    
    if [ -f "$pid_file" ]; then
        local pid=$(cat "$pid_file")
        if kill -0 "$pid" 2>/dev/null; then
            kill "$pid"
            log_info "Stopped port-forward for store-${store_id}"
        fi
        rm -f "$pid_file"
    fi
    
    # Also kill any orphaned port-forwards
    pkill -f "port-forward.*store-${store_id}" 2>/dev/null || true
}

# Show credentials for a store
show_credentials() {
    local store_id="$1"
    local namespace="store-${store_id}"
    local secret_name="store-${store_id}-secrets"
    
    # Check if namespace exists
    if ! kubectl get namespace "$namespace" &>/dev/null; then
        log_error "Store namespace '$namespace' not found"
        exit 1
    fi
    
    # Check if secret exists
    if ! kubectl get secret "$secret_name" -n "$namespace" &>/dev/null; then
        log_error "Secret '$secret_name' not found in namespace '$namespace'"
        exit 1
    fi
    
    # Fetch credentials
    local wp_admin_user="admin"  # Default from entrypoint.sh
    local wp_admin_pass=$(kubectl get secret "$secret_name" -n "$namespace" \
        -o jsonpath='{.data.wordpress-admin-password}' | base64 -d)
    
    local store_url="http://store-${store_id}${STORE_DOMAIN_SUFFIX}"
    
    echo ""
    echo -e "${GREEN}═══════════════════════════════════════════════════════════${NC}"
    echo -e "${GREEN}  WordPress Admin Credentials for store-${store_id}${NC}"
    echo -e "${GREEN}═══════════════════════════════════════════════════════════${NC}"
    echo ""
    echo -e "  ${YELLOW}Admin URL:${NC}   ${store_url}/wp-admin"
    echo -e "  ${YELLOW}Username:${NC}    ${wp_admin_user}"
    echo -e "  ${YELLOW}Password:${NC}    ${wp_admin_pass}"
    echo ""
    echo -e "  ${YELLOW}Store URL:${NC}   ${store_url}"
    echo -e "  ${YELLOW}Shop URL:${NC}    ${store_url}/shop"
    echo ""
    echo -e "${GREEN}═══════════════════════════════════════════════════════════${NC}"
    echo ""
}

# Setup all existing stores
setup_all() {
    log_info "Setting up hosts entries for all existing stores..."
    
    local namespaces=$(get_store_namespaces)
    
    if [ -z "$namespaces" ]; then
        log_info "No stores found"
        return 0
    fi
    
    for namespace in $namespaces; do
        local store_id=$(get_store_id_from_namespace "$namespace")
        add_hosts_entry "$store_id"
    done
    
    log_info "✓ All stores configured"
}

# Watch for new stores and auto-configure
watch_stores() {
    log_info "Watching for new stores... (Press Ctrl+C to stop)"
    log_info "Mode: Hosts entries will be added automatically"
    
    local known_stores=""
    
    while true; do
        local current_stores=$(get_store_namespaces | tr ' ' '\n' | sort)
        
        # Find new stores
        for namespace in $current_stores; do
            if ! echo "$known_stores" | grep -q "^${namespace}$"; then
                local store_id=$(get_store_id_from_namespace "$namespace")
                log_info "New store detected: $store_id"
                
                # Wait for store to be ready
                local attempts=0
                while [ $attempts -lt 60 ]; do
                    if is_store_ready "$store_id"; then
                        add_hosts_entry "$store_id"
                        break
                    fi
                    sleep 2
                    attempts=$((attempts + 1))
                done
            fi
        done
        
        # Find deleted stores
        for namespace in $(echo "$known_stores" | tr '\n' ' '); do
            if [ -n "$namespace" ] && ! echo "$current_stores" | grep -q "^${namespace}$"; then
                local store_id=$(get_store_id_from_namespace "$namespace")
                log_info "Store deleted: $store_id"
                remove_hosts_entry "$store_id"
                stop_port_forward "$store_id"
            fi
        done
        
        known_stores="$current_stores"
        sleep 5
    done
}

# Main command handler
case "${1:-}" in
    watch)
        watch_stores
        ;;
    setup)
        setup_all
        ;;
    add)
        if [ -z "${2:-}" ]; then
            log_error "Usage: $0 add <store-id>"
            exit 1
        fi
        add_hosts_entry "$2"
        ;;
    remove)
        if [ -z "${2:-}" ]; then
            log_error "Usage: $0 remove <store-id>"
            exit 1
        fi
        remove_hosts_entry "$2"
        ;;
    forward)
        if [ -z "${2:-}" ]; then
            log_error "Usage: $0 forward <store-id> [port]"
            exit 1
        fi
        add_hosts_entry "$2"
        start_port_forward "$2" "${3:-8080}"
        ;;
    stop-forward)
        if [ -z "${2:-}" ]; then
            log_error "Usage: $0 stop-forward <store-id>"
            exit 1
        fi
        stop_port_forward "$2"
        ;;
    creds)
        if [ -z "${2:-}" ]; then
            log_error "Usage: $0 creds <store-id>"
            exit 1
        fi
        show_credentials "$2"
        ;;
    *)
        echo "Urumi Store Access Helper"
        echo ""
        echo "Usage: $0 <command> [args]"
        echo ""
        echo "Commands:"
        echo "  setup              Add hosts entries for all existing stores"
        echo "  watch              Watch for new stores and auto-add hosts entries"
        echo "  add <store-id>     Add hosts entry for a specific store"
        echo "  remove <store-id>  Remove hosts entry for a specific store"
        echo "  forward <store-id> [port]  Start port-forward for dev mode (default: 8080)"
        echo "  stop-forward <store-id>    Stop port-forward for a store"
        echo "  creds <store-id>   Show WordPress admin credentials for a store"
        echo ""
        echo "Examples:"
        echo "  $0 setup                    # Configure all existing stores"
        echo "  $0 watch                    # Auto-configure new stores (runs continuously)"
        echo "  $0 forward abc-123 8080     # Port-forward store abc-123 to localhost:8080"
        echo "  $0 creds abc-123            # Show WordPress admin credentials"
        exit 0
        ;;
esac
