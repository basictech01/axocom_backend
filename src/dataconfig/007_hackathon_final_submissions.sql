-- One final submission (90-day report and real-world impact) per hackathon solution.
-- The report is a server-validated JSON document; the columns beside it are
-- copies of report fields that the admin panel filters on.
CREATE TABLE IF NOT EXISTS hackathon_final_submissions (
    id VARCHAR(255) NOT NULL PRIMARY KEY,
    solution_id VARCHAR(255) COLLATE utf8mb4_0900_ai_ci NOT NULL,
    status ENUM('draft', 'submitted') NOT NULL DEFAULT 'draft',
    -- Incremented on every save; clients send the version they loaded so that
    -- two open tabs cannot silently overwrite each other.
    version INT UNSIGNED NOT NULL DEFAULT 1,
    report JSON NOT NULL,
    stage VARCHAR(32) NULL,
    deployment_status VARCHAR(32) NULL,
    revenue_status VARCHAR(32) NULL,
    last_submitted_at TIMESTAMP NULL,
    review_status ENUM('unreviewed', 'reviewed', 'needs_clarification') NOT NULL DEFAULT 'unreviewed',
    evidence_status ENUM('unreviewed', 'supported', 'partially_supported', 'unsupported') NOT NULL DEFAULT 'unreviewed',
    -- Private to admins; never returned to team leaders.
    admin_note TEXT NULL,
    -- Shown to the team leader when an admin asks for clarification.
    clarification_message TEXT NULL,
    reviewed_at TIMESTAMP NULL,
    reviewed_by_admin_id INT NULL,
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    UNIQUE KEY unique_final_submission_solution (solution_id),
    INDEX idx_final_submission_status (status),
    INDEX idx_final_submission_review_status (review_status),
    CONSTRAINT fk_final_submission_solution FOREIGN KEY (solution_id)
        REFERENCES solution_submissions (id) ON DELETE CASCADE,
    CONSTRAINT fk_final_submission_reviewer FOREIGN KEY (reviewed_by_admin_id)
        REFERENCES users (id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
