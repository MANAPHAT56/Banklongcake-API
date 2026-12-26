import cron from 'node-cron';
import { expireTransactions } from '../workers/expireTransactionsWorker.js';
import { reconcileStripePayouts, exportPayoutsToExcel } from '../workers/stripePayoutWorker.js';
import { logger } from '../lib/logger.js';

export function startScheduler() {
  logger.info(
    'scheduler.start',
    'Transaction expiration scheduler started',
  );

  cron.schedule('* * * * *', async () => {
    try {
      await expireTransactions();
    } catch (err) {
      logger.error(
        'scheduler.expire_transactions_failed',
        err.message,
      );
    }
  });

  logger.info(
    'scheduler.start',
    'Stripe payouts sync scheduler started',
  );

  // Export Stripe Payouts to Excel every day at 00:00 Asia/Bangkok
  cron.schedule('0 0 * * *', async () => {
    try {
      await reconcileStripePayouts();
      await exportPayoutsToExcel();
    } catch (err) {
      logger.error(
        'scheduler.stripe_payouts_export_failed',
        err.message,
      );
    }
  }, {
    timezone: "Asia/Bangkok"
  });

  // Reconcile Stripe Payouts every Sunday at 01:00 Asia/Bangkok
  cron.schedule('0 1 * * 0', async () => {
    try {
      await reconcileStripePayouts();
    } catch (err) {
      logger.error(
        'scheduler.stripe_payouts_reconcile_failed',
        err.message,
      );
    }
  }, {
    timezone: "Asia/Bangkok"
  });
}
