import {
    CLAIM_BASES,
    DEPLOYMENT_STATUSES,
    ENGAGEMENT_FORMATS,
    ENGAGEMENT_OUTCOMES,
    ENGAGEMENT_STATUSES,
    PRODUCT_STAGES,
    REVENUE_STATUSES,
    type FinalReport,
    type RosterMember,
} from "../models/final_submission.model";

const ONE_LINER = 50;
const SHORT_TEXT = 300;
const LONG_TEXT = 5000;
const MAX_URL = 2000;
const MAX_COUNT = 1_000_000_000_000;
const MAX_REPORT_BYTES = 300_000;

export const LIST_LIMITS = {
    deployments: 20,
    metrics: 20,
    revenue: 20,
    engagements: 40,
} as const;

type Obj = Record<string, unknown>;

function isPlainObject(value: unknown): value is Obj {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}

function todayPlusOneDay(): string {
    // One day of slack so a team in IST is never rejected by a server on UTC.
    return new Date(Date.now() + 86_400_000).toISOString().slice(0, 10);
}

/** Reads untrusted input into the canonical report shape, collecting every problem. */
class Reader {
    errors: string[] = [];

    object(source: Obj, key: string, label: string): Obj {
        const value = source[key];
        if (value === undefined || value === null) return {};
        if (!isPlainObject(value)) {
            this.errors.push(`${label} is invalid`);
            return {};
        }
        return value;
    }

    text(source: Obj, key: string, label: string, max = LONG_TEXT): string {
        const value = source[key];
        if (value === undefined || value === null) return "";
        if (typeof value !== "string") {
            this.errors.push(`${label} must be text`);
            return "";
        }
        const trimmed = value.trim();
        if (trimmed.length > max) this.errors.push(`${label} must be at most ${max} characters`);
        return trimmed.slice(0, max);
    }

    url(source: Obj, key: string, label: string): string {
        const value = this.text(source, key, label, MAX_URL);
        if (!value) return "";
        try {
            if (new URL(value).protocol === "https:") return value;
        } catch {
            // Reported below.
        }
        this.errors.push(`${label} must be a valid https:// link`);
        return "";
    }

    date(source: Obj, key: string, label: string): string {
        const value = this.text(source, key, label, 10);
        if (!value) return "";
        const parsed = new Date(`${value}T00:00:00Z`);
        if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || Number.isNaN(parsed.getTime())
            || parsed.toISOString().slice(0, 10) !== value) {
            this.errors.push(`${label} must be a valid date`);
            return "";
        }
        if (value > todayPlusOneDay()) {
            this.errors.push(`${label} cannot be in the future`);
            return "";
        }
        return value;
    }

    period(source: Obj, startKey: string, endKey: string, label: string) {
        const start = this.date(source, startKey, `${label} start date`);
        const end = this.date(source, endKey, `${label} end date`);
        if (start && end && end < start) this.errors.push(`${label} end date is before its start date`);
        return { start, end };
    }

    bool(source: Obj, key: string, label: string): boolean {
        const value = source[key];
        if (value === undefined || value === null) return false;
        if (typeof value !== "boolean") {
            this.errors.push(`${label} must be yes or no`);
            return false;
        }
        return value;
    }

    number(source: Obj, key: string, label: string): number | null {
        const value = source[key];
        if (value === undefined || value === null || value === "") return null;
        if (typeof value !== "number" || !Number.isFinite(value)) {
            this.errors.push(`${label} must be a number`);
            return null;
        }
        return value;
    }

    count(source: Obj, key: string, label: string): number | null {
        const value = this.number(source, key, label);
        if (value === null) return null;
        if (!Number.isInteger(value) || value < 0 || value > MAX_COUNT) {
            this.errors.push(`${label} must be a whole number of zero or more`);
            return null;
        }
        return value;
    }

    oneOf<T extends string>(source: Obj, key: string, label: string, allowed: readonly T[]): T | null {
        const value = source[key];
        if (value === undefined || value === null || value === "") return null;
        if (typeof value !== "string" || !allowed.includes(value as T)) {
            this.errors.push(`${label} has an unsupported value`);
            return null;
        }
        return value as T;
    }

    list<T>(source: Obj, key: string, label: string, max: number, read: (item: Obj, itemLabel: string) => T): T[] {
        const value = source[key];
        if (value === undefined || value === null) return [];
        if (!Array.isArray(value)) {
            this.errors.push(`${label} is invalid`);
            return [];
        }
        if (value.length > max) this.errors.push(`${label} can have at most ${max} entries`);
        return value.slice(0, max).map((item, index) => {
            const itemLabel = `${label} #${index + 1}`;
            if (!isPlainObject(item)) {
                this.errors.push(`${itemLabel} is invalid`);
                return read({}, itemLabel);
            }
            return read(item, itemLabel);
        });
    }
}

