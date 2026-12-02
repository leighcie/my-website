// leighcie.com front server.
//
// Runs on the GCP VM under pm2 as "main-server" from /home/leighciegregg/main-server.js
// (this file in the repo is the source of truth; see readme.md → "Updating the server").
//
//   port 80  → answers Let's Encrypt challenges, redirects everything else to https://www.leighcie.com
//   port 443 → the portfolio site, the clause analyzer (+ its API on :3001) and /apispec
//
// Certificates are reloaded automatically: every hour the server re-reads the
// Let's Encrypt files and, if certbot has renewed them, switches to the new
// certificate without restarting. `kill -HUP` / `pm2 sendSignal SIGHUP main-server`
// forces the same reload immediately (the certbot deploy hook does this).
'use strict';

const fs = require('fs');
const path = require('path');
const http = require('http');
const https = require('https');
const express = require('express');
const httpProxy = require('http-proxy');

const CANONICAL_HOST = 'www.leighcie.com';
const CERT_DIR = '/etc/letsencrypt/live/www.leighcie.com';
const ACME_ROOT = '/var/www/letsencrypt'; // certbot --webroot path
const SITE_ROOT = '/home/leighciegregg/my-website';
// Never serve hidden files/folders (.git, .env, ...).
const STATIC_OPTS = { dotfiles: 'ignore' };
const CERT_CHECK_MS = 60 * 60 * 1000;
const HTTP_PORT = Number(process.env.HTTP_PORT) || 80;   // overridable only for testing
const HTTPS_PORT = Number(process.env.HTTPS_PORT) || 443;

const log = (...a) => console.log(new Date().toISOString(), ...a);
const logErr = (...a) => console.error(new Date().toISOString(), ...a);

// ---------- certificates ----------
function readCert() {
  return {
    key: fs.readFileSync(path.join(CERT_DIR, 'privkey.pem')),
    cert: fs.readFileSync(path.join(CERT_DIR, 'fullchain.pem')),
  };
}
let current = readCert();

// ---------- HTTPS app ----------
const app = express();
const proxy = httpProxy.createProxyServer({});

// One canonical address: https://leighcie.com/... → https://www.leighcie.com/...
app.use((req, res, next) => {
  const host = (req.headers.host || '').split(':')[0].toLowerCase();
  if (host && host !== CANONICAL_HOST) return res.redirect(301, `https://${CANONICAL_HOST}${req.originalUrl}`);
  next();
});

// The repo also holds server files and the readme; don't publish them.
app.use((req, res, next) => {
  if (/^\/(server(\/|$)|readme\.md$)/i.test(req.path)) return res.status(404).end();
  next();
});

app.use('/clauseassist/api', (req, res) => {
  req.url = '/api' + req.url;
  proxy.web(req, res, { target: 'http://localhost:3001' }, () => {
    if (!res.headersSent) res.status(502).json({ error: 'API unavailable' });
  });
});
app.use('/clauseassist', express.static('/var/www/leighcie.com/clauseassist', STATIC_OPTS));
app.get('/clauseassist/*', (req, res) => {
  res.sendFile('/var/www/leighcie.com/clauseassist/index.html');
});

app.use('/apispec', (req, res, next) => { res.removeHeader('Content-Security-Policy'); next(); }, express.static('/var/www/leighcie.com/apispec', STATIC_OPTS));
app.use(express.static(SITE_ROOT, STATIC_OPTS));

// ---------- servers ----------
function fatal(name) {
  return (err) => {
    // e.g. EADDRINUSE: exit and let pm2 restart us (with backoff) rather than run half-up.
    logErr(`${name} server error:`, err);
    process.exit(1);
  };
}
function dropBadClient(err, socket) {
  if (socket.writable) socket.end('HTTP/1.1 400 Bad Request\r\n\r\n');
  socket.destroy();
}

const httpServer = http.createServer((req, res) => {
  const url = req.url || '/';
  const prefix = '/.well-known/acme-challenge/';
  if (url.startsWith(prefix)) {
    const token = url.slice(prefix.length).split('?')[0];
    if (/^[A-Za-z0-9_-]+$/.test(token)) {
      return fs.readFile(path.join(ACME_ROOT, '.well-known/acme-challenge', token), (err, data) => {
        res.writeHead(err ? 404 : 200, { 'Content-Type': 'text/plain' });
        res.end(err ? '' : data);
      });
    }
  }
  res.writeHead(301, { Location: `https://${CANONICAL_HOST}${url}` });
  res.end();
});
httpServer.on('error', fatal('HTTP'));
httpServer.on('clientError', dropBadClient);

const httpsServer = https.createServer(current, app);
httpsServer.on('error', fatal('HTTPS'));
httpsServer.on('clientError', dropBadClient);

function reloadCert(reason) {
  try {
    const next = readCert();
    if (next.cert.equals(current.cert) && next.key.equals(current.key)) return;
    httpsServer.setSecureContext(next); // throws if key and cert don't match → keep the old one
    current = next;
    log(`Loaded renewed TLS certificate (${reason}).`);
  } catch (err) {
    logErr(`Certificate reload failed (${reason}); still serving the previous certificate:`, err.message);
  }
}
setInterval(() => reloadCert('hourly check'), CERT_CHECK_MS);
process.on('SIGHUP', () => reloadCert('SIGHUP'));

httpServer.listen(HTTP_PORT, () => log(`HTTP on port ${HTTP_PORT} (ACME challenges + redirect to HTTPS)`));
httpsServer.listen(HTTPS_PORT, () => log(`HTTPS on port ${HTTPS_PORT}`));
