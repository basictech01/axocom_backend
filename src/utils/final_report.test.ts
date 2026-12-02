import { describe, expect, it } from "@jest/globals";
import { findIncompleteFields, parseFinalReport, summarizeFinalReports } from "./final_report";
import type { FinalReport } from "../models/final_submission.model";

const roster = [
    { memberId: "lead", name: "Asha Rawat" },
    { memberId: "7", name: "Vikram Negi" },
];

function completeReport(): Record<string, unknown> {
    return {
        solution: {
            oneLiner: "SMS landslide alerts for hill villages",
            uniqueInsight: "Villagers trust the pradhan's voice more than any app.",
            problemSummary: "Landslide alerts reach villages too late.",
            affectedUsers: "Residents of high-risk villages in Chamoli",
            priorWork: "None",
            workingFeatures: "Rainfall threshold alerts",
            incompleteFeatures: "Hindi voice alerts",
            stage: "field_pilot",
            demoUrl: "https://example.com/demo",
        },
        journey: {
            initialUnderstanding: "We thought connectivity was the main gap.",
            initialBuild: "A mobile app for residents.",
            researchMethods: "Field visits and interviews with the DMMC.",
            keyFindings: "Most residents use feature phones.",
            assumptionsChanged: "App-first approach disproved.",
            days1To30: "Research and the first app prototype.",
            days31To60: "Pivoted to SMS after field visits.",
            days61To90: "Pilot in two villages.",
            initialVsFinal: "App to SMS; reach increased.",
            remainingGaps: "Battery life of gateways.",
        },
        implementation: {
            status: "field_pilot",
            summary: "Two gateways installed with the gram panchayat.",
            deployments: [{
                location: "Joshimath",
                organisation: "Gram Panchayat",
                startDate: "2026-10-01",
                ongoing: true,
                useCase: "Rainfall alerts",
                fieldActivities: "Installed gateway and trained volunteers",
            }],
            whatWorked: "Alerts delivered within a minute.",
            whatFailed: "Solar charging in monsoon.",
        },
        impact: {
            outcomeSummary: "Alert delay fell from hours to minutes.",
            metrics: [{
                name: "Alert delay",
                unit: "minutes",
                baseline: 180,
                result: 2,
                periodStart: "2026-10-01",
                periodEnd: "2026-10-31",
                method: "Gateway logs",
                basis: "measured",
                evidenceUrl: "https://example.com/logs",
            }],
        },
        reach: {
            directBeneficiaries: 1200,
            basis: "measured",
            periodStart: "2026-10-01",
            periodEnd: "2026-10-31",
            countingMethod: "Registered SMS recipients",
        },
        revenue: {
            status: "generated",
            entries: [{
                amount: "1,500.50",
                currency: "inr",
                periodStart: "2026-10-01",
                periodEnd: "2026-10-31",
                source: "Service contract",
                evidenceUrl: "https://example.com/invoice",
            }],
        },
        engagements: {
            status: "presented",
            entries: [{
                organisation: "DMMC",
                date: "2026-09-15",
                format: "demo",
                presented: "Pilot results",
                feedback: "Wants district rollout",
                outcome: "pilot_agreed",
                evidenceUrl: "https://example.com/letter",
            }],
        },
        security: {
            dataCollected: "Phone numbers of registered residents",
            dataStorage: "AWS Mumbai; only two admins have access",
            securityMeasures: "TLS, encrypted database, role-based access",
            thirdPartyServices: "Twilio receives phone numbers and alert text",
            aiUsage: "None",
        },
        usability: {
            lowLiteracyUse: "Voice calls in Garhwali alongside SMS",
            languages: "Hindi, Garhwali",
            lowConnectivity: "Works over SMS with no internet",
            localDeployment: "Runs on a Raspberry Pi at the panchayat office",
        },
        team: {
            contributions: [
                { memberId: "lead", role: "Lead", active: true, contribution: "Field research", resumeUrl: "https://example.com/asha.pdf" },
                { memberId: "7", role: "Engineer", active: true, contribution: "Gateway firmware" },
            ],
            teamFit: "Two of us grew up in Chamoli and have worked with the DMMC.",
            lessonsLearned: "Validate assumptions in the field early.",
        },
        plans: {
            fundingPlan: "₹10 lakh to cover 20 villages and secure a district contract.",
            next30Days: "Add three villages.",
        },
        declaration: { accurate: true, evidencePermission: true },
    };
}

