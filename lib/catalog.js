/**
 * Server-side product catalog used by the Vercel functions.
 * Source of truth is products.json, which mirrors data/products.js
 * (the list rendered on the storefront).
 */
const products = require('../products.json');

const byId = new Map(products.map((p) => [p.id, p]));

function getProduct(productId) {
  return byId.get(productId) || null;
}

/** Public web path of a product's PDF (kept for reference; delivery is by email only). */
function pdfWebPath(product) {
  return '/' + String(product.image1 || '').replace(/^\/+/, '');
}

/** Local filesystem path (relative to the project root) of a product's PDF. */
function pdfRelativePath(product) {
  return String(product.image1 || '').replace(/^\/+/, '');
}

/**
 * Encode an order as Stripe session metadata.
 * Stripe allows <= 50 metadata keys and <= 500 characters per value, so the
 * order is split into "order_0", "order_1", ... chunks of "id:qty" pairs.
 */
function encodeOrderMetadata(items) {
  const entries = items.map((it) => `${it.id}:${it.quantity}`);
  const metadata = {};
  let chunk = '';
  let index = 0;
  for (const entry of entries) {
    const next = chunk ? `${chunk},${entry}` : entry;
    if (next.length > 480 && chunk) {
      metadata[`order_${index}`] = chunk;
      index += 1;
      chunk = entry;
    } else {
      chunk = next;
    }
  }
  if (chunk) metadata[`order_${index}`] = chunk;
  return metadata;
}

/**
 * Resolve an order from Stripe session metadata.
 * Current format: order_0, order_1, ... chunks of "id:qty".
 * Legacy format: order_items JSON (from backend/server.js).
 */
function orderItemsFromMetadata(metadata) {
  metadata = metadata || {};
  const items = [];
  const chunkKeys = Object.keys(metadata)
    .filter((k) => /^order_\d+$/.test(k))
    .sort((a, b) => Number(a.slice(6)) - Number(b.slice(6)));
  const entries = [];
  for (const key of chunkKeys) entries.push(...String(metadata[key] || '').split(','));
  for (const entry of entries) {
    const [id, qtyRaw] = entry.split(':');
    const product = getProduct(id);
    if (product) items.push({ id: product.id, quantity: Math.max(1, parseInt(qtyRaw, 10) || 1) });
  }
  if (items.length === 0 && metadata.order_items) {
    try {
      const legacy = JSON.parse(metadata.order_items);
      if (Array.isArray(legacy)) {
        for (const it of legacy) {
          if (it && it.id && getProduct(it.id)) items.push({ id: it.id, quantity: Math.max(1, parseInt(it.quantity, 10) || 1) });
        }
      }
    } catch (e) {
      // ignore malformed legacy metadata
    }
  }
  return items;
}

module.exports = { products, getProduct, pdfWebPath, pdfRelativePath, encodeOrderMetadata, orderItemsFromMetadata };
