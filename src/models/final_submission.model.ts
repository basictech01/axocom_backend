import type { RowDataPacket } from "mysql2";

export const FINAL_SUBMISSIONS_TABLE = "hackathon_final_submissions";

export const PRODUCT_STAGES = ["research", "prototype", "mvp", "field_pilot", "live"] as const;
export const DEPLOYMENT_STATUSES = ["not_deployed", "internal_testing", "field_pilot", "live"] as const;
export const CLAIM_BASES = ["measured", "estimated"] as const;
export const REVENUE_STATUSES = ["generated", "none", "not_applicable"] as const;
export const ENGAGEMENT_STATUSES = ["presented", "none"] as const;
export const ENGAGEMENT_FORMATS = ["demo", "field_visit", "meeting", "formal_presentation", "other"] as const;
export const ENGAGEMENT_OUTCOMES = [
    "feedback_only",
    "interested",
    "follow_up",
    "pilot_agreed",
    "deployed",
    "declined",
] as const;
export const FINAL_SUBMISSION_STATUSES = ["draft", "submitted"] as const;
export const FINAL_REVIEW_STATUSES = ["unreviewed", "reviewed", "needs_clarification"] as const;
export const FINAL_EVIDENCE_STATUSES = ["unreviewed", "supported", "partially_supported", "unsupported"] as const;

export type ProductStage = (typeof PRODUCT_STAGES)[number];
export type DeploymentStatus = (typeof DEPLOYMENT_STATUSES)[number];
export type ClaimBasis = (typeof CLAIM_BASES)[number];
export type RevenueStatus = (typeof REVENUE_STATUSES)[number];
export type EngagementStatus = (typeof ENGAGEMENT_STATUSES)[number];
export type EngagementFormat = (typeof ENGAGEMENT_FORMATS)[number];
export type EngagementOutcome = (typeof ENGAGEMENT_OUTCOMES)[number];
export type FinalSubmissionStatus = (typeof FINAL_SUBMISSION_STATUSES)[number];
export type FinalReviewStatus = (typeof FINAL_REVIEW_STATUSES)[number];
export type FinalEvidenceStatus = (typeof FINAL_EVIDENCE_STATUSES)[number];

/** Optional text/URL/date fields use "" for "not provided"; unknown counts use null, never 0. */
export interface Deployment {
    location: string;
    organisation: string;
    startDate: string;
    endDate: string;
    ongoing: boolean;
    targetUsers: string;
    useCase: string;
    fieldActivities: string;
    operatedBy: string;
}

export interface OutcomeMetric {
    name: string;
    unit: string;
    baseline: number | null;
    result: number | null;
    periodStart: string;
    periodEnd: string;
    sampleSize: number | null;
    method: string;
    basis: ClaimBasis | null;
    evidenceUrl: string;
}

export interface RevenueEntry {
    /** Decimal string with at most two fractional digits, kept exact. */
    amount: string;
    currency: string;
    periodStart: string;
    periodEnd: string;
    payingCustomers: number | null;
    source: string;
    evidenceUrl: string;
}

export interface StakeholderEngagement {
    organisation: string;
    department: string;
    stakeholderRole: string;
    stakeholderName: string;
    date: string;
    format: EngagementFormat | null;
    presented: string;
    feedback: string;
    changesMade: string;
    outcome: EngagementOutcome | null;
    nextAction: string;
    evidenceUrl: string;
}

export interface TeamContribution {
    /** "lead" for the team leader, otherwise the solution_team_members id. */
    memberId: string;
    /** Snapshot of the roster name at save time; set by the server. */
    name: string;
    role: string;
    active: boolean;
    contribution: string;
    resumeUrl: string;
}

