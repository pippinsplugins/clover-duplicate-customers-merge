# Clover Customer Merge Tool

A custom Clover app that adds support for finding and merging duplicate customer profiles, including full order history reassignment.

## Features

- 🔍 **Auto-detects duplicates** by matching email, phone, and name across all customers
- 🔀 **Merges profiles** — copies missing fields from duplicate to primary
- 📋 **Reassigns orders** — all orders from the duplicate are moved to the primary customer
- 🗑️ **Deletes the duplicate** after a successful merge
- 🖱️ **Manual merge** — pick any two customers by hand
- 📊 **Paginated fetch** — handles large customer databases

---

## Setup

### 1. Create a Clover Developer Account & App

1. Go to [https://www.clover.com/developers](https://www.clover.com/developers) and sign in
2. Click **Create App**
3. Set the **App URL** and **Callback URL** to:
   ```
   http://localhost:3000
   http://localhost:3000/oauth/callback
   ```
4. Under **Permissions**, enable:
   - `CUSTOMERS_R` — Read customers
   - `CUSTOMERS_W` — Write/update customers
   - `ORDERS_R` — Read orders
   - `ORDERS_W` — Update orders (to reassign customer)
5. Copy your **App ID** and **App Secret**

### 2. Install Dependencies

```bash
cd clover-customer-merge
npm install
```

### 3. Configure Environment

```bash
cp .env.example .env
```

Edit `.env` and fill in:
```
CLOVER_APP_ID=your_app_id
CLOVER_APP_SECRET=your_app_secret
CLOVER_BASE_URL=https://sandbox.dev.clover.com   # or https://www.clover.com for production
REDIRECT_URI=http://localhost:3000/oauth/callback
SESSION_SECRET=any_random_string
```

### 4. Run

```bash
npm start
```

Open [http://localhost:3000](http://localhost:3000) in your browser.

### 5. Connect

Click **Connect with Clover**, log in with your merchant account, and the app will load all your customers automatically.

---

## How Merging Works

When you merge a duplicate into a primary customer:

1. **Profile data** — Any name fields missing on the primary are copied from the duplicate
2. **Email addresses** — All unique emails from the duplicate are added to the primary
3. **Phone numbers** — All unique phone numbers from the duplicate are added to the primary
4. **Orders** — Every order belonging to the duplicate is reassigned to the primary customer
5. **Deletion** — The duplicate profile is permanently deleted from Clover

---

## Going to Production

1. Change `CLOVER_BASE_URL` to `https://www.clover.com`
2. Update `REDIRECT_URI` to your public-facing domain
3. Use HTTPS (required by Clover for production apps)
4. Submit your app for review in the Clover Developer Dashboard

---

## Notes

- Sessions are in-memory by default and reset on server restart. For production, swap `express-session` for a database-backed store (e.g. `connect-pg-simple`).
- The merge endpoint processes one duplicate at a time. For large batches, consider adding a queue.
- Clover's API may rate-limit large requests; the tool adds pagination for customer fetching but does not currently throttle order reassignment.
