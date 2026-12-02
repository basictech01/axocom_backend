import { randomBytes } from "node:crypto";
import { err, ok, type Result } from "neverthrow";
import type { ResultSetHeader, RowDataPacket } from "mysql2";
import { db } from "../dataconfig/db";
import {
    DEPLOYMENT_STATUSES,
    FINAL_EVIDENCE_STATUSES,
    FINAL_REVIEW_STATUSES,
    FINAL_SUBMISSION_STATUSES,
    FINAL_SUBMISSIONS_TABLE,
    PRODUCT_STAGES,
    REVENUE_STATUSES,
    type FinalReport,
    type FinalReviewInput,
    type FinalSubmissionListFilters,
    type FinalSubmissionListRow,
    type FinalSubmissionRow,
} from "../models/final_submission.model";
import { SOLUTION_SUBMISSIONS_TABLE, SOLUTION_TEAM_MEMBERS_TABLE } from "../models/solution.model";
import { ERRORS, RequestError, isDuplicateKeyError } from "../utils/error";
import createLogger from "../utils/logger";
import { buildPagination, clampPage, type Paginated } from "../utils/pagination";

const logger = createLogger("@final_submission.repository");

/** Rejected solutions are the only registrations not expected to file a final report. */
const ELIGIBLE_SOLUTION = "solution.status <> 'rejected'";
const MAX_ADMIN_TEXT = 5000;

export function readReport(value: FinalReport | string): FinalReport {
    return typeof value === "string" ? (JSON.parse(value) as FinalReport) : value;
}

type CountRow = RowDataPacket & Record<string, number | string | null>;

class FinalSubmissionRepository {
    async getBySolutionId(solutionId: string): Promise<Result<FinalSubmissionRow | null, RequestError>> {
        try {
            const [rows] = await db.execute<FinalSubmissionRow[]>(
                `SELECT * FROM ${FINAL_SUBMISSIONS_TABLE} WHERE solution_id = ? LIMIT 1`,
                [solutionId]
            );
            return ok(rows[0] ?? null);
        } catch (error) {
            logger.error("Error loading final submission:", error);
            return err(ERRORS.DATABASE_ERROR);
        }
    }

    saveDraft(solutionId: string, report: FinalReport, expectedVersion: number | null) {
        return this.write(solutionId, report, expectedVersion, false);
    }

    /** Callers must have checked completeness with findIncompleteFields first. */
    submit(solutionId: string, report: FinalReport, expectedVersion: number | null) {
        return this.write(solutionId, report, expectedVersion, true);
    }

    private async write(
        solutionId: string,
        report: FinalReport,
        expectedVersion: number | null,
        isFinal: boolean
    ): Promise<Result<FinalSubmissionRow, RequestError>> {
        const reportJson = JSON.stringify(report);
        const summaryColumns = [report.solution.stage, report.implementation.status, report.revenue.status];
        let connection: Awaited<ReturnType<typeof db.getConnection>> | null = null;
        try {
            connection = await db.getConnection();
            await connection.beginTransaction();
            const [rows] = await connection.execute<FinalSubmissionRow[]>(
                `SELECT * FROM ${FINAL_SUBMISSIONS_TABLE} WHERE solution_id = ? LIMIT 1 FOR UPDATE`,
                [solutionId]
            );
            const existing = rows[0];
            let id: string;

            if (existing) {
                if (existing.status !== "draft") {
                    await connection.rollback();
                    return err(ERRORS.FINAL_SUBMISSION_LOCKED);
                }
                if (expectedVersion !== existing.version) {
                    await connection.rollback();
                    return err(ERRORS.FINAL_SUBMISSION_VERSION_CONFLICT);
                }
                id = existing.id;
                if (isFinal) {
                    await connection.execute(
                        `UPDATE ${FINAL_SUBMISSIONS_TABLE}
                         SET report = ?, status = 'submitted', version = version + 1,
                             stage = ?, deployment_status = ?, revenue_status = ?,
                             last_submitted_at = NOW(), review_status = 'unreviewed',
                             evidence_status = 'unreviewed'
                         WHERE id = ?`,
                        [reportJson, ...summaryColumns, id]
                    );
                } else {
                    await connection.execute(
                        `UPDATE ${FINAL_SUBMISSIONS_TABLE} SET report = ?, version = version + 1 WHERE id = ?`,
                        [reportJson, id]
                    );
                }
            } else {
                id = `fin_${randomBytes(9).toString("base64url")}`;
                await connection.execute(
                    `INSERT INTO ${FINAL_SUBMISSIONS_TABLE}
                     (id, solution_id, status, version, report,
                      stage, deployment_status, revenue_status, last_submitted_at)
                     VALUES (?, ?, ?, 1, ?, ?, ?, ?, ${isFinal ? "NOW()" : "NULL"})`,
                    [
                        id,
                        solutionId,
                        isFinal ? "submitted" : "draft",
                        reportJson,
                        ...(isFinal ? summaryColumns : [null, null, null]),
                    ]
                );
            }

            const [saved] = await connection.execute<FinalSubmissionRow[]>(
                `SELECT * FROM ${FINAL_SUBMISSIONS_TABLE} WHERE id = ?`,
                [id]
            );
            await connection.commit();
            return ok(saved[0]);
        } catch (error) {
            if (connection) await connection.rollback();
            // Two first saves racing for the same team: the loser must reload.
            if (isDuplicateKeyError(error)) return err(ERRORS.FINAL_SUBMISSION_VERSION_CONFLICT);
            logger.error("Error saving final submission:", error);
            return err(ERRORS.DATABASE_ERROR);
        } finally {
            connection?.release();
        }
    }