function readContributions(reader: Reader, team: Obj, roster: RosterMember[]) {
    const supplied = new Map<string, Obj>();
    const raw = team.contributions;
    if (raw !== undefined && raw !== null && !Array.isArray(raw)) reader.errors.push("Team contributions are invalid");

    for (const item of Array.isArray(raw) ? raw : []) {
        const memberId = isPlainObject(item) && typeof item.memberId === "string" ? item.memberId : null;
        if (!memberId || !roster.some((member) => member.memberId === memberId)) {
            reader.errors.push("Team contributions can only include registered team members");
            continue;
        }
        if (supplied.has(memberId)) {
            reader.errors.push("Each team member can only have one contribution entry");
            continue;
        }
        supplied.set(memberId, item as Obj);
    }

    // The server's roster is authoritative: every member gets exactly one entry.
    return roster.map((member) => {
        const item = supplied.get(member.memberId) ?? {};
        const label = `Contribution of ${member.name}`;
        return {
            memberId: member.memberId,
            name: member.name,
            role: reader.text(item, "role", `${label}: role`, SHORT_TEXT),
            active: reader.bool(item, "active", `${label}: active`),
            contribution: reader.text(item, "contribution", `${label}: contribution`),
            resumeUrl: reader.url(item, "resumeUrl", `${label}: resume link`),
        };
    });
}

/**
 * Converts untrusted client input into the canonical report. Unknown keys are
 * dropped. Any structural problem (wrong types, bad links/dates, oversize text)
 * is returned in `errors`; completeness is checked separately on submit.
 */
