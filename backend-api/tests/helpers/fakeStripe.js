import { getStripe } from '../../src/config/stripe.js';

/** แทนที่ paymentIntents ของ Stripe client ตัวจริงด้วยตัวจำลองในหน่วยความจำ ไม่มี network */
export function installFakeStripe() {
  const intents = new Map();
  const calls = { create: 0, cancel: 0 };
  const control = { failCreate: false, beforeCreate: null };
  let sequence = 0;

  const find = (id) => {
    const intent = intents.get(id);
    if (!intent) throw Object.assign(new Error(`No such payment_intent: ${id}`), { type: 'StripeInvalidRequestError', code: 'resource_missing' });
    return intent;
  };

  Object.assign(getStripe().paymentIntents, {
    async create(params) {
      calls.create += 1;
      if (control.failCreate) throw Object.assign(new Error('Stripe is down'), { type: 'StripeConnectionError' });
      await control.beforeCreate?.(params);
      sequence += 1;
      const id = `pi_fake_${Date.now()}_${sequence}`;
      const intent = {
        id,
        status: 'requires_action',
        next_action: { promptpay_display_qr_code: { data: `TEST-ONLY-NOT-PAYABLE-${id}` } },
        ...params,
      };
      intents.set(id, intent);
      return intent;
    },
    async retrieve(id) {
      return find(id);
    },
    async cancel(id) {
      calls.cancel += 1;
      const intent = find(id);
      if (intent.status === 'succeeded') throw new Error('PaymentIntent already succeeded');
      intent.status = 'canceled';
      return intent;
    },
  });

  return { intents, calls, control };
}