    async listAdmin(filters: FinalSubmissionListFilters): Promise<Result<Paginated<FinalSubmissionListRow>, RequestError>> {
        const { pageNumber, limitNumber, offset } = clampPage(filters.page ?? 1, filters.limit ?? 20);
        const conditions = [ELIGIBLE_SOLUTION];
        const params: string[] = [];
        const exactFilters: Array<[string | null | undefined, string, readonly string[]]> = [
            [filters.reviewStatus, "final.review_status", FINAL_REVIEW_STATUSES],
            [filters.stage, "final.stage", PRODUCT_STAGES],
            [filters.deploymentStatus, "final.deployment_status", DEPLOYMENT_STATUSES],
            [filters.revenueStatus, "final.revenue_status", REVENUE_STATUSES],
        ];

        if (filters.reviewStatus) {
            conditions.push("final.status = 'submitted'");
        }
        if (filters.submissionStatus === "not_started") {
            conditions.push("final.id IS NULL");
        } else if (filters.submissionStatus) {
            exactFilters.push([filters.submissionStatus, "final.status", FINAL_SUBMISSION_STATUSES]);
        }
        for (const [value, column, allowed] of exactFilters) {
            if (!value) continue;
            if (!allowed.includes(value)) return err(ERRORS.INVALID_QUERY_PARAMETER);
            conditions.push(`${column} = ?`);
            params.push(value);
        }
        if (filters.problemCode) {
            conditions.push("solution.problem_code = ?");
            params.push(filters.problemCode);
        }
        if (filters.search?.trim()) {
            conditions.push(`(solution.full_name LIKE ? OR solution.email LIKE ? OR solution.solution_title LIKE ?
                OR solution.id LIKE ?)`);
            const search = `%${filters.search.trim()}%`;
            params.push(search, search, search, search);
        }

        const from = `FROM ${SOLUTION_SUBMISSIONS_TABLE} AS solution
            LEFT JOIN ${FINAL_SUBMISSIONS_TABLE} AS final ON final.solution_id = solution.id
            WHERE ${conditions.join(" AND ")}`;

        try {
            const [rows] = await db.execute<FinalSubmissionListRow[]>(
                `SELECT solution.id AS solution_id, solution.full_name AS team_lead_name, solution.email, solution.phone,
                        solution.problem_code, solution.solution_title, solution.status AS solution_status,
                        1 + (SELECT COUNT(*) FROM ${SOLUTION_TEAM_MEMBERS_TABLE} AS member
                             WHERE member.solution_id = solution.id) AS team_size,
                        final.id AS final_submission_id, final.status AS final_status, final.stage,
                        final.deployment_status, final.revenue_status, final.review_status, final.evidence_status,
                        final.last_submitted_at, final.updated_at
                 ${from}
                 ORDER BY final.last_submitted_at IS NULL, final.last_submitted_at DESC, solution.created_at DESC
                 LIMIT ${limitNumber} OFFSET ${offset}`,
                params
            );
            const [countRows] = await db.execute<CountRow[]>(`SELECT COUNT(*) AS total ${from}`, params);
            const total = Number(countRows[0]?.total ?? 0);
            return ok({ data: rows, pagination: buildPagination(total, pageNumber, limitNumber) });
        } catch (error) {
            logger.error("Error listing final submissions:", error);
            return err(ERRORS.DATABASE_ERROR);
        }
    }

