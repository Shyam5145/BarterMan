import { createServer } from 'node:http';
import { env } from './src/config/env.js';
import { connectDatabase } from './src/config/db.js';
import { app } from './src/app.js';
import { initSocketServer } from './src/realtime/socket.js';
import { startAssistantLearning } from './src/services/assistant/learningWorker.js';

try {
  await connectDatabase(env.mongodbUri, { dnsServers: env.dnsServers });
} catch (error) {
  console.error(`MongoDB connection failed: ${error.message}`);
  console.error(error.syscall === 'querySrv'
    ? 'Check that your network can resolve the Atlas SRV record and that DNS_SERVERS in backend/.env is reachable.'
    : 'Check MONGODB_URI in backend/.env and that your IP is allowed in Atlas Network Access.');
  process.exit(1);
}

// Express and Socket.IO share one HTTP server (and port), so Render needs no extra setup.
const server = createServer(app);
initSocketServer(server);

server.on('error', (error) => {
  console.error(error.code === 'EADDRINUSE'
    ? `BarterMan API port ${env.port} is already in use. Stop the other instance before restarting the backend.`
    : `BarterMan API could not start: ${error.message}`);
  process.exit(1);
});

server.listen(env.port, () => {
  startAssistantLearning();
  console.log(`Barterman API running on http://localhost:${env.port} (real-time chat enabled)`);
});
