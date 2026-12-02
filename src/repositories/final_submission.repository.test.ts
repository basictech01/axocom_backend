import { describe, expect, it, jest } from "@jest/globals";
import { ERRORS } from "../utils/error";
import { parseFinalReport } from "../utils/final_report";
import { finalSubmissionRepository } from "./final_submission.repository";

const mockExecute = jest.fn<(sql: string, params?: unknown[]) => Promise<unknown>>();
const mockConnection = {
    execute: jest.fn<(sql: string, params: unknown[]) => Promise<unknown>>(),
    beginTransaction: jest.fn(),
    rollback: jest.fn(),
    release: jest.fn(),
};

jest.mock("../dataconfig/db", () => ({
    db: {
        execute: (...args: [string, unknown[]?]) => mockExecute(...args),
        getConnection: async () => mockConnection,
    },
}));

describe("one-time final submissions", () => {
    it.each(["saveDraft", "submit"] as const)("rejects %s after submission, even with the current version", async (method) => {
        mockConnection.execute.mockReset().mockResolvedValueOnce([[{ status: "submitted", version: 2 }]]);
        const { report } = parseFinalReport({}, [{ memberId: "lead", name: "Team lead" }]);
        const result = await finalSubmissionRepository[method]("solution-1", report, 2);

        expect(result.isErr() && result.error).toBe(ERRORS.FINAL_SUBMISSION_LOCKED);
        expect(mockConnection.execute).toHaveBeenCalledTimes(1);
        expect(mockConnection.execute).toHaveBeenCalledWith(expect.stringContaining("FOR UPDATE"), ["solution-1"]);
    });

    it("restricts reviewStatus filters in listAdmin to submitted reports", async () => {
        mockExecute.mockReset()
            .mockResolvedValueOnce([[]])
            .mockResolvedValueOnce([[{ total: 0 }]]);

        const result = await finalSubmissionRepository.listAdmin({ reviewStatus: "unreviewed" });

        expect(result.isOk()).toBe(true);
        expect(mockExecute.mock.calls[0][0]).toContain("final.status = 'submitted'");
        expect(mockExecute.mock.calls[0][0]).toContain("final.review_status = ?");
        expect(mockExecute.mock.calls[0][1]).toEqual(["unreviewed"]);
    });
});
