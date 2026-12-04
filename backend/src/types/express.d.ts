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
import type { AIOutputType, AIProvider } from '@prisma/client';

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

    interface Response {
      /**
       * AI-disclosure metadata attached by `setAIDisclosureMetadata` and read by
       * `aiDisclosureMiddleware` when the response body is serialized. When set,
       * the middleware persists an AIDisclosure row and stamps the X-AI-* headers.
       */
      aiDisclosureMetadata?: {
        outputType: AIOutputType;
        provider: AIProvider;
        modelName: string;
        modelVersion?: string;
        promptHash?: string;
        inputSummary?: string;
        outputId?: string;
        outputEntityType: string;
        acknowledgmentRequired?: boolean;
      };
    }
  }
}

export {};
