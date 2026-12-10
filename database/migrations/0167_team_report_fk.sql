ALTER TABLE research_reports ADD CONSTRAINT research_report_team_fk FOREIGN KEY(team_id) REFERENCES teams(id) NOT VALID;
