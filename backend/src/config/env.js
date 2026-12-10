import 'dotenv/config';

const missing = [];

function required(name) {
  const value = process.env[name]?.trim();
  if (!value) missing.push(name);
  return value ?? '';
}

function list(value = '') {
  return value
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean);
}

function positiveInt(name, fallback) {
  const value = Number(process.env[name]);
  return Number.isSafeInteger(value) && value > 0 ? value : fallback;
}

export const env = {
  port: Number(process.env.PORT) || 5000,
  clientUrls: list(process.env.CLIENT_URL || 'http://localhost:8443'),
  mongodbUri: required('MONGODB_URI'),
  firebaseProjectId: required('FIREBASE_PROJECT_ID'),
  firebaseServiceAccountPath: process.env.FIREBASE_SERVICE_ACCOUNT_PATH?.trim() || '',
  cloudinary: {
    cloudName: required('CLOUDINARY_CLOUD_NAME'),
    apiKey: required('CLOUDINARY_API_KEY'),
    apiSecret: required('CLOUDINARY_API_SECRET'),
  },
  gemini: {
    apiKey: process.env.GEMINI_API_KEY?.trim() || '',
    model: process.env.GEMINI_MODEL?.trim() || 'gemini-3.1-flash-lite',
    daily: positiveInt('GEMINI_DAILY_LIMIT', 100),
    perUser: positiveInt('GEMINI_PER_USER_DAILY_LIMIT', 20),
    perMinute: positiveInt('GEMINI_PER_USER_MINUTE_LIMIT', 6),
    timeoutMs: positiveInt('GEMINI_TIMEOUT_MS', 10000),
  },
  assistantDebug: process.env.ASSISTANT_DEBUG === 'true' || process.env.NODE_ENV === 'development',
  assistantLearning: {
    idleMs: positiveInt('ASSISTANT_LEARNING_IDLE_MS', 30000),
    batchSize: Math.min(12, positiveInt('ASSISTANT_LEARNING_BATCH_SIZE', 6)),
  },
  // Optional DNS resolvers for Atlas SRV lookups when the system resolver refuses them.
  dnsServers: list(process.env.DNS_SERVERS),
  allowedEmailDomains: list(process.env.ALLOWED_EMAIL_DOMAINS).map((domain) =>
    domain.toLowerCase().replace(/^@/, ''),
  ),
};

if (missing.length) {
  console.error(
    `Missing required environment variable(s): ${missing.join(', ')}.\n` +
      'Copy backend/.env.example to backend/.env and fill them in.',
  );
  process.exit(1);
}

if (!env.allowedEmailDomains.length) {
  console.warn(
    'ALLOWED_EMAIL_DOMAINS is empty, so any verified email address can sign in. ' +
      'Set it in backend/.env to restrict sign-in to college domains.',
  );
}
