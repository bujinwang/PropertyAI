import { Request, Response, NextFunction } from 'express';
import { ComplianceType } from '@prisma/client';
import { prisma } from '../config/database';
import { AppError } from '../middleware/errorMiddleware';
import { backgroundCheckService } from '../services/backgroundCheck.service';
import { auditService } from '../services/audit.service';
import { screeningCriteriaService } from '../services/screeningCriteria.service';

/**
 * Run tenant screening against the configured consumer-reporting agencies.
 *
 * WHAT CHANGED AND WHY
 * --------------------
 * The previous handler took `applicationId` from an unauthenticated body, called
 * both providers, and returned `{ transunionResult, experianResult }` — the raw
 * consumer report, including the applicant's criminal and eviction history — to
 * whoever asked. Anyone who knew or guessed an application id could pull a
 * third party's background report.
 *
 * Now:
 *   1. the route requires an authenticated operator (ADMIN / PROPERTY_MANAGER);
 *   2. no check runs without a recorded FCRA authorisation from the applicant;
 *   3. the result is persisted as a ScreeningReport tied to the consent, the
 *      criteria version in force, and the applicant's application;
 *   4. the response carries the report id and per-provider status only. Report
 *      bodies stay server-side.
 */
export const performCheck = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const applicationId = req.body?.applicationId;

    if (!applicationId) {
      return next(new AppError('applicationId is required', 400));
    }

    const application = await prisma.application.findUnique({
      where: { id: applicationId },
      select: { id: true, applicantId: true, rentalId: true, screeningCriteriaId: true },
    });

    if (!application) {
      return next(new AppError('Application not found', 404));
    }

    // FCRA: a consumer report may only be obtained for a permissible purpose
    // that the consumer authorised. No consent on file means no pull.
    const consent = await prisma.consent.findFirst({
      where: { userId: application.applicantId, type: 'FCRA_SCREENING' },
      orderBy: { agreedAt: 'desc' },
    });

    if (!consent) {
      return next(
        new AppError('No FCRA screening authorization on file for this applicant', 403)
      );
    }

    // A report is evidence about a decision. Once a decision is recorded, the
    // report is immutable in practice: re-running the check would overwrite the
    // criteria and provider summary the decision was based on.
    const existingReport = await prisma.screeningReport.findUnique({
      where: { applicationId: application.id },
      select: { id: true, criteriaId: true, DecisionRecord: { select: { id: true } } },
    });
    if (existingReport?.DecisionRecord) {
      return next(
        new AppError(
          'A screening decision is already recorded for this application. Re-running the check would invalidate the decision record.',
          409
        )
      );
    }

    // The standard the applicant was measured against is the version pinned at
    // submission, not whatever is active now. If the application predates
    // criteria pinning, fall back to the active version (and store it).
    const criteria = application.screeningCriteriaId
      ? await prisma.screeningCriteria.findUnique({
          where: { id: application.screeningCriteriaId },
        })
      : await screeningCriteriaService.getActiveCriteria(application.rentalId);

    let transunionResult: any;
    let experianResult: any;

    try {
      transunionResult = await backgroundCheckService.runTransunionCheck(application.applicantId);
      experianResult = await backgroundCheckService.runExperianCheck(application.applicantId);
    } catch (providerError: any) {
      // Provider errors can contain request ids and applicant identifiers. Log
      // them; never forward them to the caller.
      console.error('Background check provider failure:', providerError?.message);
      return next(new AppError('Background check provider is unavailable', 502));
    }

    const summarise = (result: any) => ({
      status: result?.status ?? 'UNKNOWN',
      referenceId: result?.requestId ?? result?.id ?? null,
    });

    const providerSummary = {
      transunion: summarise(transunionResult),
      experian: summarise(experianResult),
    };

    const report = await prisma.screeningReport.upsert({
      where: { applicationId: application.id },
      create: {
        applicationId: application.id,
        criteriaId: criteria?.id ?? null,
        consentId: consent.id,
        provider: 'TRANSUNION+EXPERIAN',
        permissiblePurpose: 'TENANT_SCREENING',
        scoreFactors: providerSummary,
      },
      update: {
        // Keep the criteria pinned on the existing report; only a report that
        // predates criteria gets one attached on refresh. Without this branch a
        // legacy report could never be associated with a standard, and the
        // decision guard would reject it with "no criteria" forever.
        criteriaId: existingReport?.criteriaId ?? criteria?.id ?? null,
        consentId: consent.id,
        scoreFactors: providerSummary,
      },
    });

    try {
      await auditService.logComplianceAction(
        req,
        'BACKGROUND_CHECK_RUN',
        'ScreeningReport',
        report.id,
        ComplianceType.FCRA,
        providerSummary
      );
    } catch (auditError) {
      // The pull already happened and is persisted; a failed audit write is
      // logged but must not make the caller think the check did not run.
      console.error('Failed to audit background check:', auditError);
    }

    return res.status(201).json({
      success: true,
      data: {
        screeningReportId: report.id,
        providers: providerSummary,
      },
    });
  } catch (error) {
    next(error);
  }
};

export const backgroundCheckController = {
  performCheck,
};
