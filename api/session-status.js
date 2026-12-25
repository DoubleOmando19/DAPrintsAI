const stripe = require('stripe')(process.env.STRIPE_SECRET_KEY);
const { getProduct, orderItemsFromMetadata } = require('../lib/catalog');

/**
 * GET /api/session-status?session_id=...
 *
 * Returns the fields checkout.html / scripts/integration.js read:
 *   status, customerEmail, amountTotal, orderItems[{ id, name, quantity, priceCents }]
 * All values come from Stripe + the server-side catalog.
 */
module.exports = async (req, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  const { session_id } = req.query;
  if (!session_id) return res.status(400).json({ error: 'Missing session_id' });
  try {
    const session = await stripe.checkout.sessions.retrieve(session_id);
    const orderItems = orderItemsFromMetadata(session.metadata).map((item) => {
      const product = getProduct(item.id);
      return {
        id: item.id,
        name: product ? product.name : 'Artwork',
        quantity: item.quantity,
        priceCents: product ? product.priceCents : 0,
      };
    });
    res.json({
      status: session.payment_status,
      customerEmail: session.customer_details?.email || session.customer_email || null,
      amountTotal: session.amount_total,
      orderItems,
    });
  } catch (error) {
    console.error('Session status error:', error.message);
    res.status(404).json({ error: 'Failed to retrieve session status' });
  }
};