export interface FinalReport {
    solution: {
        oneLiner: string;
        uniqueInsight: string;
        problemSummary: string;
        affectedUsers: string;
        priorWork: string;
        workingFeatures: string;
        incompleteFeatures: string;
        stage: ProductStage | null;
        demoUrl: string;
        repositoryUrl: string;
        presentationUrl: string;
    };
    journey: {
        initialUnderstanding: string;
        initialBuild: string;
        initialAssumptions: string;
        researchMethods: string;
        keyFindings: string;
        assumptionsChanged: string;
        days1To30: string;
        days31To60: string;
        days61To90: string;
        initialVsFinal: string;
        remainingGaps: string;
        fullReportUrl: string;
    };
    implementation: {
        status: DeploymentStatus | null;
        summary: string;
        deployments: Deployment[];
        whatWorked: string;
        whatFailed: string;
        adoptionBarriers: string;
    };
    impact: {
        outcomeSummary: string;
        beneficiaryGroups: string;
        metrics: OutcomeMetric[];
    };
    reach: {
        directBeneficiaries: number | null;
        indirectReach: number | null;
        uniqueUsers: number | null;
        activeUsers: number | null;
        organisationsServed: number | null;
        usageEvents: number | null;
        basis: ClaimBasis | null;
        periodStart: string;
        periodEnd: string;
        countingMethod: string;
        activeUserDefinition: string;
    };
    revenue: {
        status: RevenueStatus | null;
        entries: RevenueEntry[];
        invoicedUnpaid: string;
        grantsAndInvestment: string;
        projections: string;
        costSavings: string;
    };
    engagements: {
        status: EngagementStatus | null;
        entries: StakeholderEngagement[];
    };
    security: {
        dataCollected: string;
        dataStorage: string;
        securityMeasures: string;
        thirdPartyServices: string;
        thirdPartyFailure: string;
        aiUsage: string;
        consentAndCompliance: string;
    };
    usability: {
        lowLiteracyUse: string;
        languages: string;
        lowConnectivity: string;
        localDeployment: string;
        devices: string;
        accessibility: string;
    };
    team: {
        contributions: TeamContribution[];
        teamFit: string;
        lessonsLearned: string;
    };
    /** Kept apart from `team` so the team section can be shared with hiring partners on its own. */
    plans: {
        fundingPlan: string;
        risks: string;
        next30Days: string;
        next90Days: string;
        supportNeeded: string;
        maintenanceOwner: string;
    };
    declaration: {
        accurate: boolean;
        evidencePermission: boolean;
    };
}

export interface RosterMember {
    memberId: string;
    name: string;
}

export interface FinalSubmissionRow extends RowDataPacket {
    id: string;
    solution_id: string;
    status: FinalSubmissionStatus;
    version: number;
    report: FinalReport | string;
    stage: string | null;
    deployment_status: string | null;
    revenue_status: string | null;
    last_submitted_at: Date | null;
    review_status: FinalReviewStatus;
    evidence_status: FinalEvidenceStatus;
    admin_note: string | null;
    clarification_message: string | null;
    reviewed_at: Date | null;
    reviewed_by_admin_id: number | null;
    created_at: Date;
    updated_at: Date;
}

export interface FinalSubmissionListRow extends RowDataPacket {
    solution_id: string;
    team_lead_name: string;
    email: string;
    phone: string;
    problem_code: string;
    solution_title: string;
    solution_status: string;
    team_size: number;
    final_submission_id: string | null;
    final_status: FinalSubmissionStatus | null;
    stage: string | null;
    deployment_status: string | null;
    revenue_status: string | null;
    review_status: FinalReviewStatus | null;
    evidence_status: FinalEvidenceStatus | null;
    last_submitted_at: Date | null;
    updated_at: Date | null;
}

export type FinalSubmissionListFilters = {
    submissionStatus?: string | null;
    reviewStatus?: string | null;
    problemCode?: string | null;
    stage?: string | null;
    deploymentStatus?: string | null;
    revenueStatus?: string | null;
    search?: string | null;
    page?: number;
    limit?: number;
};

export type FinalReviewInput = {
    reviewStatus: FinalReviewStatus;
    evidenceStatus: FinalEvidenceStatus;
    adminNote?: string | null;
    clarificationMessage?: string | null;
};
