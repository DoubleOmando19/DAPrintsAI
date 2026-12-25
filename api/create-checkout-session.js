const stripe = require('stripe')(process.env.STRIPE_SECRET_KEY);
const { getProduct, encodeOrderMetadata } = require('../lib/catalog');

/**
 * POST /api/create-checkout-session
 *
 * The browser sends only product IDs and quantities. Prices, names and images
 * are looked up here from the server-side catalog (products.json), so a
 * tampered priceCents/name from the client is ignored.
 */
module.exports = async (req, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  if (req.method === 'OPTIONS') return res.status(200).end();
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });
  try {
    const { lineItems } = req.body || {};
    if (!Array.isArray(lineItems) || lineItems.length === 0) {
      return res.status(400).json({ error: 'Cart is empty' });
    }

    // Merge duplicate product IDs and validate every product on the server.
    const quantities = new Map();
    for (const item of lineItems) {
      const product = item && typeof item.id === 'string' ? getProduct(item.id) : null;
      if (!product) {
        return res.status(400).json({ error: 'Unknown product in cart. Please refresh the page and try again.' });
      }
      const qty = Math.max(1, Math.min(99, parseInt(item.quantity, 10) || 1));
      quantities.set(product.id, Math.min(99, (quantities.get(product.id) || 0) + qty));
    }

    const orderItems = [...quantities.entries()].map(([id, quantity]) => ({ id, quantity }));
    const baseUrl = process.env.BASE_URL || 'https://daprintsai.live';

    const stripeLineItems = orderItems.map(({ id, quantity }) => {
      const product = getProduct(id);
      return {
        price_data: {
          currency: 'usd',
          product_data: {
            name: product.name,
            images: product.image ? [`${baseUrl}/${product.image}`] : [],
            metadata: { product_id: product.id },
          },
          unit_amount: product.priceCents,
        },
        quantity,
      };
    });

    const session = await stripe.checkout.sessions.create({
      payment_method_types: ['card'],
      mode: 'payment',
      line_items: stripeLineItems,
      // Lets buyers enter a Stripe promotion code (e.g. DAPRINTS15) at checkout.
      allow_promotion_codes: true,
      // Product IDs + quantities, so the webhook knows exactly which PDFs to email.
      metadata: encodeOrderMetadata(orderItems),
      success_url: baseUrl + '/checkout.html?session_id={CHECKOUT_SESSION_ID}&status=success',
      cancel_url: baseUrl + '/checkout.html?status=cancelled',
    });
    res.status(200).json({ id: session.id, url: session.url });
  } catch (error) {
    console.error('Checkout error:', error);
    res.status(500).json({ error: 'Failed to create checkout session', details: error.message });
  }
};
