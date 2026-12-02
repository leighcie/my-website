#!/bin/bash
# certbot deploy hook — installed at /etc/letsencrypt/renewal-hooks/deploy/reload-main-server.sh
# Runs (as root) only after a certificate is actually renewed. Tells main-server to load the
# new certificate right away. main-server also checks hourly by itself, so this is a speed-up,
# not something the site depends on.
sudo -u leighciegregg -i pm2 sendSignal SIGHUP main-server || true
