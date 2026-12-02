/**
 * Global Express type augmentations for the backend.
 *
 * `req.user` is declared by passport's own global augmentation
 * (`@types/passport`) as an empty `Express.User`; the project augments that
 * interface with the hydrated Prisma row (see `src/middleware/requireAuth.ts`
 * and `src/middleware/authMiddleware.ts`). This file also adds the
 * project-specific `rawBody` slot.
 */
import type { User as PrismaUser } from '@prisma/client';

declare global {
  namespace Express {
    // At runtime the auth middleware assigns the full Prisma `User` row to
    // `req.user` (requireAuth.ts / authMiddleware.ts), not just a JWT payload.
    interface User extends PrismaUser {}

    interface Request {
      /**
       * The exact, unparsed request body bytes.
       *
       * Populated by the `verify` hook on `express.json()` in `src/app.ts`. It is
       * required by Stripe's `webhooks.constructEvent`, which authenticates a
       * webhook by recomputing a signature over the exact bytes Stripe sent.
       * A parsed (`req.body`) object has already been deserialized and cannot be
       * re-serialized byte-for-byte, so it can never be used for verification.
       */
      rawBody?: Buffer;
    }
  }
}

export {};
