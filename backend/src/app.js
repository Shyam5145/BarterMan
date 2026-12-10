import cors from 'cors';
import express from 'express';
import { env } from './config/env.js';
import { errorHandler, notFound } from './middleware/errorHandler.js';
import { assistantRouter } from './routes/assistant.routes.js';
import { authRouter } from './routes/auth.routes.js';
import { conversationsRouter } from './routes/conversations.routes.js';
import { listingsRouter } from './routes/listings.routes.js';
import { offersRouter } from './routes/offers.routes.js';
import { usersRouter } from './routes/users.routes.js';
import { wishlistRouter } from './routes/wishlist.routes.js';

export const app = express();

app.disable('x-powered-by');
app.use(cors({ origin: env.clientUrls }));
app.use(express.json({ limit: '100kb' }));

const health = (_req, res) => {
  res.json({ status: 'ok', message: 'Barterman API is running', timestamp: new Date().toISOString() });
};

app.get('/', (_req, res) => {
  res.json({ app: 'Barterman API', version: '1.0.0' });
});
app.get('/api/health', health); // kept for existing callers

const v1 = express.Router();
v1.get('/health', health);
v1.use('/auth', authRouter);
v1.use('/assistant', assistantRouter);
v1.use('/users/me/wishlist', wishlistRouter);
v1.use('/users', usersRouter);
v1.use('/listings', listingsRouter);
v1.use('/conversations', conversationsRouter);
v1.use('/offers', offersRouter);
app.use('/api/v1', v1);

app.use('/api', notFound);
app.use(errorHandler);
