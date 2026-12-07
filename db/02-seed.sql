INSERT INTO documents (id, content) VALUES
  ('plan.md', 'Q1 plan: ship MCP server, write tests, deploy.'),

  ('report.pdf', 'Quarterly report: revenue grew 12%.'),

  ('notes.txt', 'Remember: tools = actions, resources = data, prompts = templates.'),

  ('vacation-policy.md', '# Vacation Policy

Full-time employees receive 26 paid vacation days per calendar year. Employees in their first year receive 20 days, prorated from their start date. Unused days can be carried over to the next year, up to a maximum of 5 days, and must be used by the end of March.

To request vacation, submit a request in the HR portal at least two weeks in advance. Requests longer than 10 consecutive working days require approval from both your team lead and the department head.

Sick leave is separate from vacation. Notify your team lead before 10:00 on the first day of absence. For absences longer than three days, a doctor''s note must be uploaded to the HR portal.'),

  ('onboarding.md', '# Onboarding Guide

On your first day, IT will hand over your laptop and set up accounts for email, Slack, GitHub and the HR portal. Your buddy, an experienced team member, will walk you through the office and introduce you to the team.

During the first week you will complete security training, read the architecture overview and set up the local development environment by following the README in the main repository. By Friday you should open your first pull request, usually a small documentation fix.

After 30 days you will have a check-in meeting with your team lead to discuss your progress, questions and goals for the probation period, which lasts three months.'),

  ('api-guide.md', '# Public API Guide

All requests must be authenticated with an API key sent in the Authorization header as a Bearer token. Keys are created in the developer dashboard and can be revoked at any time. Never commit API keys to a repository.

The API is rate limited to 100 requests per minute per key. When the limit is exceeded, the API returns HTTP 429 with a Retry-After header that tells the client how many seconds to wait.

Errors use standard HTTP status codes: 400 for invalid input, 401 for a missing or invalid key, 404 when a resource does not exist and 500 for unexpected server errors. Every error response includes a JSON body with a code and a human-readable message.'),

  ('deploy-runbook.md', '# Deployment Runbook

Deployments to production happen on Tuesdays and Thursdays between 10:00 and 15:00. No deployments are allowed on Fridays or before public holidays.

Before deploying, make sure all CI checks are green, the release notes are written and the database migrations have been tested on staging. Announce the deployment in the #releases Slack channel.

If error rates rise above 2% within 15 minutes after a release, roll back immediately using the previous Docker image tag. After a rollback, open an incident ticket and schedule a short postmortem within two working days.'),

  ('faq.md', '# Frequently Asked Questions

How do I reset my password? Use the "Forgot password" link on the login page; the reset link is valid for 30 minutes.

Can I work remotely? Yes, employees can work remotely up to three days per week. Fully remote arrangements need approval from the department head.

Who do I contact about payroll? Send an email to the finance team; questions are answered within two working days.

Where can I find the brand guidelines? They are stored in the Design folder in the shared drive.')
ON CONFLICT (id) DO NOTHING;