describe("parseFinalReport", () => {
    it("accepts a complete report and normalises money and roster names", () => {
        const { report, errors } = parseFinalReport(completeReport(), roster);

        expect(errors).toEqual([]);
        expect(findIncompleteFields(report)).toEqual([]);
        expect(report.revenue.entries[0]).toMatchObject({ amount: "1500.50", currency: "INR" });
        expect(report.team.contributions.map((member) => member.name)).toEqual(["Asha Rawat", "Vikram Negi"]);
    });

    it("rejects insecure links, future dates, inverted periods and contributors outside the team", () => {
        const raw = completeReport();
        (raw.solution as Record<string, unknown>).demoUrl = "http://example.com";
        (raw.solution as Record<string, unknown>).oneLiner = "x".repeat(51);
        (raw.engagements as { entries: Array<Record<string, unknown>> }).entries[0].date = "2999-01-01";
        Object.assign(raw.reach as object, { periodStart: "2026-10-31", periodEnd: "2026-10-01" });
        (raw.team as { contributions: unknown[] }).contributions.push({ memberId: "99", active: true });
        (raw.team as { contributions: Array<Record<string, unknown>> }).contributions[1].resumeUrl = "not a link";

        const { errors } = parseFinalReport(raw, roster);

        expect(errors).toEqual(expect.arrayContaining([
            "Solution: demo link must be a valid https:// link",
            "Solution: one-sentence description must be at most 50 characters",
            "Contribution of Vikram Negi: resume link must be a valid https:// link",
            "Stakeholder engagement #1: date cannot be in the future",
            "People reached: reporting period end date is before its start date",
            "Team contributions can only include registered team members",
        ]));
    });

    it("keeps unknown counts as null rather than zero and adds missing roster members", () => {
        const { report, errors } = parseFinalReport({ reach: { uniqueUsers: 0 } }, roster);

        expect(errors).toEqual([]);
        expect(report.reach.uniqueUsers).toBe(0);
        expect(report.reach.directBeneficiaries).toBeNull();
        expect(report.team.contributions).toHaveLength(2);
        expect(report.team.contributions[1]).toMatchObject({ memberId: "7", active: false });
    });

    it("reads future plans saved under team by drafts from before the plans step", () => {
        const { report, errors } = parseFinalReport({ team: { next30Days: "Add three villages.", supportNeeded: "Mentoring" } }, roster);

        expect(errors).toEqual([]);
        expect(report.plans).toMatchObject({ next30Days: "Add three villages.", supportNeeded: "Mentoring" });
        expect(report.team).not.toHaveProperty("next30Days");
    });
});

describe("findIncompleteFields", () => {
    it("discards stale hidden rows before parsing or checking completeness", () => {
        const { report, errors } = parseFinalReport({
            ...completeReport(),
            implementation: { status: "internal_testing", summary: "Testing locally.", deployments: [{ startDate: "invalid" }] },
            revenue: { status: "not_applicable", entries: [{ amount: "invalid" }] },
            engagements: { status: "none", entries: [{ date: "invalid" }] },
        }, roster);

        expect(errors).toEqual([]);
        expect(report.implementation.deployments).toEqual([]);
        expect(report.revenue.entries).toEqual([]);
        expect(report.engagements.entries).toEqual([]);
        expect(findIncompleteFields(report)).toEqual([]);
    });

    it("lets a team honestly report no deployment, revenue or stakeholder engagement", () => {
        const raw = completeReport();
        raw.implementation = { status: "not_deployed", summary: "Permissions are still pending." };
        raw.impact = { outcomeSummary: "No change yet; not deployed." };
        raw.reach = {};
        raw.revenue = { status: "none" };
        raw.engagements = { status: "none" };

        expect(findIncompleteFields(parseFinalReport(raw, roster).report)).toEqual([]);
    });

    it("requires evidence and details for deployment, measured impact, revenue and agreements", () => {
        const raw = completeReport();
        (raw.implementation as Record<string, unknown>).deployments = [];
        (raw.impact as { metrics: Array<Record<string, unknown>> }).metrics[0].evidenceUrl = "";
        (raw.revenue as { entries: Array<Record<string, unknown>> }).entries[0].evidenceUrl = "";
        (raw.engagements as { entries: Array<Record<string, unknown>> }).entries[0].evidenceUrl = "";
        (raw.declaration as Record<string, unknown>).accurate = false;

        expect(findIncompleteFields(parseFinalReport(raw, roster).report)).toEqual(expect.arrayContaining([
            "Implementation: add at least one pilot or deployment",
            "Outcome metric #1: evidence link for a measured result",
            "Revenue entry #1: evidence link",
            "Stakeholder engagement #1: evidence link for the agreement",
            "Declaration: confirm the report is accurate",
        ]));
    });
});

describe("summarizeFinalReports", () => {
    it("totals revenue exactly per currency and separates reach, engagements and outcomes", () => {
        const first = parseFinalReport(completeReport(), roster).report;
        const secondRaw = completeReport();
        (secondRaw.revenue as { entries: Array<Record<string, unknown>> }).entries.push({
            ...(secondRaw.revenue as { entries: Array<Record<string, unknown>> }).entries[0],
            amount: "0.70",
            currency: "USD",
        });
        (secondRaw.engagements as { entries: Array<Record<string, unknown>> }).entries[0].organisation = "  dmmc ";
        const second = parseFinalReport(secondRaw, roster).report;
        const staleRows: FinalReport = {
            ...first,
            implementation: { ...first.implementation, status: "not_deployed" },
            revenue: { ...first.revenue, status: "none" },
            engagements: { ...first.engagements, status: "none" },
        };

        const summary = summarizeFinalReports([first, second, staleRows]);

        expect(summary.revenueByCurrency).toEqual([
            { currency: "INR", amount: "3001.00", projects: 2 },
            { currency: "USD", amount: "0.70", projects: 1 },
        ]);
        expect(summary.revenueGeneratingProjects).toBe(2);
        expect(summary.directBeneficiaries).toEqual({ total: 3600, projects: 3 });
        expect(summary.uniqueUsers).toEqual({ total: 0, projects: 0 });
        expect(summary.distinctOrganisationsEngaged).toBe(1);
        expect(summary.stakeholderEngagements).toBe(2);
        expect(summary.adoptionCommitments).toBe(2);
        expect(summary.activeContributors).toBe(6);
        expect(summary.deploymentSites).toBe(2);
    });
});
