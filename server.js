require('dotenv').config();
const express = require('express');
const session = require('express-session');
const axios = require('axios');
const path = require('path');

const app = express();
app.use(express.json());
app.use(express.static('public'));
app.use(session({
  secret: process.env.SESSION_SECRET || 'clover-merge-secret',
  resave: false,
  saveUninitialized: false,
  cookie: { secure: false, maxAge: 24 * 60 * 60 * 1000 }
}));

const BASE_URL = process.env.CLOVER_BASE_URL || 'https://sandbox.dev.clover.com';
const APP_ID = process.env.CLOVER_APP_ID;
const APP_SECRET = process.env.CLOVER_APP_SECRET;
const REDIRECT_URI = process.env.REDIRECT_URI || 'http://localhost:3000/oauth/callback';

// ── Auth middleware ──────────────────────────────────────────────────────────
function requireAuth(req, res, next) {
  if (!req.session.token || !req.session.merchantId) {
    return res.status(401).json({ error: 'Not authenticated' });
  }
  next();
}

// ── OAuth ────────────────────────────────────────────────────────────────────
app.get('/oauth/start', (req, res) => {
  const url = `${BASE_URL}/oauth/authorize?client_id=${APP_ID}&redirect_uri=${encodeURIComponent(REDIRECT_URI)}&response_type=code`;
  res.redirect(url);
});

app.get('/oauth/callback', async (req, res) => {
  const { code, merchant_id } = req.query;
  if (!code) return res.status(400).send('Missing authorization code');

  try {
    const resp = await axios.get(`${BASE_URL}/oauth/token`, {
      params: { client_id: APP_ID, client_secret: APP_SECRET, code }
    });
    req.session.token = resp.data.access_token;
    req.session.merchantId = merchant_id || resp.data.merchant_id;
    res.redirect('/');
  } catch (err) {
    console.error('OAuth error:', err.response?.data || err.message);
    res.status(500).send('OAuth failed. Check your credentials in .env');
  }
});

app.get('/oauth/status', (req, res) => {
  res.json({
    authenticated: !!(req.session.token && req.session.merchantId),
    merchantId: req.session.merchantId || null
  });
});

app.post('/oauth/logout', (req, res) => {
  req.session.destroy();
  res.json({ ok: true });
});

// ── Clover API proxy helper ──────────────────────────────────────────────────
async function clover(method, path, session, data = null) {
  const url = `${BASE_URL}/v3/merchants/${session.merchantId}${path}`;
  const config = {
    method,
    url,
    headers: { Authorization: `Bearer ${session.token}` }
  };
  if (data) config.data = data;
  const resp = await axios(config);
  return resp.data;
}

// ── Customers ────────────────────────────────────────────────────────────────
app.get('/api/customers', requireAuth, async (req, res) => {
  try {
    let all = [];
    let offset = 0;
    const limit = 100;

    // Paginate through all customers
    while (true) {
      const data = await clover('get',
        `/customers?limit=${limit}&offset=${offset}&expand=emailAddresses,phoneNumbers,addresses,cards`,
        req.session
      );
      const elements = data.elements || [];
      all = all.concat(elements);
      if (elements.length < limit) break;
      offset += limit;
    }

    res.json({ customers: all, total: all.length });
  } catch (err) {
    console.error('Fetch customers error:', err.response?.data || err.message);
    res.status(500).json({ error: err.response?.data?.message || err.message });
  }
});

// ── Get orders for a customer ────────────────────────────────────────────────
app.get('/api/customers/:id/orders', requireAuth, async (req, res) => {
  try {
    const data = await clover('get',
      `/orders?filter=customers.id%3D${req.params.id}&limit=1000`,
      req.session
    );
    res.json(data);
  } catch (err) {
    res.status(500).json({ error: err.response?.data?.message || err.message });
  }
});