export function parseFinalReport(raw: unknown, roster: RosterMember[]): { report: FinalReport; errors: string[] } {
    const reader = new Reader();
    let root: Obj = {};
    if (!isPlainObject(raw)) {
        reader.errors.push("Report is invalid");
    } else if (JSON.stringify(raw).length > MAX_REPORT_BYTES) {
        reader.errors.push("Report is too large. Shorten the longest answers or link to a full document.");
    } else {
        root = raw;
    }

    const solution = reader.object(root, "solution", "Solution");
    const journey = reader.object(root, "journey", "90-day journey");
    const implementation = reader.object(root, "implementation", "Ground-level implementation");
    const impact = reader.object(root, "impact", "Impact");
    const reach = reader.object(root, "reach", "People reached");
    const revenue = reader.object(root, "revenue", "Revenue");
    const engagements = reader.object(root, "engagements", "Stakeholder engagement");
    const team = reader.object(root, "team", "Team");
    const declaration = reader.object(root, "declaration", "Declaration");
    const plans = reader.object(root, "plans", "Future plans");
    const security = reader.object(root, "security", "Security and data");
    const usability = reader.object(root, "usability", "Usability and local fit");
    // Drafts saved before the plans step existed kept these answers under `team`.
    const planSource = (key: string) => (key in plans ? plans : team);
    const reachPeriod = reader.period(reach, "periodStart", "periodEnd", "People reached: reporting period");

    const report: FinalReport = {
        solution: {
            oneLiner: reader.text(solution, "oneLiner", "Solution: one-sentence description", ONE_LINER),
            uniqueInsight: reader.text(solution, "uniqueInsight", "Solution: what you understand that others don't"),
            problemSummary: reader.text(solution, "problemSummary", "Solution: how the problem was solved"),
            affectedUsers: reader.text(solution, "affectedUsers", "Solution: who experiences the problem"),
            priorWork: reader.text(solution, "priorWork", "Solution: work that existed before"),
            workingFeatures: reader.text(solution, "workingFeatures", "Solution: working features"),
            incompleteFeatures: reader.text(solution, "incompleteFeatures", "Solution: incomplete features"),
            stage: reader.oneOf(solution, "stage", "Solution: stage", PRODUCT_STAGES),
            demoUrl: reader.url(solution, "demoUrl", "Solution: demo link"),
            repositoryUrl: reader.url(solution, "repositoryUrl", "Solution: repository link"),
            presentationUrl: reader.url(solution, "presentationUrl", "Solution: presentation link"),
        },
        journey: {
            initialUnderstanding: reader.text(journey, "initialUnderstanding", "Journey: initial understanding"),
            initialBuild: reader.text(journey, "initialBuild", "Journey: initial build"),
            initialAssumptions: reader.text(journey, "initialAssumptions", "Journey: initial assumptions"),
            researchMethods: reader.text(journey, "researchMethods", "Journey: research methods"),
            keyFindings: reader.text(journey, "keyFindings", "Journey: key findings"),
            assumptionsChanged: reader.text(journey, "assumptionsChanged", "Journey: assumptions confirmed or disproved"),
            days1To30: reader.text(journey, "days1To30", "Journey: days 1-30"),
            days31To60: reader.text(journey, "days31To60", "Journey: days 31-60"),
            days61To90: reader.text(journey, "days61To90", "Journey: days 61-90"),
            initialVsFinal: reader.text(journey, "initialVsFinal", "Journey: initial versus final"),
            remainingGaps: reader.text(journey, "remainingGaps", "Journey: remaining gaps"),
            fullReportUrl: reader.url(journey, "fullReportUrl", "Journey: full report link"),
        },
        implementation: {
            status: reader.oneOf(implementation, "status", "Implementation: status", DEPLOYMENT_STATUSES),
            summary: reader.text(implementation, "summary", "Implementation: summary"),
            deployments: implementation.status !== "field_pilot" && implementation.status !== "live" ? [] : reader.list(implementation, "deployments", "Deployment", LIST_LIMITS.deployments, (item, label) => {
                const period = reader.period(item, "startDate", "endDate", label);
                return {
                    location: reader.text(item, "location", `${label}: location`, SHORT_TEXT),
                    organisation: reader.text(item, "organisation", `${label}: host organisation`, SHORT_TEXT),
                    startDate: period.start,
                    endDate: period.end,
                    ongoing: reader.bool(item, "ongoing", `${label}: ongoing`),
                    targetUsers: reader.text(item, "targetUsers", `${label}: target users`),
                    useCase: reader.text(item, "useCase", `${label}: use case`),
                    fieldActivities: reader.text(item, "fieldActivities", `${label}: what was done on site`),
                    operatedBy: reader.text(item, "operatedBy", `${label}: operated by`, SHORT_TEXT),
                };
            }),
            whatWorked: reader.text(implementation, "whatWorked", "Implementation: what worked"),
            whatFailed: reader.text(implementation, "whatFailed", "Implementation: what failed"),
            adoptionBarriers: reader.text(implementation, "adoptionBarriers", "Implementation: barriers to adoption"),
        },
        impact: {
            outcomeSummary: reader.text(impact, "outcomeSummary", "Impact: what changed"),
            beneficiaryGroups: reader.text(impact, "beneficiaryGroups", "Impact: who benefited"),
            metrics: reader.list(impact, "metrics", "Outcome metric", LIST_LIMITS.metrics, (item, label) => {
                const period = reader.period(item, "periodStart", "periodEnd", `${label}: measurement period`);
                return {
                    name: reader.text(item, "name", `${label}: name`, SHORT_TEXT),
                    unit: reader.text(item, "unit", `${label}: unit`, 100),
                    baseline: reader.number(item, "baseline", `${label}: baseline`),
                    result: reader.number(item, "result", `${label}: result`),
                    periodStart: period.start,
                    periodEnd: period.end,
                    sampleSize: reader.count(item, "sampleSize", `${label}: sample size`),
                    method: reader.text(item, "method", `${label}: method`),
                    basis: reader.oneOf(item, "basis", `${label}: measured or estimated`, CLAIM_BASES),
                    evidenceUrl: reader.url(item, "evidenceUrl", `${label}: evidence link`),
                };
            }),
        },
        reach: {
            directBeneficiaries: reader.count(reach, "directBeneficiaries", "People reached: direct beneficiaries"),
            indirectReach: reader.count(reach, "indirectReach", "People reached: indirect reach"),
            uniqueUsers: reader.count(reach, "uniqueUsers", "People reached: unique users"),
            activeUsers: reader.count(reach, "activeUsers", "People reached: active users"),
            organisationsServed: reader.count(reach, "organisationsServed", "People reached: organisations served"),
            usageEvents: reader.count(reach, "usageEvents", "People reached: usage events"),
            basis: reader.oneOf(reach, "basis", "People reached: measured or estimated", CLAIM_BASES),
            periodStart: reachPeriod.start,
            periodEnd: reachPeriod.end,
            countingMethod: reader.text(reach, "countingMethod", "People reached: how you counted"),
            activeUserDefinition: reader.text(reach, "activeUserDefinition", "People reached: active user definition", SHORT_TEXT),
        },
        revenue: {
            status: reader.oneOf(revenue, "status", "Revenue: status", REVENUE_STATUSES),
            entries: revenue.status !== "generated" ? [] : reader.list(revenue, "entries", "Revenue entry", LIST_LIMITS.revenue, (item, label) => {
                const period = reader.period(item, "periodStart", "periodEnd", label);
                const amount = reader.text(item, "amount", `${label}: amount`, 20).replace(/,/g, "");
                if (amount && !/^\d{1,13}(\.\d{1,2})?$/.test(amount)) {
                    reader.errors.push(`${label}: amount must be a number with up to 2 decimal places`);
                }
                const currency = reader.text(item, "currency", `${label}: currency`, 3).toUpperCase();
                if (currency && !/^[A-Z]{3}$/.test(currency)) {
                    reader.errors.push(`${label}: currency must be a 3-letter code such as INR`);
                }
                return {
                    amount: /^\d{1,13}(\.\d{1,2})?$/.test(amount) ? amount : "",
                    currency: /^[A-Z]{3}$/.test(currency) ? currency : "",
                    periodStart: period.start,
                    periodEnd: period.end,
                    payingCustomers: reader.count(item, "payingCustomers", `${label}: paying customers`),
                    source: reader.text(item, "source", `${label}: source`, SHORT_TEXT),
                    evidenceUrl: reader.url(item, "evidenceUrl", `${label}: evidence link`),
                };
            }),
            invoicedUnpaid: reader.text(revenue, "invoicedUnpaid", "Revenue: invoiced but unpaid"),
            grantsAndInvestment: reader.text(revenue, "grantsAndInvestment", "Revenue: grants and investment"),
            projections: reader.text(revenue, "projections", "Revenue: projections"),
            costSavings: reader.text(revenue, "costSavings", "Revenue: cost savings"),
        },
        engagements: {
            status: reader.oneOf(engagements, "status", "Stakeholder engagement: status", ENGAGEMENT_STATUSES),
            entries: engagements.status !== "presented" ? [] : reader.list(engagements, "entries", "Stakeholder engagement", LIST_LIMITS.engagements, (item, label) => ({
                organisation: reader.text(item, "organisation", `${label}: organisation`, SHORT_TEXT),
                department: reader.text(item, "department", `${label}: department`, SHORT_TEXT),
                stakeholderRole: reader.text(item, "stakeholderRole", `${label}: stakeholder role`, SHORT_TEXT),
                stakeholderName: reader.text(item, "stakeholderName", `${label}: stakeholder name`, SHORT_TEXT),
                date: reader.date(item, "date", `${label}: date`),
                format: reader.oneOf(item, "format", `${label}: format`, ENGAGEMENT_FORMATS),
                presented: reader.text(item, "presented", `${label}: what you presented`),
                feedback: reader.text(item, "feedback", `${label}: feedback`),
                changesMade: reader.text(item, "changesMade", `${label}: changes made`),
                outcome: reader.oneOf(item, "outcome", `${label}: outcome`, ENGAGEMENT_OUTCOMES),
                nextAction: reader.text(item, "nextAction", `${label}: next action`),
                evidenceUrl: reader.url(item, "evidenceUrl", `${label}: evidence link`),
            })),
        },
        security: {
            dataCollected: reader.text(security, "dataCollected", "Security: data collected"),
            dataStorage: reader.text(security, "dataStorage", "Security: data storage and access"),
            securityMeasures: reader.text(security, "securityMeasures", "Security: security measures"),
            thirdPartyServices: reader.text(security, "thirdPartyServices", "Security: third-party APIs and services"),
            thirdPartyFailure: reader.text(security, "thirdPartyFailure", "Security: third-party failure handling"),
            aiUsage: reader.text(security, "aiUsage", "Security: AI models, accuracy and failure handling"),
            consentAndCompliance: reader.text(security, "consentAndCompliance", "Security: consent and compliance"),
        },
        usability: {
            lowLiteracyUse: reader.text(usability, "lowLiteracyUse", "Usability: use by people who cannot read"),
            languages: reader.text(usability, "languages", "Usability: languages", SHORT_TEXT),
            lowConnectivity: reader.text(usability, "lowConnectivity", "Usability: poor or no internet"),
            localDeployment: reader.text(usability, "localDeployment", "Usability: running locally"),
            devices: reader.text(usability, "devices", "Usability: supported devices"),
            accessibility: reader.text(usability, "accessibility", "Usability: accessibility"),
        },
        team: {
            contributions: readContributions(reader, team, roster),
            teamFit: reader.text(team, "teamFit", "Team: why your team is right for this problem"),
            lessonsLearned: reader.text(team, "lessonsLearned", "Team: lessons learned"),
        },
        plans: {
            fundingPlan: reader.text(planSource("fundingPlan"), "fundingPlan", "Future plans: what you would do with funding or a pilot"),
            risks: reader.text(planSource("risks"), "risks", "Future plans: risks"),
            next30Days: reader.text(planSource("next30Days"), "next30Days", "Future plans: next 30 days"),
            next90Days: reader.text(planSource("next90Days"), "next90Days", "Future plans: next 90 days"),
            supportNeeded: reader.text(planSource("supportNeeded"), "supportNeeded", "Future plans: support needed"),
            maintenanceOwner: reader.text(planSource("maintenanceOwner"), "maintenanceOwner", "Future plans: maintenance owner", SHORT_TEXT),
        },
        declaration: {
            accurate: reader.bool(declaration, "accurate", "Declaration: accuracy"),
            evidencePermission: reader.bool(declaration, "evidencePermission", "Declaration: evidence permission"),
        },
    };

    return { report, errors: [...new Set(reader.errors)] };
}

