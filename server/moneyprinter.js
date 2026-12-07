// Commandes "vidéo prompt" (MoneyPrinterTurbo).
// Flux : paiement autorisé (non encaissé) -> file d'attente -> le Mac génère -> relecture
// -> validation = encaissement + e-mail au client. Les commandes vivent dans Supabase (table mpt_orders).
import { randomUUID, timingSafeEqual } from 'node:crypto';
import express from 'express';
import Stripe from 'stripe';
import { supabase, supabaseEnabled } from './supabase.js';
import { sendAlert, sendVideoDelivery } from './mailer.js';

const TABLE = 'mpt_orders';
const BUCKET = 'mpt-videos';
const PRICE_CENTS = Number(process.env.MPT_PRICE_CENTS || 499);
const MIN_PROMPT = 10;
const MAX_PROMPT = 1000;
const AWAITING_TTL_MS = 60 * 60 * 1000; // commande non payée : expirée après 1 h
const QUEUE_TTL_MS = 5 * 24 * 60 * 60 * 1000; // l'autorisation de carte expire vers 7 jours : on annule avant
const STALE_GENERATING_MS = 3 * 60 * 60 * 1000; // génération abandonnée (Mac éteint) : retour en file
const SIGNED_URL_S = 7 * 24 * 60 * 60;
const RATE_WINDOW_MS = 60 * 60 * 1000;
const RATE_MAX = 5;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const PUBLIC_STATUS = {
  awaiting_payment: 'awaiting_payment',
  queued: 'processing',
  generating: 'processing',
  review: 'processing',
  delivering: 'processing',
  delivered: 'completed',
  rejected: 'failed',
  failed: 'failed',
  expired: 'expired',
};

const safeEq = (a, b) => {
  const x = Buffer.from(String(a || ''));
  const y = Buffer.from(String(b || ''));
  return x.length === y.length && timingSafeEqual(x, y);
};

function requireWorker(req, res, next) {
  const key = process.env.MPT_WORKER_KEY;
  if (!key) return res.status(503).json({ error: 'worker_not_configured' });
  if (!safeEq(req.headers['x-worker-key'], key)) return res.status(401).json({ error: 'unauthorized' });
  next();
}

async function getOrder(id) {
  const { data, error } = await supabase.from(TABLE).select('*').eq('id', id).maybeSingle();
  if (error) throw error;
  return data;
}

// Met à jour la commande seulement si son statut actuel est dans onlyIfStatus (évite les doubles actions).
async function setOrder(id, patch, onlyIfStatus) {
  let q = supabase.from(TABLE).update({ ...patch, updated_at: new Date().toISOString() }).eq('id', id);
  if (onlyIfStatus) q = q.in('status', [].concat(onlyIfStatus));
  const { data, error } = await q.select();
  if (error) throw error;
  return data?.[0] || null;
}