    /** Counts across eligible teams plus each team's latest submitted report. */
    async getSummaryData(): Promise<Result<{ counts: Record<string, number>; reports: FinalReport[] }, RequestError>> {
        try {
            const [statusRows] = await db.execute<CountRow[]>(
                `SELECT COUNT(*) AS eligibleTeams,
                        SUM(final.id IS NULL) AS notStartedTeams,
                        SUM(final.status = 'draft') AS draftTeams,
                        SUM(final.status = 'submitted') AS submittedTeams,
                        SUM(final.status = 'submitted' AND final.review_status = 'unreviewed') AS unreviewedSubmissions,
                        SUM(final.review_status = 'needs_clarification') AS needsClarification
                 FROM ${SOLUTION_SUBMISSIONS_TABLE} AS solution
                 LEFT JOIN ${FINAL_SUBMISSIONS_TABLE} AS final ON final.solution_id = solution.id
                 WHERE ${ELIGIBLE_SOLUTION}`
            );
            const [memberRows] = await db.execute<CountRow[]>(
                `SELECT COUNT(*) AS members
                 FROM ${SOLUTION_TEAM_MEMBERS_TABLE} AS member
                 INNER JOIN ${SOLUTION_SUBMISSIONS_TABLE} AS solution ON solution.id = member.solution_id
                 WHERE ${ELIGIBLE_SOLUTION}`
            );
            const [reportRows] = await db.execute<Array<RowDataPacket & { report: FinalReport | string }>>(
                `SELECT final.report
                 FROM ${FINAL_SUBMISSIONS_TABLE} AS final
                 INNER JOIN ${SOLUTION_SUBMISSIONS_TABLE} AS solution ON solution.id = final.solution_id
                 WHERE ${ELIGIBLE_SOLUTION} AND final.status = 'submitted'`
            );

            const counts = Object.fromEntries(
                Object.entries(statusRows[0] ?? {}).map(([key, value]) => [key, Number(value ?? 0)])
            );
            counts.registeredParticipants = counts.eligibleTeams + Number(memberRows[0]?.members ?? 0);
            return ok({ counts, reports: reportRows.map((row) => readReport(row.report)) });
        } catch (error) {
            logger.error("Error summarising final submissions:", error);
            return err(ERRORS.DATABASE_ERROR);
        }
    }

    async review(solutionId: string, input: FinalReviewInput, adminId: number): Promise<Result<true, RequestError>> {
        const adminNote = input.adminNote?.trim() || null;
        const clarification = input.clarificationMessage?.trim() || null;
        if (
            !FINAL_REVIEW_STATUSES.includes(input.reviewStatus)
            || !FINAL_EVIDENCE_STATUSES.includes(input.evidenceStatus)
            || (adminNote?.length ?? 0) > MAX_ADMIN_TEXT
            || (clarification?.length ?? 0) > MAX_ADMIN_TEXT
            || (input.reviewStatus === "needs_clarification" && !clarification)
        ) return err(ERRORS.INVALID_FINAL_SUBMISSION_REVIEW);

        try {
            const [result] = await db.execute<ResultSetHeader>(
                `UPDATE ${FINAL_SUBMISSIONS_TABLE}
                 SET review_status = ?, evidence_status = ?, admin_note = ?, clarification_message = ?,
                     reviewed_at = NOW(), reviewed_by_admin_id = ?
                 WHERE solution_id = ? AND status = 'submitted'`,
                [input.reviewStatus, input.evidenceStatus, adminNote, clarification, adminId, solutionId]
            );
            if (result.affectedRows === 0) return err(ERRORS.FINAL_SUBMISSION_NOT_SUBMITTED);
            return ok(true);
        } catch (error) {
            logger.error("Error reviewing final submission:", error);
            return err(ERRORS.DATABASE_ERROR);
        }
    }
}

export const finalSubmissionRepository = new FinalSubmissionRepository();
