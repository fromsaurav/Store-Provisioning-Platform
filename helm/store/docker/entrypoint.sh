#!/bin/bash
set -e

# ==============================================================================
# WooCommerce Store Entrypoint
# ==============================================================================
# This script wraps the original WordPress docker-entrypoint.sh and adds:
# - Automated WordPress installation
# - WooCommerce plugin activation
# - Cash on Delivery (COD) payment enablement
# - Sample product creation
#
# All steps are IDEMPOTENT - safe to run multiple times.
# ==============================================================================

# Function to run WP-CLI (runs as www-data via --allow-root since we're root but files are www-data)
wp_cli() {
    wp --path=/var/www/html --allow-root "$@"
}

# Function to run background setup
run_setup() {
    echo "[woo-entrypoint] Starting WooCommerce setup in background..."
    
    # Get configuration from environment variables
    WP_URL="${WORDPRESS_URL:-http://localhost}"
    WP_TITLE="${WORDPRESS_TITLE:-WooCommerce Store}"
    WP_ADMIN_USER="${WORDPRESS_ADMIN_USER:-admin}"
    WP_ADMIN_PASSWORD="${WORDPRESS_ADMIN_PASSWORD:-admin123}"
    WP_ADMIN_EMAIL="${WORDPRESS_ADMIN_EMAIL:-admin@store.local}"
    
    # ==============================================================================
    # STEP 1 & 2: Wait for database and install WordPress (with retry)
    # ==============================================================================
    if ! wp_cli core is-installed 2>/dev/null; then
        echo "[woo-entrypoint] Installing WordPress (waiting for database)..."
        
        max_tries=60
        tries=0
        while [ $tries -lt $max_tries ]; do
            if wp_cli core install \
                --url="$WP_URL" \
                --title="$WP_TITLE" \
                --admin_user="$WP_ADMIN_USER" \
                --admin_password="$WP_ADMIN_PASSWORD" \
                --admin_email="$WP_ADMIN_EMAIL" \
                --skip-email 2>&1; then
                echo "[woo-entrypoint] WordPress installed successfully!"
                break
            else
                tries=$((tries + 1))
                echo "[woo-entrypoint] WordPress install failed (DB not ready?), retry $tries/$max_tries..."
                sleep 3
            fi
        done
        
        if [ $tries -ge $max_tries ]; then
            echo "[woo-entrypoint] ERROR: WordPress install failed after $max_tries attempts"
            return 1
        fi
    else
        echo "[woo-entrypoint] WordPress already installed, skipping..."
    fi

    # ==============================================================================
    # STEP 3: Install and activate WooCommerce (if not already active)
    # ==============================================================================
    if ! wp_cli plugin is-active woocommerce 2>/dev/null; then
        echo "[woo-entrypoint] Installing WooCommerce..."
        
        # Check if plugin is already installed but not active
        if ! wp_cli plugin is-installed woocommerce 2>/dev/null; then
            # Install from pre-downloaded zip
            if [ -f /usr/src/woocommerce/woocommerce.zip ]; then
                wp_cli plugin install /usr/src/woocommerce/woocommerce.zip
            else
                wp_cli plugin install woocommerce
            fi
        fi
        
        # Activate WooCommerce
        wp_cli plugin activate woocommerce
        echo "[woo-entrypoint] WooCommerce activated!"
        
        # Wait a moment for WooCommerce to fully initialize its database tables
        sleep 5
    else
        echo "[woo-entrypoint] WooCommerce already active, skipping..."
    fi

    # ==============================================================================
    # STEP 4: Enable Cash on Delivery (COD) payment method
    # ==============================================================================
    echo "[woo-entrypoint] Configuring Cash on Delivery payment..."

    # Enable COD gateway
    wp_cli option update woocommerce_cod_settings '{"enabled":"yes","title":"Cash on Delivery","description":"Pay with cash upon delivery.","instructions":"Pay with cash upon delivery.","enable_for_methods":[],"enable_for_virtual":"yes"}' --format=json 2>/dev/null || true

    echo "[woo-entrypoint] COD payment enabled!"

    # ==============================================================================
    # STEP 5: Create sample product (if none exists)
    # ==============================================================================
    PRODUCT_COUNT=$(wp_cli post list --post_type=product --format=count 2>/dev/null || echo "0")

    if [ "$PRODUCT_COUNT" -eq "0" ]; then
        echo "[woo-entrypoint] Creating sample product..."
        
        # Create a simple product using regular post
        PRODUCT_ID=$(wp_cli post create \
            --post_type=product \
            --post_title="Test T-Shirt" \
            --post_content="A comfortable test t-shirt for checkout testing." \
            --post_excerpt="Test product for checkout." \
            --post_status=publish \
            --porcelain 2>/dev/null || echo "")
        
        if [ -n "$PRODUCT_ID" ] && [ "$PRODUCT_ID" != "0" ]; then
            # Set product meta for WooCommerce
            wp_cli post meta update "$PRODUCT_ID" _price "19.99" 2>/dev/null || true
            wp_cli post meta update "$PRODUCT_ID" _regular_price "19.99" 2>/dev/null || true
            wp_cli post meta update "$PRODUCT_ID" _stock_status "instock" 2>/dev/null || true
            wp_cli post meta update "$PRODUCT_ID" _visibility "visible" 2>/dev/null || true
            wp_cli post meta update "$PRODUCT_ID" _sku "TEST-SHIRT-001" 2>/dev/null || true
            echo "[woo-entrypoint] Sample product created (ID: $PRODUCT_ID)!"
        else
            echo "[woo-entrypoint] Warning: Could not create sample product"
        fi
    else
        echo "[woo-entrypoint] Products already exist ($PRODUCT_COUNT), skipping..."
    fi

    # ==============================================================================
    # STEP 6: Final WooCommerce setup
    # ==============================================================================
    echo "[woo-entrypoint] Finalizing WooCommerce setup..."

    # Set store currency (USD by default)
    wp_cli option update woocommerce_currency "USD" 2>/dev/null || true

    # Enable guest checkout
    wp_cli option update woocommerce_enable_guest_checkout "yes" 2>/dev/null || true

    # Skip WooCommerce setup wizard on next login
    wp_cli option update woocommerce_onboarding_profile '{"skipped":true}' --format=json 2>/dev/null || true
    wp_cli option update woocommerce_task_list_hidden "yes" 2>/dev/null || true

    # Flush rewrite rules
    wp_cli rewrite flush 2>/dev/null || true

    # Fix file ownership (in case WP-CLI created files as root)
    chown -R www-data:www-data /var/www/html/wp-content 2>/dev/null || true

    echo "[woo-entrypoint] ================================================"
    echo "[woo-entrypoint] WooCommerce store ready!"
    echo "[woo-entrypoint] Admin: ${WP_URL:-http://localhost}/wp-admin"
    echo "[woo-entrypoint] Shop:  ${WP_URL:-http://localhost}/shop"
    echo "[woo-entrypoint] ================================================"
}

# ==============================================================================
# Main execution
# ==============================================================================

# Run setup in background after a delay (to let Apache start)
(sleep 15 && run_setup) &

# Execute the original WordPress entrypoint
exec docker-entrypoint.sh "$@"