export function createMoneyPrinter({ stripeSecretKey, publicBaseUrl }) {
  const stripe = stripeSecretKey ? new Stripe(stripeSecretKey) : null;
  const ipHits = new Map();
  const enabled = () => Boolean(stripe) && supabaseEnabled();

  function rateOk(ip) {
    const now = Date.now();
    const hits = (ipHits.get(ip) || []).filter((t) => now - t < RATE_WINDOW_MS);
    if (hits.length >= RATE_MAX) {
      ipHits.set(ip, hits);
      return false;
    }
    hits.push(now);
    ipHits.set(ip, hits);
    return true;
  }

  async function safeCancel(paymentIntentId, reason) {
    if (!paymentIntentId) return;
    try {
      await stripe.paymentIntents.cancel(paymentIntentId);
      console.log('[MPT] autorisation annulée:', reason);
    } catch (err) {
      console.error('[MPT] annulation échouée:', err?.message);
    }
  }

  function register(app) {
    // MPT-INFO : prix affiché sur la page de commande
    app.get('/api/mpt/info', (req, res) => res.json({ priceCents: PRICE_CENTS, currency: 'eur' }));

    // --- Client : créer une commande ---
    app.post('/api/mpt/order', express.json({ limit: '20kb' }), async (req, res) => {
      try {
        if (!enabled()) return res.status(503).json({ error: 'unavailable' });
        if (!rateOk(req.ip || 'unknown')) return res.status(429).json({ error: 'rate_limited' });
        const { prompt, email, lang, consent } = req.body || {};
        const p = String(prompt || '').trim();
        const mail = String(email || '').trim().toLowerCase();
        if (p.length < MIN_PROMPT || p.length > MAX_PROMPT) return res.status(400).json({ error: 'prompt_invalid' });
        if (!EMAIL_RE.test(mail) || mail.length > 200) return res.status(400).json({ error: 'email_invalid' });
        if (consent !== true && consent !== 'true') return res.status(400).json({ error: 'consent_required' });
        const l = ['fr', 'en', 'nl', 'zh'].includes(lang) ? lang : 'fr';
        const id = randomUUID();
        const session = await stripe.checkout.sessions.create({
          mode: 'payment',
          customer_email: mail,
          line_items: [
            {
              quantity: 1,
              price_data: {
                currency: 'eur',
                unit_amount: PRICE_CENTS,
                product_data: { name: 'Vidéo prompt sous-titrée (livraison sous 48 h)' },
              },
            },
          ],
          payment_intent_data: { capture_method: 'manual', metadata: { mptOrderId: id } },
          client_reference_id: id,
          metadata: { mptOrderId: id },
          success_url: `${publicBaseUrl}/video-prompt.html?mpt=${id}`,
          cancel_url: `${publicBaseUrl}/video-prompt.html?cancelled=1`,
        });
        const { error } = await supabase.from(TABLE).insert({
          id,
          email: mail,
          lang: l,
          prompt: p,
          price_cents: PRICE_CENTS,
          session_id: session.id,
          consent_at: new Date().toISOString(),
        });
        if (error) {
          await stripe.checkout.sessions.expire(session.id).catch(() => {});
          throw error;
        }
        return res.json({ orderId: id, checkoutUrl: session.url });
      } catch (err) {
        console.error('[MPT] création commande échouée:', err?.message);
        return res.status(502).json({ error: 'order_failed' });
      }
    });

    // --- Client : suivre sa commande ---
    app.get('/api/mpt/order/:id', async (req, res) => {
      try {
        if (!enabled()) return res.status(503).json({ error: 'unavailable' });
        if (!UUID_RE.test(req.params.id)) return res.status(404).json({ error: 'order_not_found' });
        const order = await getOrder(req.params.id);
        if (!order) return res.status(404).json({ error: 'order_not_found' });
        const status = PUBLIC_STATUS[order.status] || 'processing';
        const payload = { orderId: order.id, status };
        if (status === 'completed' && order.video_path) {
          const { data } = await supabase.storage.from(BUCKET).createSignedUrl(order.video_path, SIGNED_URL_S);
          if (data?.signedUrl) payload.videoUrl = data.signedUrl;
        }
        return res.json(payload);
      } catch (err) {
        console.error('[MPT] lecture commande échouée:', err?.message);
        return res.status(500).json({ error: 'server_error' });
      }
    });

    // --- Mac (worker) : prendre la plus ancienne commande payée ---
    app.post('/api/mpt/worker/claim', requireWorker, async (req, res) => {
      try {
        if (!supabaseEnabled()) return res.status(503).json({ error: 'unavailable' });
        const { data, error } = await supabase
          .from(TABLE)
          .select('id,prompt,lang')
          .eq('status', 'queued')
          .order('created_at', { ascending: true })
          .limit(1);
        if (error) throw error;
        const row = data?.[0];
        if (!row) return res.json({ order: null });
        const claimed = await setOrder(row.id, { status: 'generating' }, 'queued');
        if (!claimed) return res.json({ order: null });
        return res.json({ order: { id: row.id, prompt: row.prompt, lang: row.lang } });
      } catch (err) {
        console.error('[MPT] claim échoué:', err?.message);
        return res.status(500).json({ error: 'server_error' });
      }
    });

    // --- Mac : envoyer la vidéo générée (statut -> review) ---
    app.put('/api/mpt/worker/:id/video', requireWorker, express.raw({ type: '*/*', limit: '60mb' }), async (req, res) => {
      try {
        if (!UUID_RE.test(req.params.id)) return res.status(404).json({ error: 'order_not_found' });
        const order = await getOrder(req.params.id);
        if (!order) return res.status(404).json({ error: 'order_not_found' });
        if (!['generating', 'review'].includes(order.status)) return res.status(409).json({ error: 'bad_status' });
        if (!Buffer.isBuffer(req.body) || req.body.length < 10000) return res.status(400).json({ error: 'video_invalid' });
        const path = `${order.id}.mp4`;
        const up = await supabase.storage.from(BUCKET).upload(path, req.body, { contentType: 'video/mp4', upsert: true });
        if (up.error) throw up.error;
        await setOrder(order.id, { status: 'review', video_path: path, error: null }, ['generating', 'review']);
        return res.json({ ok: true });
      } catch (err) {
        console.error('[MPT] envoi vidéo échoué:', err?.message);
        return res.status(500).json({ error: 'server_error' });
      }
    });

    // --- Mac : la génération a échoué -> on annule l'autorisation ---
    app.post('/api/mpt/worker/:id/fail', requireWorker, express.json({ limit: '20kb' }), async (req, res) => {
      try {
        if (!UUID_RE.test(req.params.id)) return res.status(404).json({ error: 'order_not_found' });
        const order = await getOrder(req.params.id);
        if (!order) return res.status(404).json({ error: 'order_not_found' });
        const moved = await setOrder(order.id, { status: 'failed', error: String(req.body?.error || 'failed').slice(0, 300) }, ['generating', 'review']);
        if (!moved) return res.status(409).json({ error: 'bad_status' });
        await safeCancel(order.payment_intent_id, 'generation failed');
        return res.json({ ok: true });
      } catch (err) {
        console.error('[MPT] fail échoué:', err?.message);
        return res.status(500).json({ error: 'server_error' });
      }
    });

    // --- Mac : validation -> encaissement + e-mail ---
    app.post('/api/mpt/worker/:id/approve', requireWorker, async (req, res) => {
      try {
        if (!UUID_RE.test(req.params.id)) return res.status(404).json({ error: 'order_not_found' });
        const order = await getOrder(req.params.id);
        if (!order) return res.status(404).json({ error: 'order_not_found' });
        const moved = await setOrder(order.id, { status: 'delivering' }, 'review');
        if (!moved) return res.status(409).json({ error: 'not_in_review' });
        try {
          await stripe.paymentIntents.capture(order.payment_intent_id);
        } catch (err) {
          await setOrder(order.id, { status: 'review', error: ('capture: ' + (err?.message || '')).slice(0, 300) }, 'delivering');
          return res.status(502).json({ error: 'capture_failed', message: err?.message });
        }
        await setOrder(order.id, { status: 'delivered', error: null });
        const { data } = await supabase.storage.from(BUCKET).createSignedUrl(order.video_path, SIGNED_URL_S);
        const link = data?.signedUrl || `${publicBaseUrl}/video-prompt.html?mpt=${order.id}`;
        try {
          await sendVideoDelivery(order.email, link, order.lang);
        } catch (err) {
          await sendAlert('E-mail de livraison non envoyé', `Commande ${order.id} (${order.email}) : ${err?.message}`);
        }
        return res.json({ ok: true });
      } catch (err) {
        console.error('[MPT] approve échoué:', err?.message);
        return res.status(500).json({ error: 'server_error' });
      }
    });

    // --- Mac : refus -> annulation de l'autorisation, le client n'est pas débité ---
    app.post('/api/mpt/worker/:id/reject', requireWorker, async (req, res) => {
      try {
        if (!UUID_RE.test(req.params.id)) return res.status(404).json({ error: 'order_not_found' });
        const order = await getOrder(req.params.id);
        if (!order) return res.status(404).json({ error: 'order_not_found' });
        const moved = await setOrder(order.id, { status: 'rejected' }, ['generating', 'review']);
        if (!moved) return res.status(409).json({ error: 'bad_status' });
        await safeCancel(order.payment_intent_id, 'rejected by owner');
        return res.json({ ok: true });
      } catch (err) {
        console.error('[MPT] reject échoué:', err?.message);
        return res.status(500).json({ error: 'server_error' });
      }
    });
  }

  // Appelé par le webhook Stripe existant pour chaque événement reçu.
  async function handleStripeEvent(event) {
    if (!enabled() || event?.type !== 'payment_intent.amount_capturable_updated') return;
    const pi = event.data.object;
    const id = pi?.metadata?.mptOrderId;
    if (!id) return; // paiement sans rapport avec ce produit
    const order = await getOrder(id);
    if (!order || order.status === 'expired') {
      await safeCancel(pi.id, 'unknown or expired mpt order');
      return;
    }
    if (order.status !== 'awaiting_payment') return; // notification en double
    if (pi.amount_capturable !== order.price_cents || pi.currency !== 'eur') {
      await setOrder(id, { status: 'failed', payment_intent_id: pi.id, error: 'amount_mismatch' });
      await safeCancel(pi.id, 'amount mismatch');
      return;
    }
    await setOrder(id, { status: 'queued', payment_intent_id: pi.id }, 'awaiting_payment');
    await sendAlert('Nouvelle commande vidéo prompt', `Commande ${id}\nLangue : ${order.lang}\nPrompt : ${String(order.prompt).slice(0, 300)}`);
  }

  async function tick() {
    if (!enabled()) return;
    const now = Date.now();
    const iso = (ms) => new Date(now - ms).toISOString();
    // 1. commandes non payées trop anciennes
    const unpaid = await supabase.from(TABLE).select('id,session_id').eq('status', 'awaiting_payment').lt('created_at', iso(AWAITING_TTL_MS));
    for (const o of unpaid.data || []) {
      await setOrder(o.id, { status: 'expired' }, 'awaiting_payment');
      if (o.session_id) await stripe.checkout.sessions.expire(o.session_id).catch(() => {});
    }
    // 2. commandes payées mais jamais livrées avant la fin de l'autorisation de carte
    const old = await supabase.from(TABLE).select('id,payment_intent_id').in('status', ['queued', 'review']).lt('created_at', iso(QUEUE_TTL_MS));
    for (const o of old.data || []) {
      const moved = await setOrder(o.id, { status: 'expired', error: 'queue_ttl' }, ['queued', 'review']);
      if (moved) {
        await safeCancel(o.payment_intent_id, 'queue ttl');
        await sendAlert('Commande vidéo annulée (trop ancienne)', `Commande ${o.id} annulée après 5 jours, le client n'a pas été débité.`);
      }
    }
    // 3. génération abandonnée : retour dans la file
    const stale = await supabase.from(TABLE).select('id').eq('status', 'generating').lt('updated_at', iso(STALE_GENERATING_MS));
    for (const o of stale.data || []) await setOrder(o.id, { status: 'queued' }, 'generating');
  }

  function startBackgroundTasks() {
    const timer = setInterval(() => tick().catch((err) => console.error('[MPT] tick:', err?.message)), 5 * 60 * 1000);
    timer.unref?.();
  }

  return { register, handleStripeEvent, startBackgroundTasks };
}
