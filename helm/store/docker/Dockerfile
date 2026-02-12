# Build from helm/store/docker: docker build -t urumi/store:latest .
FROM wordpress:latest

# Install WP-CLI
RUN curl -O https://raw.githubusercontent.com/wp-cli/builds/gh-pages/phar/wp-cli.phar \
    && chmod +x wp-cli.phar \
    && mv wp-cli.phar /usr/local/bin/wp

# Download WooCommerce plugin (faster startup - no download needed at runtime)
RUN mkdir -p /usr/src/woocommerce \
    && curl -L https://downloads.wordpress.org/plugin/woocommerce.latest-stable.zip \
    -o /usr/src/woocommerce/woocommerce.zip

# Copy custom entrypoint
COPY entrypoint.sh /usr/local/bin/woo-entrypoint.sh
RUN chmod +x /usr/local/bin/woo-entrypoint.sh

# Use custom entrypoint that wraps the original
ENTRYPOINT ["/usr/local/bin/woo-entrypoint.sh"]
CMD ["apache2-foreground"]
