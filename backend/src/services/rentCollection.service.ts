import { RentChargeStatus } from '@prisma/client';
import { scheduleJob } from 'node-schedule';
import { prisma } from '../config/database';
import { sendEmail } from './emailService';

const REMINDER_WINDOW_DAYS = 3;
const REMINDER_COOLDOWN_HOURS = 72;
const DAY_MS = 24 * 60 * 60 * 1000;

function money(value: number): string {
  return value.toFixed(2);
}

/**
 * Sends rent reminders from the durable RentCharge ledger.
 *
 * The previous version keyed reminders off Lease.renewalDate, which is a lease
 * renewal date, not a rent due date, and it had no memory: it emailed every
 * active lease every day. This version only considers charges that are still
 * owed and due within the next three days (or already overdue), and stamps
 * lastReminderAt so the same charge is not emailed again for 72 hours.
 */
class RentCollectionService {
  public initialize() {
    scheduleJob('0 0 * * *', () => this.collectDueRents());
  }

  public async collectDueRents(now: Date = new Date()) {
    const horizon = new Date(now.getTime() + REMINDER_WINDOW_DAYS * DAY_MS);
    const cooldown = new Date(now.getTime() - REMINDER_COOLDOWN_HOURS * 60 * 60 * 1000);

    const charges = await prisma.rentCharge.findMany({
      where: {
        status: { in: [RentChargeStatus.OPEN, RentChargeStatus.PARTIAL] },
        dueDate: { lte: horizon },
        OR: [{ lastReminderAt: null }, { lastReminderAt: { lt: cooldown } }],
      },
      include: {
        Tenant: { select: { email: true, firstName: true } },
        Rental: { select: { title: true, unitNumber: true } },
      },
      orderBy: { dueDate: 'asc' },
      take: 500,
    });

    let sent = 0;
    for (const charge of charges) {
      const outstanding = Math.max(0, Math.round((charge.amountDue - charge.amountPaid) * 100) / 100);
      if (outstanding <= 0) continue;

      try {
        await this.sendRentReminder({
          email: charge.Tenant.email,
          name: charge.Tenant.firstName,
          amount: outstanding,
          dueDate: charge.dueDate,
          rental: charge.Rental.title,
          unit: charge.Rental.unitNumber,
          now,
        });
        await prisma.rentCharge.update({
          where: { id: charge.id },
          data: { lastReminderAt: new Date() },
        });
        sent += 1;
      } catch (error) {
        // One bad mailbox must not stop the rest of the run. Leave the stamp
        // untouched so the next daily run retries this charge.
        console.error('Rent reminder failed for charge', charge.id, error instanceof Error ? error.name : 'unknown');
      }
    }

    return { considered: charges.length, sent };
  }

  private async sendRentReminder(input: {
    email: string;
    name: string;
    amount: number;
    dueDate: Date;
    rental: string;
    unit: string | null;
    now: Date;
  }) {
    const due = input.dueDate.getTime();
    const diffDays = Math.ceil((due - input.now.getTime()) / DAY_MS);
    const place = input.unit ? input.rental + ', Unit ' + input.unit : input.rental;

    let subject = 'Upcoming rent payment reminder';
    if (diffDays < 0) {
      subject = 'Rent payment overdue';
    } else if (diffDays <= REMINDER_WINDOW_DAYS) {
      subject = 'Rent payment due soon';
    }

    const timing = diffDays < 0
      ? 'was due ' + Math.abs(diffDays) + ' day' + (Math.abs(diffDays) === 1 ? '' : 's') + ' ago'
      : diffDays === 0
        ? 'is due today'
        : 'is due in ' + diffDays + ' day' + (diffDays === 1 ? '' : 's');

    const text = [
      'Dear ' + input.name + ',',
      '',
      'Your rent payment of $' + money(input.amount) + ' for ' + place + ' ' + timing + '.',
      '',
      'You can view the charge and pay online from the tenant app.',
      '',
      'Thank you,',
      'PropertyFlow',
    ].join('\n');

    await sendEmail(input.email, subject, text);
  }
}

export const rentCollectionService = new RentCollectionService();
