# Barterman

Barterman is organized as a Vite/React frontend in `frontend/` and an Express API in `backend/`.

## Requirements

- Node.js 22 and npm

## Run the frontend

```powershell
cd frontend
npm install
npm run dev
```

The frontend runs on port 8443. To create a production build:

```powershell
npm run build
```

Sign-in uses Firebase Authentication (Google and email/password); Firebase is used for authentication only. Copy `frontend/.env.example` to `frontend/.env` and fill in the `VITE_FIREBASE_*` values from the Firebase console. In development, Vite proxies `/api` to the backend on port 5000.

## Run the backend

```powershell
cd backend
npm install
npm run dev
```

The API runs on port 5000 by default. Copy `backend/.env.example` to `backend/.env` and set:

- `MONGODB_URI`: MongoDB Atlas connection string. All application data is stored in MongoDB. The server exits at startup if it can't connect.
- `FIREBASE_PROJECT_ID`: used only to verify Firebase sign-in tokens.
- `ALLOWED_EMAIL_DOMAINS`: comma-separated college email domains allowed to sign in (empty allows any verified email).
- `DNS_SERVERS` (optional): set to `8.8.8.8,1.1.1.1` if the connection fails with `querySrv ECONNREFUSED`.

- `CLOUDINARY_CLOUD_NAME`, `CLOUDINARY_API_KEY`, `CLOUDINARY_API_SECRET`: listing photos are stored in Cloudinary; MongoDB stores only their URLs and public IDs. Keep the secret server-side only.

API routes live under `/api/v1`:

| Route | Purpose |
|---|---|
| `GET /health`, `GET /auth/config` | Health check; allowed email domains |
| `POST /auth/session` | Create or load the MongoDB user after Firebase sign-in |
| `GET /users/me`, `PUT /users/me` | Read or complete your profile |
| `GET /users/me/listings` | All your listings, any status (Seller Hub) |
| `GET /listings` | Browse active listings (`q`, `type`, `category`, `sort`, `page`, `limit`) |
| `GET /listings/:id` | Listing detail (drafts visible only to their owner) |
| `POST /listings`, `PUT /listings/:id` | Create or update; multipart `data` JSON + up to 10 `photos` (5MB each) |
| `PATCH /listings/:id/status` | Mark sold / rented / exchanged / archived, or relist |
| `DELETE /listings/:id` | Delete the listing and its Cloudinary photos |
| `GET /conversations` | Your inbox, most recent first |
| `POST /conversations` | Open (or create) your chat with a listing's seller (`{ listingId }`) |
| `GET /conversations/:id` | One conversation |
| `GET /conversations/:id/messages` | Message history, oldest first (`before`, `limit` to page back) |
| `POST /conversations/:id/messages` | Send a message (`{ text, clientId? }`) |
| `POST /conversations/:id/read` | Mark the conversation read (sends a read receipt) |
| `GET /conversations/unread-count` | Total unread messages |

### Real-time chat (Socket.IO)

Socket.IO runs on the same server and port as the API (path `/socket.io`), so no extra Render setup is needed. A client connects with its Firebase ID token (`auth: { token }`); the same sign-in rules as the API apply. Messages are saved through the REST routes above, and the server then pushes these events to the people in the conversation:

| Event | Direction | Payload |
|---|---|---|
| `message:new` | server → client | `{ conversation, message, clientId? }` |
| `conversation:read` | server → client | `{ conversationId, readerId, readAt }` |
| `unread:count` | server → client | `{ total }` |
| `typing` | both | client sends `{ conversationId, isTyping }`; the other person receives it with `userId` |

In development, Vite proxies `/socket.io` (including WebSockets) to port 5000.

## AI Seller Assistant

The existing **Discover AI Selling** button opens **Seller Hub → AI Seller Assistant**. The assistant starts off in Manual approval mode. Sellers activate it in Assistant settings and enable it separately on each listing. Manual approval keeps drafts in Messages for the seller to edit, approve or reject. Automatic mode sends labeled replies immediately. Offline mode sends replies only when the seller has no authenticated Socket.IO connection. A manual seller message invalidates the assistant's current draft or reply job. Use **Pause and take over** to pause replies to future messages in that conversation.

