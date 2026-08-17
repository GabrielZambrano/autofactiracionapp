module.exports = {
  apps: [{
    name: 'auto-facturacion-api',
    cwd: '/root/auto-facturacion',
    script: '/bin/bash',
    args: ['-lc', 'set -a; source /root/auto-facturacion/.env; set +a; export PORT=3002; exec node apps/api/dist/src/main.js'],
    autorestart: true,
    max_restarts: 10,
    restart_delay: 2000,
  }],
};