function requireText(missing: string[], value: string, label: string) {
    if (!value) missing.push(label);
}

/** Lists everything still required before a parsed report can be finally submitted. */
export function findIncompleteFields(report: FinalReport): string[] {
    const missing: string[] = [];
    const { solution, journey, implementation, impact, reach, revenue, engagements, security, usability, team, plans, declaration } = report;

    requireText(missing, solution.oneLiner, "Solution: one-sentence description");
    requireText(missing, solution.uniqueInsight, "Solution: what you understand that others don't");
    requireText(missing, solution.problemSummary, "Solution: how the problem was solved");
    requireText(missing, solution.affectedUsers, "Solution: who experiences the problem");
    requireText(missing, solution.priorWork, "Solution: work that existed before (write \"None\" if nothing)");
    requireText(missing, solution.workingFeatures, "Solution: working features");
    requireText(missing, solution.incompleteFeatures, "Solution: incomplete features (write \"None\" if nothing)");
    if (!solution.stage) missing.push("Solution: stage");

    requireText(missing, journey.initialUnderstanding, "Journey: initial understanding of the problem");
    requireText(missing, journey.initialBuild, "Journey: what you initially built");
    requireText(missing, journey.researchMethods, "Journey: how you researched the problem");
    requireText(missing, journey.keyFindings, "Journey: key findings about the problem");
    requireText(missing, journey.assumptionsChanged, "Journey: assumptions confirmed or disproved");
    requireText(missing, journey.days1To30, "Journey: days 1-30");
    requireText(missing, journey.days31To60, "Journey: days 31-60");
    requireText(missing, journey.days61To90, "Journey: days 61-90");
    requireText(missing, journey.initialVsFinal, "Journey: initial versus final product");
    requireText(missing, journey.remainingGaps, "Journey: remaining gaps");

    if (!implementation.status) missing.push("Implementation: status");
    requireText(missing, implementation.summary, "Implementation: summary of ground-level work");
    const isDeployed = implementation.status === "field_pilot" || implementation.status === "live";
    if (isDeployed) {
        if (implementation.deployments.length === 0) missing.push("Implementation: add at least one pilot or deployment");
        requireText(missing, implementation.whatWorked, "Implementation: what worked");
        requireText(missing, implementation.whatFailed, "Implementation: what failed or did not work");
    }
    implementation.deployments.forEach((deployment, index) => {
        const label = `Deployment #${index + 1}`;
        requireText(missing, deployment.location, `${label}: location`);
        requireText(missing, deployment.organisation, `${label}: host organisation`);
        requireText(missing, deployment.startDate, `${label}: start date`);
        if (!deployment.ongoing && !deployment.endDate) missing.push(`${label}: end date or mark as ongoing`);
        requireText(missing, deployment.useCase, `${label}: use case`);
        requireText(missing, deployment.fieldActivities, `${label}: what was done on site`);
    });

    requireText(missing, impact.outcomeSummary, "Impact: what changed (write what has not changed yet if nothing)");
    impact.metrics.forEach((metric, index) => {
        const label = `Outcome metric #${index + 1}`;
        requireText(missing, metric.name, `${label}: name`);
        requireText(missing, metric.unit, `${label}: unit`);
        if (metric.result === null) missing.push(`${label}: result`);
        requireText(missing, metric.periodStart, `${label}: measurement start date`);
        requireText(missing, metric.periodEnd, `${label}: measurement end date`);
        requireText(missing, metric.method, `${label}: how it was measured or estimated`);
        if (!metric.basis) missing.push(`${label}: measured or estimated`);
        if (metric.basis === "measured" && !metric.evidenceUrl) missing.push(`${label}: evidence link for a measured result`);
    });

    const reachCounts = [
        reach.directBeneficiaries,
        reach.indirectReach,
        reach.uniqueUsers,
        reach.activeUsers,
        reach.organisationsServed,
        reach.usageEvents,
    ];
    if (reachCounts.some((value) => value !== null)) {
        if (!reach.basis) missing.push("People reached: measured or estimated");
        requireText(missing, reach.periodStart, "People reached: reporting period start");
        requireText(missing, reach.periodEnd, "People reached: reporting period end");
        requireText(missing, reach.countingMethod, "People reached: how you counted");
    }
    if (reach.activeUsers !== null) requireText(missing, reach.activeUserDefinition, "People reached: active user definition");

    if (!revenue.status) missing.push("Revenue: status");
    if (revenue.status === "generated" && revenue.entries.length === 0) missing.push("Revenue: add the revenue received");
    revenue.entries.forEach((entry, index) => {
        const label = `Revenue entry #${index + 1}`;
        if (!entry.amount || !/[1-9]/.test(entry.amount)) missing.push(`${label}: amount received`);
        requireText(missing, entry.currency, `${label}: currency`);
        requireText(missing, entry.periodStart, `${label}: period start`);
        requireText(missing, entry.periodEnd, `${label}: period end`);
        requireText(missing, entry.source, `${label}: source`);
        requireText(missing, entry.evidenceUrl, `${label}: evidence link`);
    });

    if (!engagements.status) missing.push("Stakeholder engagement: whether you presented the solution");
    if (engagements.status === "presented" && engagements.entries.length === 0) {
        missing.push("Stakeholder engagement: add who you presented to");
    }
    engagements.entries.forEach((entry, index) => {
        const label = `Stakeholder engagement #${index + 1}`;
        requireText(missing, entry.organisation, `${label}: organisation`);
        requireText(missing, entry.date, `${label}: date`);
        if (!entry.format) missing.push(`${label}: format`);
        requireText(missing, entry.presented, `${label}: what you presented`);
        requireText(missing, entry.feedback, `${label}: feedback received`);
        if (!entry.outcome) missing.push(`${label}: outcome`);
        if ((entry.outcome === "pilot_agreed" || entry.outcome === "deployed") && !entry.evidenceUrl) {
            missing.push(`${label}: evidence link for the agreement`);
        }
    });

    requireText(missing, security.dataCollected, "Security: data collected (write \"None\" if nothing)");
    requireText(missing, security.dataStorage, "Security: data storage and access");
    requireText(missing, security.securityMeasures, "Security: security measures");
    requireText(missing, security.thirdPartyServices, "Security: third-party APIs and services (write \"None\" if none)");
    requireText(missing, security.aiUsage, "Security: AI models, accuracy and failure handling (write \"None\" if you use no AI)");

    requireText(missing, usability.lowLiteracyUse, "Usability: use by people who cannot read");
    requireText(missing, usability.languages, "Usability: languages");
    requireText(missing, usability.lowConnectivity, "Usability: poor or no internet");
    requireText(missing, usability.localDeployment, "Usability: running locally");

    if (!team.contributions.some((member) => member.active)) missing.push("Team: mark at least one active contributor");
    team.contributions.forEach((member) => {
        if (!member.active) return;
        requireText(missing, member.role, `Contribution of ${member.name}: role`);
        requireText(missing, member.contribution, `Contribution of ${member.name}: what they did`);
    });
    requireText(missing, team.teamFit, "Team: why your team is right for this problem");
    requireText(missing, team.lessonsLearned, "Team: lessons learned");
    requireText(missing, plans.fundingPlan, "Future plans: what you would do with funding or a pilot");
    requireText(missing, plans.next30Days, "Future plans: next 30 days");

    if (!declaration.accurate) missing.push("Declaration: confirm the report is accurate");
    if (!declaration.evidencePermission) missing.push("Declaration: confirm you may share the linked evidence");

    return missing;
}