Both participants must consent to Gemini processing. The seller does this in Assistant settings. The buyer does this under **AI reply preferences** in each conversation. Messages from before the buyer’s latest opt-in are excluded from Gemini context. Google may use free-tier inputs to improve its products. [Gemini API pricing and data use](https://ai.google.dev/gemini-api/docs/pricing)

### Install and configure

From the repository root, install the dependencies using the lockfiles.

```sh
npm ci
npm ci --prefix backend
npm ci --prefix frontend
```

Create an API key in [Google AI Studio](https://aistudio.google.com/apikey) for a project on the free tier. Add the key to your existing `backend/.env` and leave billing disabled in that project. The [Gemini API key guide](https://ai.google.dev/gemini-api/docs/api-key) covers project and key setup.

| Backend variable | Default | Purpose |
|---|---|---|
| `GEMINI_API_KEY` | Empty | Enables the assistant. Keep this in `backend/.env`. |
| `GEMINI_MODEL` | `gemini-3.5-flash-lite` | Gemini Developer API model. Check availability in the project. |
| `GEMINI_DAILY_LIMIT` | `100` | Maximum provider requests across the app per UTC day. |
| `GEMINI_PER_USER_DAILY_LIMIT` | `20` | Maximum provider requests per seller and per requesting buyer per UTC day. |
| `GEMINI_PER_USER_MINUTE_LIMIT` | `6` | Preview or reply attempts per user per minute, including rule-based replies. |
| `GEMINI_TIMEOUT_MS` | `10000` | Provider request timeout in milliseconds. |

Keep the existing Firebase, MongoDB and Cloudinary configuration. Use MongoDB Atlas or a local replica set. Assistant sends use transactions to save the message and update the conversation and draft together. Run `npm run dev` from the root to start both apps, or run `npm run server` if your frontend is already running. If Gemini is unavailable or the project reaches its quota, manual messaging remains available.

### Verify locally

1. Use two signed-in accounts and publish a test listing. Sign in as the seller, open the assistant, and check the Gemini consent box. Select the listing and try a sample buyer message. The preview uses the current form settings. Try an item question such as “Does it come with the original cable?” to verify the Gemini path. The preview label distinguishes it from rule-based replies.
2. For a ₹2,000 sale, enable negotiation in Assistant settings and Listing settings and set a private minimum of ₹1,600. Preview “Would you take ₹1,200?” and look for a counter between the minimum and the listed price. An acceptable chat offer should direct the buyer to **₹ Offer**. A formal offer stays pending for the seller to decide.
3. Save both sets of settings with Manual approval selected. As the buyer, allow AI replies in the chat and send a message. As the seller, edit and approve the suggestion, then confirm that the buyer sees the new message labeled **AI Seller Assistant**. Try rejecting a separate suggestion and verify that it stays private.
4. Try Automatic mode with both accounts connected. Pause and take over in Messages and verify that new replies stay manual until the seller resumes. Switch to Offline mode and disconnect all seller tabs before sending another buyer message.
5. Reload Seller Hub to verify persisted settings and stats. Repeated seller edits and offer decisions produce reviewable memory suggestions in batches. Use **Save as an approved answer** when approving an eligible product-details or pickup-instructions draft to save an answer immediately. Review, edit or remove it under **What your assistant has learned**. Saved product answers stay with the listing.

### Automatic learning from chats

Turn on **Learn automatically from my chats** in Assistant settings and save. This can run while chat replies are off. In a conversation where the buyer has allowed AI replies, send a manual seller message such as “We can meet during college if you want to know more about the product.” Wait for the batch to run, then check **What your assistant has learned** for the listing-scoped timing fact and its source. Preview “Can we meet during college?” for that listing. Preview the same question for a different listing to check that the fact stays scoped. Try correcting, disabling, deleting, or clearing a fact from the dashboard.

- The worker batches after `ASSISTANT_LEARNING_IDLE_MS` (default 30000) or `ASSISTANT_LEARNING_BATCH_SIZE` eligible seller messages (default 6, maximum 12). The batch queue survives API restarts and retries quota errors with backoff.
- Gemini proposes structured findings from recent chat. The backend checks that every fact comes from a saved seller-authored sentence. The worker excludes AI messages, informal acknowledgements, sensitive content and messages written before the latest opt-in. A buyer question can provide context but cannot serve as evidence.
- Explicit facts can be used immediately for their listing. Seller-wide preferences require at least three matching source messages across two listings and two conversations. Formal seller offer decisions can contribute to a discount pattern. Learned preferences never change private minimum prices or the rules for accepting a deal.
- Listing fields and saved settings take precedence. A newer explicit statement can replace an older learned fact. Availability and meetup facts age out. Seller corrections stay verified until changed or removed.
- Disabled and deleted entries are protected from background updates. Clearing all memory discards pending pre-reset evidence. Turning off learning stops new extraction and leaves previously learned entries available until you disable or remove them.

### Storage and operating limits

- `SellerAssistant` and `ListingAssistant` store preferences in private collections. No changes to public listing fields are needed.
- `AssistantReply` uses the triggering buyer message ID as its unique key. It stores review and outcome data for the dashboard. Unreviewed drafts expire after seven days. Sent and rejected draft text is cleared from the assistant record.
- `LearnedMemory` stores private seller- and listing-scoped facts, verification status, source message and conversation IDs, and evidence for recurring preferences. `SellerMemory` retains previously reviewed seller preferences. Older saved answers without listing provenance stay visible for review and are excluded from generation.
- Conversations carry a learning queue lease and retry schedule. Messages record whether the worker has processed them. Opt-in and memory-reset timestamps live on seller assistant settings.
- `AssistantQuota` stores expiring counters. Conversations track consent, pause and the latest saved message. Messages track AI attribution and optional client IDs for retry deduplication.
- Gemini classifies questions and offers using short context. BarterMan chooses buyer-visible text from listing facts and controlled templates. Price counters use server-side limits and the current sale price or rental rate. Exchange questions use the listing’s existing exchange terms and go to the seller for review.
- In-flight generation runs in the API process. A restart can interrupt a suggestion, and newer messages supersede pending suggestions for the previous message. Presence uses the current Socket.IO deployment. Review any multi-instance setup before relying on Offline mode across replicas.

## Run both from the repository root

Install the root process runner and the two application dependency sets:

```powershell
npm install
npm run install:all
npm run dev
```

The root `npm run client` command remains available as an alias for the frontend dev server. Use `npm run server` to start only the backend from the root.

## Deploy: website on Firebase Hosting, API on Render

1. **API on Render:** push this repository to GitHub, then in Render choose **New > Blueprint** and select the repo. `render.yaml` creates the `barterman-api` web service from `backend/`. Enter `MONGODB_URI` and the three `CLOUDINARY_*` values when prompted. In MongoDB Atlas > Network Access, allow `0.0.0.0/0`, because Render's free plan has no fixed IP.
2. **Point the website at the API:** set `VITE_API_URL` in `frontend/.env.production` to the Render service URL (default `https://barterman-api.onrender.com`).
3. **Website on Firebase Hosting:** sign in to the Firebase CLI with an account that has access to the `bartermanfsd` project, then run `firebase deploy --only hosting` from the repository root. `firebase.json` builds `frontend/` first and serves `frontend/dist` with SPA routing. The site is served at `https://bartermanfsd.web.app`, which Firebase Authentication allows by default.

Render's free plan sleeps when idle, so the first request after a quiet period can take about 30 seconds.

## Build and deploy

Run `npm run build` from the repository root to install the frontend dependencies and build `frontend/dist`. The root `netlify.toml` publishes that build output.