// ── Merge customers ──────────────────────────────────────────────────────────
// primaryId   = customer to keep
// duplicateId = customer to remove
app.post('/api/customers/merge', requireAuth, async (req, res) => {
  const { primaryId, duplicateId } = req.body;
  if (!primaryId || !duplicateId) {
    return res.status(400).json({ error: 'primaryId and duplicateId are required' });
  }
  if (primaryId === duplicateId) {
    return res.status(400).json({ error: 'Cannot merge a customer with itself' });
  }

  const log = [];

  try {
    // 1. Fetch both customer profiles
    const [primary, duplicate] = await Promise.all([
      clover('get', `/customers/${primaryId}?expand=emailAddresses,phoneNumbers,addresses,cards`, req.session),
      clover('get', `/customers/${duplicateId}?expand=emailAddresses,phoneNumbers,addresses,cards`, req.session)
    ]);
    log.push(`Fetched both customer profiles`);

    // 2. Merge missing fields onto primary
    const updates = {};
    if (!primary.firstName && duplicate.firstName) updates.firstName = duplicate.firstName;
    if (!primary.lastName  && duplicate.lastName)  updates.lastName  = duplicate.lastName;

    if (Object.keys(updates).length > 0) {
      await clover('post', `/customers/${primaryId}`, req.session, updates);
      log.push(`Merged name fields: ${JSON.stringify(updates)}`);
    }

    // 3. Move email addresses
    const existingEmails = new Set(
      (primary.emailAddresses?.elements || []).map(e => e.emailAddress?.toLowerCase())
    );
    const dupeEmails = duplicate.emailAddresses?.elements || [];
    for (const em of dupeEmails) {
      if (!existingEmails.has(em.emailAddress?.toLowerCase())) {
        await clover('post', `/customers/${primaryId}/email_addresses`, req.session, {
          emailAddress: em.emailAddress
        });
        log.push(`Moved email: ${em.emailAddress}`);
      }
    }

    // 4. Move phone numbers
    const existingPhones = new Set(
      (primary.phoneNumbers?.elements || []).map(p => p.phoneNumber?.replace(/\D/g, ''))
    );
    const dupePhones = duplicate.phoneNumbers?.elements || [];
    for (const ph of dupePhones) {
      const clean = ph.phoneNumber?.replace(/\D/g, '');
      if (!existingPhones.has(clean)) {
        await clover('post', `/customers/${primaryId}/phone_numbers`, req.session, {
          phoneNumber: ph.phoneNumber
        });
        log.push(`Moved phone: ${ph.phoneNumber}`);
      }
    }

    // 5. Reassign orders from duplicate → primary
    let ordersMoved = 0;
    try {
      const ordersData = await clover('get',
        `/orders?filter=customers.id%3D${duplicateId}&limit=1000`,
        req.session
      );
      const orders = ordersData.elements || [];

      for (const order of orders) {
        try {
          await clover('post', `/orders/${order.id}`, req.session, {
            customers: [{ id: primaryId }]
          });
          ordersMoved++;
        } catch (orderErr) {
          log.push(`Warning: could not reassign order ${order.id}: ${orderErr.message}`);
        }
      }
      log.push(`Reassigned ${ordersMoved} order(s) to primary customer`);
    } catch (ordErr) {
      log.push(`Warning: could not fetch orders for duplicate: ${ordErr.message}`);
    }

    // 6. Delete duplicate customer
    await clover('delete', `/customers/${duplicateId}`, req.session);
    log.push(`Deleted duplicate customer ${duplicateId}`);

    res.json({
      success: true,
      primaryId,
      duplicateId,
      ordersMoved,
      log
    });

  } catch (err) {
    console.error('Merge error:', err.response?.data || err.message);
    res.status(500).json({
      error: err.response?.data?.message || err.message,
      log
    });
  }
});

// ── Start ────────────────────────────────────────────────────────────────────
const PORT = process.env.PORT || 3000;
app.listen(PORT, () => {
  console.log(`\n🍺 Clover Customer Merge running at http://localhost:${PORT}`);
  console.log(`   OAuth start: http://localhost:${PORT}/oauth/start\n`);
});
