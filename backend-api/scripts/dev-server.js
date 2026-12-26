// Backend สำหรับ docker-compose.development.yml
// ไม่มี Stripe key: ใช้ Stripe จำลอง สั่งซื้อและกดจำลองการชำระเงินได้ แต่ QR จ่ายเงินจริงไม่ได้
const { NODE_ENV, STRIPE_SECRET_KEY = '' } = process.env;

if (NODE_ENV === 'production' || /^(sk|rk)_live/.test(STRIPE_SECRET_KEY)) {
  throw new Error('dev-server is for development only and refuses live Stripe keys.');
}

if (!STRIPE_SECRET_KEY) {
  process.env.STRIPE_SECRET_KEY = 'sk_test_not_a_real_key';
  const { installFakeStripe } = await import('../tests/helpers/fakeStripe.js');
  installFakeStripe();
  console.log('Stripe: simulated (no STRIPE_SECRET_KEY)');
}

await import('../src/index.js');
