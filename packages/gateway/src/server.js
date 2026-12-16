import { createGatewayApp } from './app.js';

const PORT = Number(process.env.PORT || 4020);
const HOST = process.env.HOST || '0.0.0.0';

const app = createGatewayApp();
const server = app.listen(PORT, HOST, () => {
  const deployment = app.locals.getDeployment();
  const mode = deployment?.contractId ? `Stellar Testnet (${deployment.contractId})` : 'Local Sandbox';
  console.log(`[orbitvault-gateway] Listening on http://localhost:${PORT} [${mode}]`);
});

function shutdown(signal) {
  console.log(`[orbitvault-gateway] Received ${signal}; shutting down cleanly...`);
  server.close(() => {
    process.exit(0);
  });
  server.closeAllConnections?.();
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
