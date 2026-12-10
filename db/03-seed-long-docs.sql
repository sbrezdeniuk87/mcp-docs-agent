-- Long multi-topic documents (3-5k chars each).
-- They exist so retrieval evals can measure chunking: with short seed documents
-- every document fits into a single chunk and chunk size has no effect.
INSERT INTO documents (id, content) VALUES
  ('security-policy.md', '# Information Security Policy

This policy applies to every employee, contractor and intern who has access to company systems. It describes the minimum rules for accounts, devices, networks and data. Team leads are responsible for making sure their teams follow it, and the security team reviews it once a year.

## Passwords

Passwords must be at least 14 characters long and must not be reused across services. Use the company password manager to generate and store them; it is installed on every laptop during onboarding. Do not write passwords down and do not share them with colleagues, even temporarily. Passwords do not expire on a schedule, but you must change a password immediately if you suspect it has been exposed.

## Two-factor authentication

Two-factor authentication is mandatory for email, Slack, GitHub, the HR portal and the cloud console. Use an authenticator app or a hardware security key. Codes sent by SMS are not accepted, because phone numbers can be hijacked through SIM swapping. Administrators of production systems must use a hardware security key, which IT provides on request.

## Devices

Company laptops must have full disk encryption enabled and must lock the screen automatically after five minutes of inactivity. Operating system and browser updates must be installed within seven days of release. Personal devices may be used for email and Slack only; they must never be used to access production systems or customer data. If a laptop or phone is lost or stolen, report it to the security team within one hour so the device can be wiped remotely.

## Network access

Internal systems are reachable only through the company VPN when you are outside the office. Public Wi-Fi in cafes, hotels and airports may be used only with the VPN switched on. Do not run your own servers, proxies or port forwarding on the office network without written approval from the security team.

## Data classification

Every piece of company data belongs to one of four classes: Public, Internal, Confidential and Restricted. Customer personal data, payment information and credentials are Restricted. Restricted data may be stored only in approved production databases and must never be pasted into Slack, sent as an email attachment or copied to a local machine. Confidential data, such as contracts and financial plans, may be shared internally on a need-to-know basis.

## Access management

Access follows the principle of least privilege: you receive only the permissions your role requires. Request new access through a ticket in the IT service desk; your team lead approves it. Production access is granted temporarily for a maximum of eight hours and is logged. All permissions are reviewed every quarter, and unused access is removed.

## Reporting incidents

If you receive a suspicious email, use the Report phishing button in the mail client and do not click any links. If you suspect a security incident, such as leaked credentials or unusual activity on your account, post in the #security-incidents Slack channel and call the security on-call phone within 30 minutes. Do not try to investigate the incident on your own and do not delete any evidence.

## Leaving the company

On your last working day all accounts are disabled by 18:00. Company equipment must be returned to IT within five working days, and any company data on personal devices must be deleted.'),

  ('expense-policy.md', '# Travel and Expense Policy

This policy explains which business expenses the company pays for and how to get reimbursed. Spend company money as carefully as you would spend your own. Expenses that do not follow this policy may be rejected by the finance team.

## Submitting expenses

Submit every expense in the Expenses app within 30 days of the purchase. A receipt is required for every expense above 25 EUR. Expenses paid with a personal card are reimbursed together with the next monthly salary. If a receipt is lost, fill in a missing receipt declaration; this is allowed at most twice per year.

## Booking travel

Business trips must be approved by your team lead before anything is booked. Book flights and hotels through the company travel portal at least 14 days in advance whenever possible. For trips shorter than four hours by train, take the train instead of flying. Economy class is the default for flights; business class is allowed only for flights longer than six hours and requires approval from a director.

## Hotels

The company pays for hotel rooms up to 150 EUR per night. In expensive cities such as London, Paris and New York the limit is 220 EUR per night. Minibar, room service charges above the meal allowance and personal entertainment are not reimbursed.

## Meals and per diem

During business trips you receive a daily meal allowance of 45 EUR for domestic travel and 60 EUR for travel abroad. Alcohol is not reimbursed, except at client dinners that were approved in advance. Client entertainment is limited to 80 EUR per person, and the names of all attendees must be listed in the expense report.

## Home office

Employees who work remotely receive a one-time home office allowance of 500 EUR for a chair, desk, monitor or other equipment. Employees who work from home at least three days per week can also claim 30 EUR per month for their internet connection. Equipment bought with the allowance remains your property.

## Learning budget

Every employee has a learning budget of 1000 EUR per calendar year for courses, conferences, certifications and books. Spending from the learning budget must be approved by your team lead before purchase. Unused learning budget does not carry over to the next year. Travel to a conference is paid from the travel budget, not from the learning budget.

## Corporate cards

Team leads and employees who travel frequently can request a corporate credit card from the finance team. The card may be used only for business expenses, and every transaction must be matched with a receipt in the Expenses app by the end of the month. Personal purchases on a corporate card must be reported and repaid immediately.'),

  ('code-review-guidelines.md', '# Code Review Guidelines

Every change to production code goes through a pull request and a code review. Reviews catch bugs early, spread knowledge across the team and keep the codebase consistent. These guidelines apply to all repositories owned by the engineering department.

## Approvals

Every pull request needs at least one approval before it can be merged. Changes that touch authentication, payments or database migrations need two approvals, one of them from a senior engineer. You cannot approve your own pull request, and approvals are dismissed automatically when new commits are pushed.

## Size and description

Keep pull requests small: aim for fewer than 400 changed lines and split larger work into a series of pull requests. The description must explain what changed, why it changed and how to test it. Add screenshots or a short screen recording for any change to the user interface. Open a draft pull request when you want early feedback on an approach.

## Response time

Reviewers should give a first response within one working day. If your pull request has been waiting longer, ask for a review in the team channel instead of messaging people directly. Pull requests without activity for 30 days are closed automatically.

## What reviewers check

Focus on correctness, test coverage, readability, security and performance. For security, look for missing input validation, unsafe SQL, secrets in code and overly broad permissions. Formatting and import order are enforced by the linter, so do not comment on them. Prefix optional suggestions with nit: so the author knows they are not blocking.

## Tests

New features must come with unit tests. Every bug fix must include a regression test that fails without the fix. Overall test coverage of a repository must not drop below 80 percent; the CI pipeline blocks the merge otherwise.

## Merging

Use squash merge and write the commit title in the imperative mood, for example Add retry to payment client. The author merges the pull request after approval and a green CI run. In an emergency, the on-call engineer may merge a hotfix with a single approval at any time of day, but a full review must follow within 24 hours.

## Disagreements

If a discussion goes back and forth more than three times, move it to a short call and write the outcome in the pull request. When the author and reviewer still cannot agree, the tech lead makes the final decision. Remember to review the code, not the person: be specific, kind and explain your reasoning.')
ON CONFLICT (id) DO NOTHING;
