import GraphQLJSON from "graphql-type-json";
import type { GraphQLContext } from "../context";
import { requireAdmin, toGraphQLError } from "../context";
import type {
    FinalReport,
    FinalReviewInput,
    FinalSubmissionListFilters,
    FinalSubmissionListRow,
    FinalSubmissionRow,
    RosterMember,
} from "../../models/final_submission.model";
import { finalSubmissionRepository, readReport } from "../../repositories/final_submission.repository";
import { solutionRepository } from "../../repositories/solution.repository";
import { ERRORS, RequestError, invalidFinalReportError } from "../../utils/error";
import { findIncompleteFields, parseFinalReport, summarizeFinalReports } from "../../utils/final_report";
import { decodeTeamDashboardToken } from "../../utils/jwt";

function unwrap<T>(result: { isErr(): boolean; error?: RequestError; value?: T }): T {
    if (result.isErr()) throw toGraphQLError(result.error as RequestError);
    return result.value as T;
}

/** Resolves the team behind a team-dashboard token and its authoritative roster. */
async function loadTeam(accessToken: string) {
    let credentials;
    try {
        credentials = decodeTeamDashboardToken(accessToken);
    } catch (error) {
        if (error instanceof RequestError) throw toGraphQLError(error);
        throw error;
    }
    const { solution, members } = unwrap(
        await solutionRepository.findTeamDashboard(credentials.email, credentials.phone)
    );
    if (solution.status === "rejected") throw toGraphQLError(ERRORS.FINAL_SUBMISSION_NOT_ELIGIBLE);

    const roster: RosterMember[] = [
        { memberId: "lead", name: solution.full_name },
        ...members.map((member) => ({ memberId: String(member.id), name: member.full_name })),
    ];
    return { solution, roster };
}

function mapTeamFinal(row: FinalSubmissionRow, roster: RosterMember[]) {
    const stored = readReport(row.report);
    return {
        id: row.id,
        status: row.status,
        version: row.version,
        // A submitted report is shown exactly as filed; an editable one picks up
        // any teammates added since it was last saved.
        report: row.status === "submitted" ? stored : parseFinalReport(stored, roster).report,
        submittedAt: row.last_submitted_at,
        reviewStatus: row.review_status,
        clarificationMessage: row.review_status === "needs_clarification" ? row.clarification_message : null,
        updatedAt: row.updated_at,
    };
}

function mapListItem(row: FinalSubmissionListRow) {
    return {
        solutionId: row.solution_id,
        teamLeadName: row.team_lead_name,
        email: row.email,
        phone: row.phone,
        problemCode: row.problem_code,
        solutionTitle: row.solution_title,
        solutionStatus: row.solution_status,
        teamSize: Number(row.team_size),
        finalSubmissionId: row.final_submission_id,
        submissionStatus: row.final_status ?? "not_started",
        stage: row.stage,
        deploymentStatus: row.deployment_status,
        revenueStatus: row.revenue_status,
        reviewStatus: row.review_status,
        evidenceStatus: row.evidence_status,
        submittedAt: row.last_submitted_at,
        updatedAt: row.updated_at,
    };
}

async function saveReport(args: { accessToken: string; report: unknown; expectedVersion?: number | null }, isFinal: boolean) {
    const { solution, roster } = await loadTeam(args.accessToken);
    const { report, errors } = parseFinalReport(args.report, roster);
    if (errors.length > 0) throw toGraphQLError(invalidFinalReportError("Please fix the following:", errors));

    if (isFinal) {
        const missing = findIncompleteFields(report);
        if (missing.length > 0) {
            throw toGraphQLError(invalidFinalReportError("Please complete the following before submitting:", missing));
        }
    }

    const expectedVersion = args.expectedVersion ?? null;
    const saved = unwrap<FinalSubmissionRow>(isFinal
        ? await finalSubmissionRepository.submit(solution.id, report, expectedVersion)
        : await finalSubmissionRepository.saveDraft(solution.id, report, expectedVersion));
    return mapTeamFinal(saved, roster);
}

export const finalSubmissionResolvers = {
    JSON: GraphQLJSON,

    Query: {
        teamFinalSubmission: async (_: unknown, args: { accessToken: string }) => {
            const { solution, roster } = await loadTeam(args.accessToken);
            const row = unwrap<FinalSubmissionRow | null>(await finalSubmissionRepository.getBySolutionId(solution.id));
            return row ? mapTeamFinal(row, roster) : null;
        },

        adminFinalSubmissions: async (_: unknown, args: FinalSubmissionListFilters, context: GraphQLContext) => {
            requireAdmin(context);
            const result = unwrap<{ data: FinalSubmissionListRow[]; pagination: unknown }>(
                await finalSubmissionRepository.listAdmin(args)
            );
            return { data: result.data.map(mapListItem), pagination: result.pagination };
        },

        adminFinalSubmission: async (_: unknown, args: { solutionId: string }, context: GraphQLContext) => {
            requireAdmin(context);
            const solutionResult = await solutionRepository.getById(args.solutionId);
            if (solutionResult.isErr()) {
                if (solutionResult.error === ERRORS.SOLUTION_NOT_FOUND) return null;
                throw toGraphQLError(solutionResult.error);
            }
            const solution = solutionResult.value;
            const members = unwrap<Array<Record<string, unknown>>>(await solutionRepository.listTeamMembers(solution.id));
            const final = unwrap<FinalSubmissionRow | null>(await finalSubmissionRepository.getBySolutionId(solution.id));

            return {
                solutionId: solution.id,
                problemCode: solution.problem_code,
                solutionTitle: solution.solution_title,
                solutionStatus: solution.status,
                team: [
                    { id: "lead", fullName: solution.full_name, email: solution.email, phone: solution.phone, isLead: true },
                    ...members.map((member) => ({
                        id: String(member.id),
                        fullName: member.full_name,
                        email: member.email,
                        phone: member.phone,
                        isLead: false,
                    })),
                ],
                finalSubmissionId: final?.id ?? null,
                submissionStatus: final?.status ?? "not_started",
                report: final?.status === "submitted" ? readReport(final.report) : null,
                submittedAt: final?.last_submitted_at ?? null,
                draftUpdatedAt: final?.updated_at ?? null,
                reviewStatus: final?.review_status ?? null,
                evidenceStatus: final?.evidence_status ?? null,
                adminNote: final?.admin_note ?? null,
                clarificationMessage: final?.clarification_message ?? null,
                reviewedAt: final?.reviewed_at ?? null,
                reviewedByAdminId: final?.reviewed_by_admin_id ?? null,
            };
        },

        adminFinalSubmissionSummary: async (_: unknown, __: unknown, context: GraphQLContext) => {
            requireAdmin(context);
            const { counts, reports } = unwrap<{ counts: Record<string, number>; reports: FinalReport[] }>(
                await finalSubmissionRepository.getSummaryData()
            );
            return { ...counts, ...summarizeFinalReports(reports) };
        },
    },

    Mutation: {
        saveTeamFinalSubmissionDraft: (
            _: unknown,
            args: { accessToken: string; report: unknown; expectedVersion?: number | null }
        ) => saveReport(args, false),

        submitTeamFinalSubmission: (
            _: unknown,
            args: { accessToken: string; report: unknown; expectedVersion?: number | null }
        ) => saveReport(args, true),

        reviewFinalSubmission: async (
            _: unknown,
            args: { solutionId: string; input: FinalReviewInput },
            context: GraphQLContext
        ) => {
            const admin = requireAdmin(context);
            return unwrap<true>(await finalSubmissionRepository.review(args.solutionId, args.input, admin.id));
        },
    },
};