function toMinorUnits(amount: string): bigint {
    const [whole, fraction = ""] = amount.split(".");
    return BigInt(whole) * 100n + BigInt(fraction.padEnd(2, "0"));
}

function fromMinorUnits(value: bigint): string {
    const whole = value / 100n;
    const fraction = (value % 100n).toString().padStart(2, "0");
    return `${whole}.${fraction}`;
}

function countBy<T extends string>(values: T[]) {
    const counts = new Map<string, number>();
    values.forEach((value) => counts.set(value, (counts.get(value) ?? 0) + 1));
    return [...counts.entries()].map(([key, count]) => ({ key, count })).sort((a, b) => b.count - a.count);
}

function sumReach(reports: FinalReport[], key: "directBeneficiaries" | "uniqueUsers" | "activeUsers" | "organisationsServed") {
    const values = reports.map((report) => report.reach[key]).filter((value): value is number => value !== null);
    return { total: values.reduce((sum, value) => sum + value, 0), projects: values.length };
}

/**
 * Aggregates the latest submitted report of each team. Team-reported reach is
 * summed per project and may overlap; revenue is totalled per currency only.
 */
export function summarizeFinalReports(reports: FinalReport[]) {
    const revenueByCurrency = new Map<string, { amount: bigint; projects: Set<number> }>();
    reports.forEach((report, index) => {
        if (report.revenue.status !== "generated") return;
        report.revenue.entries.forEach((entry) => {
            if (!entry.amount || !entry.currency) return;
            const current = revenueByCurrency.get(entry.currency) ?? { amount: 0n, projects: new Set<number>() };
            current.amount += toMinorUnits(entry.amount);
            current.projects.add(index);
            revenueByCurrency.set(entry.currency, current);
        });
    });

    const engagements = reports.flatMap((report) => report.engagements.status === "presented" ? report.engagements.entries : []);
    const organisations = new Set(
        engagements.map((entry) => entry.organisation.toLowerCase().replace(/\s+/g, " ").trim()).filter(Boolean)
    );
    const metrics = reports.flatMap((report) => report.impact.metrics);
    const fieldDeployed = reports.filter((report) =>
        report.implementation.status === "field_pilot" || report.implementation.status === "live");

    return {
        activeContributors: reports.reduce(
            (sum, report) => sum + report.team.contributions.filter((member) => member.active).length,
            0
        ),
        byStage: countBy(reports.map((report) => report.solution.stage ?? "unspecified")),
        byDeploymentStatus: countBy(reports.map((report) => report.implementation.status ?? "unspecified")),
        projectsDeployedInField: fieldDeployed.length,
        deploymentSites: fieldDeployed.reduce((sum, report) => sum + report.implementation.deployments.length, 0),
        revenueGeneratingProjects: reports.filter((report) => report.revenue.status === "generated").length,
        revenueByCurrency: [...revenueByCurrency.entries()]
            .map(([currency, value]) => ({
                currency,
                amount: fromMinorUnits(value.amount),
                projects: value.projects.size,
            }))
            .sort((a, b) => a.currency.localeCompare(b.currency)),
        directBeneficiaries: sumReach(reports, "directBeneficiaries"),
        uniqueUsers: sumReach(reports, "uniqueUsers"),
        activeUsers: sumReach(reports, "activeUsers"),
        organisationsServed: sumReach(reports, "organisationsServed"),
        stakeholderEngagements: engagements.length,
        distinctOrganisationsEngaged: organisations.size,
        adoptionCommitments: engagements.filter((entry) =>
            entry.outcome === "pilot_agreed" || entry.outcome === "deployed").length,
        measuredOutcomes: metrics.filter((metric) => metric.basis === "measured").length,
        estimatedOutcomes: metrics.filter((metric) => metric.basis === "estimated").length,
    };
}
