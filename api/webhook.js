/**
 * POST /api/webhook  — Stripe webhook (Vercel Function, Node runtime)
 *
 * Stripe signs the exact bytes it sends, so this function reads the raw
 * request body with request.text() and verifies the signature with
 * STRIPE_WEBHOOK_SECRET before doing anything.
 *
 * On checkout.session.completed (payment_status = paid) it emails the buyer
 * the PDFs for the products in the order. Product IDs come from session
 * metadata (order_0, order_1, ...) and are resolved against the server-side
 * catalog. Files are read from the deployment bundle (see vercel.json
 * includeFiles for this function).
 */
import Stripe from 'stripe';
import nodemailer from 'nodemailer';
import fs from 'fs';
import path from 'path';
import catalog from '../lib/catalog.js';

const stripe = new Stripe(process.env.STRIPE_SECRET_KEY);

function escapeHtml(value) {
  return String(value == null ? '' : value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/** Build the buyer's order lines from session metadata. */
export function describeOrder(session) {
  const items = catalog.orderItemsFromMetadata(session.metadata);
  return items.map((item) => {
    const product = catalog.getProduct(item.id);
    return {
      id: item.id,
      quantity: item.quantity,
      name: product ? product.name : 'AI Artwork',
      priceCents: product ? product.priceCents : 0,
      pdfRelativePath: product ? catalog.pdfRelativePath(product) : null,
    };
  });
}

/** Read every purchased PDF from the function bundle. Throws if any is missing. */
export function buildAttachments(orderItems) {
  const attachments = [];
  for (const item of orderItems) {
    if (!item.pdfRelativePath) continue;
    const pdfPath = path.join(process.cwd(), item.pdfRelativePath);
    if (!fs.existsSync(pdfPath)) {
      throw new Error(`PDF file not found in bundle: ${item.pdfRelativePath}`);
    }
    attachments.push({
      filename: path.basename(item.pdfRelativePath),
      content: fs.readFileSync(pdfPath),
      contentType: 'application/pdf',
    });
  }
  return attachments;
}

/** Send the purchase email with the PDF attachments. */
export async function sendPurchaseEmail(session, orderItems) {
  const customerEmail = session.customer_details?.email || session.customer_email;
  if (!customerEmail) {
    console.error('Webhook: no customer email on session', session.id);
    return false;
  }
  if (orderItems.length === 0) {
    console.error('Webhook: no recognized order items in metadata for session', session.id);
    return false;
  }

  const attachments = buildAttachments(orderItems);
  if (attachments.length === 0) {
    throw new Error(`No PDF attachments available for session ${session.id}`);
  }

  const totalAmount = (Number(session.amount_total || 0) / 100).toFixed(2);
  const itemsList = orderItems
    .map((item) => `- ${item.name} (Qty: ${item.quantity}) - $${(item.priceCents / 100).toFixed(2)} each`)
    .join('\n');

  const transporter = nodemailer.createTransport({
    host: process.env.SMTP_HOST || 'smtp-relay.brevo.com',
    port: parseInt(process.env.SMTP_PORT || '587', 10),
    secure: false,
    auth: { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS },
  });

  await transporter.sendMail({
    from: process.env.EMAIL_FROM || 'DA Prints AI <noreply@daprintsai.live>',
    to: customerEmail,
    replyTo: process.env.SMTP_USER,
    headers: { 'X-Mailer': 'DA Prints AI', 'X-Priority': '3' },
    subject: 'Your DA Prints AI Purchase - Digital Downloads',
    text: `Thank you for your purchase from DA Prints AI!\n\nOrder Summary:\n${itemsList}\n\nTotal: $${totalAmount}\n\nYour purchased digital artwork PDF(s) are attached to this email.\n\nPlease note:\n- All images are Generative AI artwork\n- All images are copyright protected\n- All images come in PDF format\n- Perfect for wallpaper, thumbnails, screensavers, or small frames (4x6 or 5x7)\n\nThank you for shopping with DA Prints AI!\n\nBest regards,\nDA Prints AI Team`,
    html: `
      <!DOCTYPE html><html lang="en"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1.0"><title>Order Confirmation</title></head><body style="margin:0;padding:20px;background-color:#f4f4f4;"><div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto;">
        <h2 style="color: #1a73e8; border-bottom: 2px solid #eee; padding-bottom: 10px;">Thank you for your purchase from DA Prints AI!</h2>
        <h3>Order Summary:</h3>
        <ul style="list-style: none; padding: 0;">
          ${orderItems.map((item) => `<li style="padding: 8px 0; border-bottom: 1px solid #eee;"><strong>${escapeHtml(item.name)}</strong><br>Quantity: ${item.quantity} | Price: $${(item.priceCents / 100).toFixed(2)} each</li>`).join('')}
        </ul>
        <p style="font-size: 18px; font-weight: bold; color: #333;">Total: $${totalAmount}</p>
        <div style="background: #f5f5f5; padding: 15px; border-radius: 5px; margin: 20px 0;">
          <p style="margin: 0 0 10px 0;"><strong>Your purchased digital artwork PDF(s) are attached to this email.</strong></p>
        </div>
        <div style="font-size: 12px; color: #666; margin-top: 10px;">
          <p>Please note:</p>
          <ul>
            <li>All images are Generative AI artwork</li>
            <li>All images are copyright protected</li>
            <li>All images come in PDF format</li>
            <li>Perfect for wallpaper, thumbnails, screensavers, or small frames (4x6 or 5x7)</li>
          </ul>
        </div>
        <p style="color: #333; margin-top: 10px;">Thank you for shopping with DA Prints AI!<br><em>DA Prints AI Team</em></p>
      </div></body></html>`,
    attachments,
  });

  console.log(`Webhook: emailed ${attachments.length} PDF(s) to ${customerEmail} for session ${session.id}`);
  return true;
}

/** Handle a verified Stripe event. Returns a status code for the response. */
export async function handleEvent(event) {
  if (event.type === 'checkout.session.completed' || event.type === 'checkout.session.async_payment_succeeded') {
    const session = event.data.object;
    if (session.payment_status !== 'paid') return 200;
    const orderItems = describeOrder(session);
    await sendPurchaseEmail(session, orderItems);
  }
  return 200;
}

export async function POST(request) {
  const secret = process.env.STRIPE_WEBHOOK_SECRET;
  if (!secret) {
    console.error('Webhook: STRIPE_WEBHOOK_SECRET is not configured');
    return Response.json({ error: 'Webhook not configured' }, { status: 500 });
  }
  const signature = request.headers.get('stripe-signature');
  const rawBody = await request.text();
  let event;
  try {
    event = stripe.webhooks.constructEvent(rawBody, signature || '', secret);
  } catch (err) {
    console.error('Webhook: signature verification failed:', err.message);
    return Response.json({ error: `Webhook Error: ${err.message}` }, { status: 400 });
  }
  try {
    await handleEvent(event);
    return Response.json({ received: true });
  } catch (err) {
    // Return 500 so Stripe retries a failed fulfillment (e.g. SMTP hiccup).
    console.error('Webhook: fulfillment failed:', err);
    return Response.json({ error: 'Fulfillment failed' }, { status: 500 });
  }
}
